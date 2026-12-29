// Prince, 29 Dec 2026: "meri email owner email me set kr dete hai jisse mai
// apne app ko use kru to koi plan limit na lage".
// His login emails are built in as SHA-256 hashes (lib/owner.ts + postman),
// so owner = unlimited with no OWNER_EMAILS secret to set. The email reaching
// isOwner must be Firebase-verified: verifyFirebaseToken drops unverified
// emails, so an unverified signup with his address inherits nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isOwner } from "../../supabase/functions/postman/index.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const PRINCE = "princetnwr723@gmail.com";

test("postman: Prince is owner with no OWNER_EMAILS secret set", async () => {
  assert.equal(await isOwner({}, PRINCE), true);
  assert.equal(await isOwner({}, "  PrinceTnwr723@Gmail.com "), true);
  assert.equal(await isOwner({}, "agenticvnus@gmail.com"), true);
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
  for (const h of ["e017fc5bfdf20b2339de597a92c889e5afa5e0cafb3365912394e02a8d69d55a",
                   "1ed5bd8770ba98228178343d3212e441cdbdb80931e673006b4ce93144cdd6c0"]) {
    assert.ok(src.includes(h), h);
    assert.ok(postman.includes(h), h);
  }
  assert.ok(!src.includes(PRINCE));
  assert.ok(!postman.includes(PRINCE));
});
