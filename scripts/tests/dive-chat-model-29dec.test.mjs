// Venus Dive chat-model (Prince, 29 Dec shaam): dive hamesha chat ke
// chune model se chalega — recommended Astra/Fable sirf salah hai, rok
// nahi. Chat model vision na kar sake to saaf message, chup-chaap fail nahi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { diveVisionErrorMessage, MODEL_GUIDANCE } from "../../lib/venus-dive-core.mjs";

const require = createRequire(import.meta.url);
const core = require("../../desktop/lib/venus-dive.js");
const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("buildStepRequest chat model ko recommended se nahi badalta", () => {
  const body = core.buildStepRequest({
    command: "open chrome", model: "gemini-3.5-flash-lite", provider: "gemini",
    speed: "fast", step: 0, frame: { width: 1024, height: 640, data: "AAAA" },
  });
  assert.equal(body.model, "gemini-3.5-flash-lite");
  assert.equal(body.provider, "gemini");
});

test("guidance: recommended sirf salah, chat model hi chalega", () => {
  assert.match(MODEL_GUIDANCE, /runs on the model selected in your chat/);
  assert.match(MODEL_GUIDANCE, /only a recommendation/);
  assert.match(core.MODEL_NOTE, /runs on the model selected in your chat/);
});

test("vision na ho to saaf message, baaki error par null", () => {
  const msg = diveVisionErrorMessage("some-text-model", "This model does not support image input");
  assert.match(msg, /could not see the screen/);
  assert.match(msg, /recommended, not required/);
  assert.equal(diveVisionErrorMessage("gemini-3.5-flash-lite", "rate limited"), null);
});

test("chat se dive tak model/provider ka rasta juda hai", () => {
  const page = read("app/dashboard/page.tsx");
  // 1 Jan: Dive chatbox me logo-only wapas; exact chat model harnessModel se jaata hai
  assert.equal((page.match(/harnessModel=\{activeChat\.model\} harnessProvider=\{activeChat\.provider\}/g) || []).length, 2);
  const composer = read("components/dashboard/ChatComposer.tsx");
  assert.match(composer, /<InChatDive/);
  assert.match(composer, /model=\{harnessModel\} provider=\{harnessProvider\}/);
  const inChat = read("components/dashboard/InChatDive.tsx");
  assert.match(inChat, /model: model \|\| "", provider: provider \|\| ""/);
  assert.match(inChat, /\.\.\.\(model \? \{ model \} : \{\}\), \.\.\.\(provider \? \{ provider \} : \{\}\)/);
  const main = read("desktop/lib/dive-main.js");
  assert.match(main, /model: dive\.inChat\.model \|\| diveCore\.MODELS\[0\]\.id/);
  assert.doesNotMatch(main, /runDive\(\{ command, model: diveCore\.MODELS\[0\]\.id/);
});

test("postman: chat model pehle, vision fail par saaf code", () => {
  const postman = read("supabase/functions/postman/index.ts");
  assert.match(postman, /diveVisionErrorMessagePure\(model, lastErr\?\.message\)/);
  assert.match(postman, /code: "NO_VISION_MODEL"/);
  assert.match(postman, /surfaceError: true/);
  // explicit real chat model swap nahi hota: swap sirf desktop/recommended ids par
  assert.match(postman, /const placeholderModel = !v\.modelProvided \|\| DIVE_DESKTOP_MODEL_IDS\.has\(model\) \|\| DIVE_RECOMMENDED_MODELS\.includes\(model\)/);
});
