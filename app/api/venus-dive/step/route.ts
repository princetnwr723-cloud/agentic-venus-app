import { NextResponse } from "next/server";
import { callProviderMetered, type ChatMsg } from "@/lib/ai-providers-server";
import { readBody, requestStatus, publicError } from "@/lib/request";
import { addTokens, assertTokens, chargeDiveStep, estTokens, meterDiveStep } from "@/lib/billing-server";
import { PROVIDERS, type ProviderId } from "@/lib/providers";
import { isCustomProviderId } from "@/lib/custom-provider-core.mjs";
import { loadAgent } from "@/lib/voice-calls";
import {
  applyDiveSafetyGate,
  buildDivePrompt,
  diveBusyMessage,
  diveFallbackModels,
  diveRetryableModelError,
  diveWorkedReply,
  mapDiveCropCoords,
  parseDiveReply,
  validateDiveStep,
  diveVisionErrorMessage,
} from "@/lib/venus-dive-core.mjs";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Venus Dive — one step of desktop (PC) control.
 *
 * The desktop overlay POSTs { command, frame, model, history, provider?,
 * apiKey?, screen?, step? } where `frame` is one base64 JPEG screenshot.
 * Auth follows every other API route: readBody() verifies the signed-in user
 * (Authorization: Bearer <Firebase ID token>) and resolves vault references
 * (e.g. apiKey: "vault:provider.openai") server-side.
 *
 * The frame is used for this single vision call and then dropped: it is never
 * written to disk, the database, or logs.
 *
 * Returns { status, annotation, actions, requiresApproval, approval?,
 * model, provider }. Coordinates are 0..1000 across the frame. When
 * status is "needs_approval", `actions` is empty on purpose: the overlay
 * shows the approval card and may only run `approval.proposed` after the
 * user approves. STOP is handled in the overlay (it simply stops calling).
 */

// Plan-engine providers run a CLI on a cloud computer; they cannot answer a
// single vision step here, so say so plainly instead of failing deep inside.
const PLAN_PROVIDERS = new Set(["claudeplan", "chatgptplan"]);

export async function GET() {
  return NextResponse.json({
    ok: true,
    endpoint: "POST /api/venus-dive/step",
    accepts: { platform: "windows|mac|desktop", provisional: "optional true while command still being spoken (safe prep only)", command: "string", frame: "base64 JPEG (newest frame of the live screen stream)", stream: "optional {live, frameSeq}", redirect: "optional spoken mid-task instruction", model: "string", history: "array", provider: "optional", apiKey: "optional, vault reference ok", screen: "optional {width,height}", bucket: "in-chat|standalone (dive minutes bucket)", sessionId: "string", context: "optional chat transcript for in-chat dive", agentName: "optional", elements: "optional screen element map [{label,role,x,y}]", crop: "optional changed-region crop {x,y,w,h} in 0..1000" },
    returns: { status: "working|needs_approval|done|stuck|blocked", annotation: "string", actions: "array, coords 0..1000" },
    frameStored: false,
  });
}

export async function POST(req: Request) {
  try {
    // one JPEG frame can be a few MB of base64; the default 2 MB cap is too small
    const body = await readBody(req, { maxBytes: 7 * 1024 * 1024 });

    const checked = validateDiveStep(body);
    if (!checked.ok) {
      return NextResponse.json({ error: checked.error, code: checked.code }, { status: checked.status });
    }
    const { command, frame, mediaType, history, screen, step, redirect, platform, provisional, bucket, sessionId, context, agentName, elements, crop } = checked.value;
    let { model, provider, apiKey } = checked.value;
    // Custom ("Add custom") chat provider: endpoint + key ride with the step
    // (sealed box opens only on the person's device), used once, never stored.
    const custom = isCustomProviderId(provider)
      ? { name: checked.value.customName || "Your custom provider", baseUrl: checked.value.customBaseUrl }
      : undefined;
    if (custom && (!apiKey || !custom.baseUrl)) {
      return NextResponse.json(
        { error: `This chat runs on ${custom.name}, but Venus Dive could not get its saved key. Reopen AgenticVenus and dive again, or check it in Settings → API providers.`, code: "NO_PROVIDER_KEY" },
        { status: 400 },
      );
    }

    // The desktop overlay never holds an API key: it sends only the model it picked.
    // Resolve the signed-in user's connected provider key on the server.
    if (!apiKey) {
      try {
        const agent = await loadAgent(String(body.uid));
        if (provider && agent.provider !== provider) {
          return NextResponse.json(
            { error: `“${model}” needs a ${provider} key, but your connected provider is ${agent.provider}. Connect ${provider} in Settings or pick a ${agent.provider} model in Venus Dive.`, code: "NO_PROVIDER_KEY" },
            { status: 400 },
          );
        }
        provider = agent.provider;
        apiKey = agent.apiKey;
        // Explicit chat model kabhi swap nahi hota (30 Dec: provider girne
        // par dusri chat ka model ghus gaya tha). Sirf placeholder/
        // recommended naam agent ke model se badalta hai.
        if (!checked.value.modelProvided || model === "GPT-6.3 Astra" || model === "Fable 5.2") model = agent.model;
      } catch {
        return NextResponse.json(
          { error: "No AI provider is connected for Venus Dive yet. Connect one in Settings (API key or Sign in with ChatGPT), choose the best model, then try again.", code: "NO_PROVIDER_KEY" },
          { status: 400 },
        );
      }
    }
    if (!custom && (!provider || !PROVIDERS.some((p) => p.id === provider))) {
      return NextResponse.json(
        { error: `Venus Dive could not tell which AI provider runs “${model}”. Send \`provider\` with the model, or pick a connected model in Settings.`, code: "NO_PROVIDER" },
        { status: 400 },
      );
    }
    if (PLAN_PROVIDERS.has(provider)) {
      return NextResponse.json(
        { error: "Venus Dive needs a vision model it can call directly. Pick your API-key provider (or Sign in with ChatGPT) for Venus Dive in Settings — plan coworkers cannot drive the overlay.", code: "PLAN_PROVIDER" },
        { status: 400 },
      );
    }

    await assertTokens(String(body.uid));
    // Dive minutes: correct bucket (in-chat vs standalone; combined on paid),
    // session cap, 1-minute warning. A new session with an empty bucket is
    // refused here; a running session that crosses the line finishes its
    // current action, then stops cleanly with this message.
    let dive: Awaited<ReturnType<typeof meterDiveStep>> | Awaited<ReturnType<typeof chargeDiveStep>> =
      await meterDiveStep(String(body.uid), bucket, sessionId);
    if (dive.exhausted && !("isNewSession" in dive && dive.isNewSession)) {
      return NextResponse.json({
        status: "done",
        annotation: dive.sessionMinutesLeft !== null && dive.sessionMinutesLeft <= 0
          ? "This dive session reached its time limit. Start a new dive to continue."
          : "Your Venus Dive minutes are used up, so I finished here. Upgrade in Settings → Plans for more.",
        actions: [], requiresApproval: false, model, provider, platform, provisional, dive,
      });
    }

    const { system, user } = buildDivePrompt({ command, history, screen, step, redirect, platform, provisional, context, agentName, elements, crop });
    const messages: ChatMsg[] = [
      { role: "system", content: system },
      { role: "user", content: user, image: { mediaType, data: frame } },
    ];

    // Chat model first, backup models on the same key when it is busy /
    // rate-limited / high demand (30 Dec) — user ko fail nahi dikhta.
    let raw = "";
    let usage: { totalTokens: number } | null = null;
    let usedModel = model;
    let lastErr: unknown = null;
    const models = custom ? [model] : diveFallbackModels(provider, model);
    for (let i = 0; i < models.length && !raw; i++) {
      for (let attempt = 0; attempt < 2 && !raw; attempt++) {
        try {
          const metered = await callProviderMetered({ provider: provider as ProviderId, apiKey, model: models[i], messages, maxTokens: 700, custom });
          raw = metered.text;
          usage = metered.usage;
          usedModel = models[i];
        } catch (err) {
          lastErr = err;
          if (!diveRetryableModelError(err)) { i = models.length; break; }
          const fastBusy = /high demand|overloaded|rate.?limit|\b429\b|\b503\b/i.test(publicError(err, ""));
          if (attempt === 0 && fastBusy) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          break;
        }
      }
      if (!raw && i + 1 < models.length && diveRetryableModelError(lastErr))
        await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
    if (!raw) {
      // Failed step: interval maaf, ek saaf message, minute nahi kata.
      await chargeDiveStep(String(body.uid), sessionId, false).catch(() => null);
      const message = publicError(lastErr, "The model request failed.");
      const visionMsg = diveVisionErrorMessage(model, message);
      if (visionMsg) return NextResponse.json({ error: visionMsg, code: "NO_VISION_MODEL" }, { status: 502 });
      if (diveRetryableModelError(lastErr))
        return NextResponse.json({ error: diveBusyMessage(model), code: "MODEL_BUSY" }, { status: 503 });
      return NextResponse.json(
        { error: `Venus Dive could not get an answer from your chat model ${model}: ${message}`, code: "MODEL_ERROR" },
        { status: 502 },
      );
    }

    // Actual provider usage when reported; otherwise text estimate + image
    // allowance, marked estimated. The frame itself is never kept.
    if (usage) await addTokens(String(body.uid), usage.totalTokens, { surface: "venus-dive" });
    else await addTokens(String(body.uid), estTokens(system.length + user.length + raw.length) + 1500, { estimated: true, surface: "venus-dive" });

    const gated = mapDiveCropCoords(applyDiveSafetyGate(parseDiveReply(raw), { provisional }), crop);
    dive = (await chargeDiveStep(String(body.uid), sessionId, diveWorkedReply(gated)).catch(() => null)) ?? dive;
    return NextResponse.json({ ...gated, model: usedModel, requestedModel: model, provider, platform, provisional, dive });
  } catch (err) {
    return NextResponse.json(
      { error: publicError(err, "Something went wrong.") },
      { status: requestStatus(err) },
    );
  }
}
