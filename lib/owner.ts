// Server-only. Who is the OWNER of this deployment (the person who runs it).
// The owner is never stopped by a plan: no token window, no computer-time limit, no daily video / website limit,
// no per-task cost cap, no task-count cap, and a "plan" latch can never hold the owner's tasks.
//
// How it is decided: Prince's own login emails are built in below (hashed),
// so he is owner with nothing to set. Extra owners can be added once in the
// server environment, then restart:
//   OWNER_EMAILS=you@gmail.com            the Firebase account with this email counts as owner, but ONLY when Firebase says the email is verified
//   OWNER_UIDS=uid1,uid2                  or: the exact Firebase user ids (Firebase console -> Authentication -> Users -> "User UID")
// The older testing switch still works too: VENUS_UNLIMITED_TEST_MODE=true + VENUS_UNLIMITED_TEST_UIDS=uid1,uid2
//
// Nothing here trusts the browser: callers pass the uid that came out of the verified Firebase ID token.
import { createHash } from "node:crypto";
import { getAdminAuth } from "@/lib/firebase-admin";

const list = (v: string | undefined) => String(v ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

function ownerUids(): Set<string> {
  const ids = [...list(process.env.OWNER_UIDS), ...list(process.env.VENUS_OWNER_UIDS)];
  if (process.env.VENUS_UNLIMITED_TEST_MODE === "true") ids.push(...list(process.env.VENUS_UNLIMITED_TEST_UIDS));
  return new Set(ids);
}
const ownerEmails = (): Set<string> => new Set([...list(process.env.OWNER_EMAILS), ...list(process.env.VENUS_OWNER_EMAILS)].map((e) => e.toLowerCase()));

// Built-in owner recognition: SHA-256 of Prince's product login email
// (the product address — he corrected it 29 Dec evening, so his
// personal email is NOT owner), so his
// account is the owner even when OWNER_EMAILS was never set
// in the server environment / postman secrets (29 Dec: "meri email owner email
// me set kr dete hai jisse mai apne app ko use kru to koi plan limit na
// lage"). Hashes only — no plain email in the repo. For UNLIMITED access
// (isOwner below) Firebase must still say the email is verified, so nobody
// can register his email unverified and inherit owner. isOwnerEmail (tijori
// tab visibility only) stays lenient about verification, as before.
const BUILTIN_OWNER_EMAIL_HASHES = new Set([
  "1ed5bd8770ba98228178343d3212e441cdbdb80931e673006b4ce93144cdd6c0",
]);

/** true = this (token-verified) email belongs to the deployment owner. */
export function isOwnerEmail(email: string | undefined | null): boolean {
  const e = String(email ?? "").trim().toLowerCase();
  if (!e) return false;
  if (ownerEmails().has(e)) return true;
  return BUILTIN_OWNER_EMAIL_HASHES.has(createHash("sha256").update(e).digest("hex"));
}

// a yes/no per user is remembered for 10 minutes, so a busy run does not ask Firebase Auth on every model call
const TTL_MS = 10 * 60_000;
const known = new Map<string, { v: boolean; at: number }>();

/** true = this user is the owner of the deployment (unlimited). Never throws. */
export async function isOwner(uid: string): Promise<boolean> {
  const id = String(uid ?? "");
  if (!id) return false;
  if (ownerUids().has(id)) return true;
  const emails = ownerEmails();

  const hit = known.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
  try {
    const u = await getAdminAuth().getUser(id);
    const e = String(u.email ?? "").trim().toLowerCase();
    const v = Boolean(e && u.emailVerified &&
      (emails.has(e) || BUILTIN_OWNER_EMAIL_HASHES.has(createHash("sha256").update(e).digest("hex"))));
    if (known.size > 500) known.clear();
    known.set(id, { v, at: Date.now() });
    return v;
  } catch {
    return false; // Firebase Auth could not be reached: not cached, the next call asks again
  }
}
/**
 * Owner for plan/limit ACCESS only (dive minutes, cloud computer, trial
 * gate): the built-in owner address counts even when Firebase has not
 * verified it — email+password login in this app never sends a
 * verification mail, so the owner was told his own computer needs a paid
 * plan (30 Dec). Firebase allows one account per email, so while the
 * owner's account exists nobody else can register that address. Env-listed
 * OWNER_EMAILS still require verification, and sensitive powers keep
 * using verified-only isOwner. Mirror: postman isOwnerAccess.
 */
export async function isOwnerAccess(uid: string): Promise<boolean> {
  if (await isOwner(uid)) return true;
  const id = String(uid ?? "");
  if (!id) return false;
  try {
    const u = await getAdminAuth().getUser(id);
    const e = String(u.email ?? "").trim().toLowerCase();
    return Boolean(e && BUILTIN_OWNER_EMAIL_HASHES.has(createHash("sha256").update(e).digest("hex")));
  } catch {
    return false;
  }
}
