"use client";
// Separate-app Firebase sync layer (new file, drop into lib/).
// Same Firebase project as the website => same uid => same data:
//   chats    users/{uid}/chats/{chatId}          (already client Firestore in lib/chats.ts)
//   profile  users/{uid}/profile/about           (website reads it via /api/profile + Admin SDK;
//                                                  separate app reads/writes it directly, rules below)
//   plan     users/{uid}/billing/plan            (read-only for owner in existing rules;
//                                                  written ONLY by server from verified Whop webhook)
// The app can never grant itself a plan: plan sync here is read-only by design.
import { collection, doc, onSnapshot, orderBy, query, setDoc, type Unsubscribe } from "firebase/firestore";
import { db } from "@/lib/firebase";

export type SyncProfile = {
  name: string; phone: string; company: string; role: string;
  location: string; website: string; bio: string;
  theme?: "dark" | "light"; themeAt?: number; updatedAt?: number;
};
export const EMPTY_PROFILE: SyncProfile = {
  name: "", phone: "", company: "", role: "", location: "", website: "", bio: "",
};

export type SyncPlan = {
  plan: "free" | "pro" | "plus" | "max";
  access: "free" | "paid";
  trialing: boolean;
  trialEndsAt: number | null;
  renewsAt: number | null;
  cancelled: boolean;
  pastDue: boolean;
  provider: string | null;
};

/** Mirror of the server rule (lib/billing-server.ts effectivePlan): a plan counts
 *  only while status is active and accessUntil is in the future. Legacy trial
 *  records (trial && !trialing) never give access. Display only — the server
 *  still decides real access for agent runs. */
export function mapPlanDoc(d: Record<string, unknown> | undefined | null, now = Date.now()): SyncPlan {
  const raw = String(d?.plan ?? "free");
  const plan = (["pro", "plus", "max"].includes(raw) ? raw : "free") as SyncPlan["plan"];
  const legacyTrial = Boolean(d?.trial) && !d?.trialing;
  const active = !legacyTrial && plan !== "free" && d?.status === "active" && Number(d?.accessUntil ?? 0) > now;
  return {
    plan: active ? plan : "free",
    access: active ? "paid" : "free",
    trialing: active && Boolean(d?.trialing),
    trialEndsAt: d?.trialEndsAt ? Number(d.trialEndsAt) : null,
    renewsAt: d?.renewsAt ? Number(d.renewsAt) : null,
    cancelled: Boolean(d?.cancelled),
    pastDue: Boolean(d?.pastDue),
    provider: d?.provider ? String(d.provider) : null,
  };
}

export function cleanProfilePatch(patch: Partial<SyncProfile>): Partial<SyncProfile> {
  const max: Record<string, number> = { name: 80, phone: 24, company: 80, role: 80, location: 80, website: 200, bio: 600 };
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(max)) {
    if (k in patch && patch[k as keyof SyncProfile] !== undefined) {
      out[k] = String(patch[k as keyof SyncProfile] ?? "").replace(/\s+/g, " ").trim().slice(0, max[k]);
    }
  }
  if (patch.theme === "dark" || patch.theme === "light") {
    out.theme = patch.theme;
    out.themeAt = Date.now();
  }
  return out as Partial<SyncProfile>;
}

/** Live chats: website and app see the same list, newest first. */
export function watchChats(uid: string, on: (chats: Array<Record<string, unknown> & { id: string }>) => void): Unsubscribe {
  const q = query(collection(db, "users", uid, "chats"), orderBy("createdAt", "desc"));
  return onSnapshot(q, (snap) => on(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
}

/** Live profile: edit on website or app, the other side updates. */
export function watchProfile(uid: string, on: (p: SyncProfile) => void): Unsubscribe {
  return onSnapshot(doc(db, "users", uid, "profile", "about"), (snap) => {
    on({ ...EMPTY_PROFILE, ...((snap.data() ?? {}) as Partial<SyncProfile>) });
  });
}

export async function saveProfileDirect(uid: string, patch: Partial<SyncProfile>): Promise<void> {
  const clean = cleanProfilePatch(patch);
  if (!Object.keys(clean).length) return;
  await setDoc(doc(db, "users", uid, "profile", "about"), { ...clean, updatedAt: Date.now() }, { merge: true });
}

/** Live plan (read-only). Buying/cancelling still happens through Whop;
 *  the webhook-written doc is what syncs to every device. */
export function watchPlan(uid: string, on: (p: SyncPlan) => void): Unsubscribe {
  return onSnapshot(doc(db, "users", uid, "billing", "plan"), (snap) => {
    on(mapPlanDoc(snap.data() as Record<string, unknown> | undefined));
  });
}

/** Fail loudly at startup if the build was made without the website's
 *  public Firebase config — that is the #1 reason a separate build
 *  "does not connect". Values are public web config, baked at build time
 *  from .env.local; never put Admin/private keys in the app. */
export function firebaseConfigPresent(env: Record<string, string | undefined>): string[] {
  const need = [
    "NEXT_PUBLIC_FIREBASE_API_KEY",
    "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
    "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
    "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
    "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
    "NEXT_PUBLIC_FIREBASE_APP_ID",
  ];
  return need.filter((k) => !env[k]);
}
