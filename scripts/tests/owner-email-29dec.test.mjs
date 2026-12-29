// Prince, 29 Dec 2026: "meri email owner email me set kr dete hai jisse mai
// apne app ko use kru to koi plan limit na lage".
// His product login email (agenticvnus@gmail.com only — corrected 29 Dec
// evening, personal email is NOT owner) is built in as a SHA-256 hash
// (lib/owner.ts + postman),
// so owner = unlimited with no OWNER_EMAILS secret to set. The email reaching
// isOwner must be Firebase-verified: verifyFirebaseToken drops unverified
// emails, so an unverified signup with his address inherits nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isOwner } from "../../supabase/functions/postman/index.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const PRINCE = "agenticvnus@gmail.com";

test("postman: Prince is owner with no OWNER_EMAILS secret set", async () => {
  assert.equal(await isOwner({}, PRINCE), true);
  assert.equal(await isOwner({}, "  AgenticVnus@Gmail.com "), true);
  // his personal email is not owner (29 Dec correction)
  assert.equal(await isOwner({}, "princetnwr723@gmail.com"), false);
});

test("postman: everybody else still gets plan limits", async () => {
  assert.equal(await isOwner({}, "someone.else@gmail.com"), false);
  assert.equal(await isOwner({}, ""), false);
  assert.equal(await isOwner({}, undefined), false);
  // the secret still adds extra owners, and only those
  assert.equal(await isOwner({ OWNER_EMAILS: "helper@example.com" }, "helper@example.com"), true);
  assert.equal(await isOwner({ OWNER_EMAILS: "helper@example.com" }, "other@example.com"), false);
});

test("postman: unverified email never reaches owner/trial checks", () => {
  const src = read("supabase/functions/postman/index.ts");
  assert.match(src, /email: payload\.email_verified === true \? str\(payload\.email\) : ""/);
  // every owner call site awaits the async check (a bare call would be a
  // truthy Promise and make EVERYONE owner)
  assert.doesNotMatch(src, /(?<!await )(?<!function )isOwner\(env, email\)/);
});

test("app server: builtin owner counts for limits, verified only", () => {
  const src = read("lib/owner.ts");
  // no early "no env list = nobody is owner" return any more
  assert.doesNotMatch(src, /if \(!emails\.size\) return false/);
  assert.match(src, /u\.emailVerified &&\s*\n?\s*\(emails\.has\(e\) \|\| BUILTIN_OWNER_EMAIL_HASHES\.has/);
  // same hash set in both places, no plain email in either file
  const postman = read("supabase/functions/postman/index.ts");
  for (const h of ["1ed5bd8770ba98228178343d3212e441cdbdb80931e673006b4ce93144cdd6c0"]) {
    assert.ok(src.includes(h), h);
    assert.ok(postman.includes(h), h);
  }
  assert.ok(!src.includes("e017fc5bfdf20b2339de597a92c889e5afa5e0cafb3365912394e02a8d69d55a"));
  assert.ok(!postman.includes("e017fc5bfdf20b2339de597a92c889e5afa5e0cafb3365912394e02a8d69d55a"));
  assert.ok(!src.includes(PRINCE));
  assert.ok(!postman.includes(PRINCE));
});
