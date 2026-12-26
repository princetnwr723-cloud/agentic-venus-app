// Agent profile crash (26 Dec): in the bundled phone app fetch("/api/identity")
// returns fallback HTML with a 200, res.json() is {} and the profile died on
// data.services.length ("This screen hit a problem"). The overview shape is
// normalized before it is trusted, and a non-overview answer reads as
// "email is not set up in the app yet", never a crash or a red error.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  emptyIdentityOverview, hasIdentityOverviewShape, normalizeIdentityOverview,
} from "../../lib/identity-overview.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const EMPTY = { enabled: false, address: null, mails: [], services: [], log: [] };

test("bundled-app fallback shapes normalize to the empty overview", () => {
  for (const raw of [{}, null, undefined, "<!doctype html><html>…", 200, true, [], { error: "nope" }]) {
    assert.deepEqual(normalizeIdentityOverview(raw), EMPTY, JSON.stringify(raw));
    assert.equal(hasIdentityOverviewShape(raw), false, JSON.stringify(raw));
  }
  assert.deepEqual(emptyIdentityOverview(), EMPTY);
});

test("partial and wrong-typed shapes are coerced, never thrown on", () => {
  const d = normalizeIdentityOverview({
    enabled: "yes",
    address: 42,
    mails: [{ id: 7, from: "a@b.c", codes: ["123456", 9, null], links: "x" }, null, "junk"],
    services: [{ domain: "example.com", mails: "3", codes: [1, "654321"], used: 1 }],
    log: [{ at: "1700000000000", kind: "mail" }, { at: "soon" }],
    mailError: "",
  });
  assert.equal(d.enabled, false);
  assert.equal(d.address, null);
  assert.equal(d.mails.length, 1);
  assert.deepEqual(d.mails[0].codes, ["123456"]);
  assert.deepEqual(d.mails[0].links, []);
  assert.equal(d.services[0].mails, 3);
  assert.deepEqual(d.services[0].codes, ["654321"]);
  assert.equal(d.services[0].used, false);
  assert.equal(d.log[0].at, 1700000000000);
  assert.equal(d.log[1].at, 0);
  assert.equal("mailError" in d, false);
  // the exact crash line from the phone is now safe on every shape
  for (const raw of [{}, null, { services: undefined }, { mails: null, log: "x" }]) {
    const o = normalizeIdentityOverview(raw);
    assert.equal(o.services.length, 0);
    assert.equal(o.mails.length, 0);
    assert.equal(o.log.length, 0);
  }
});

test("a real server overview passes through unchanged in substance", () => {
  const raw = {
    enabled: true,
    address: "main.abc@agents.example.com",
    mails: [{ id: "1", from: "x@y.z", domain: "y.z", subject: "Hi", at: "2026-12-26", intro: "", body: "b", codes: ["111111"], links: [] }],
    services: [{ domain: "y.z", mails: 1, lastAt: "2026-12-26", lastSubject: "Hi", codes: ["111111"], used: true }],
    log: [{ at: 1700000000000, kind: "created", site: "y.z", text: "Inbox created" }],
  };
  assert.equal(hasIdentityOverviewShape(raw), true);
  assert.deepEqual(normalizeIdentityOverview(raw), raw);
  const withError = normalizeIdentityOverview({ ...raw, mailError: "mailbox down" });
  assert.equal(withError.mailError, "mailbox down");
});

test("profile: invalid overview shows local data, calm email card, no fake success", () => {
  const ip = read("components/dashboard/IdentityPanel.tsx");
  assert.match(ip, /hasIdentityOverviewShape\(raw\)/);
  assert.match(ip, /normalizeIdentityOverview\(raw\)/);
  assert.match(ip, /setUnavailable\(true\)/);
  assert.match(ip, /setData\(emptyIdentityOverview\(\)\)/);
  assert.match(ip, /Coworker email is not set up yet/);
  assert.doesNotMatch(ip, /coming in the app/);
  // no blind trust left: services/mails maps are guarded, placeholder is checked
  assert.doesNotMatch(ip, /\{data\.services\.map/);
  assert.doesNotMatch(ip, /\{data\.mails\.map/);
  assert.doesNotMatch(ip, /onEmailCreated\(String\(d\.placeholder\)\)/);
  assert.match(ip, /typeof d\.placeholder !== "string"/);
  // local profile data still renders without the server
  assert.match(ip, /watchChatRuns\(owner, chatId, setRuns\)/);
  assert.match(ip, /\{computer\}/);
  assert.match(ip, /\{model\}/);

  const card = read("components/dashboard/CoworkerEmailCard.tsx");
  assert.match(card, /Array\.isArray\(d\.coworkers\)/);
  assert.match(card, /Coworker email is not set up yet/);
  assert.doesNotMatch(card, /coming in the app/);
});
