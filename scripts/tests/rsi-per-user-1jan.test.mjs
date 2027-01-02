// RSI per account (Prince, 1 Jan 2027): lessons, learned skills, audit
// and Full PC Access belong to ONE user. Another user on same device
// starts separate — nothing carries over.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  setBeastUser, beastScopedKey, LESSONS_KEY,
  learnLesson, retrieveLessons, lessonStats,
  appendBeastAudit, readBeastAudit,
  deriveLearnedSkill, saveLearnedSkill, readLearnedSkills,
  setFullPcAccess, isFullPcAccessEnabled,
} from "../../lib/beast-mode.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
function fakeStorage() {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

test("lessons are per user: user B sees none of user A's", () => {
  const s = fakeStorage();
  setBeastUser("userA");
  learnLesson({ task: "check complete pc system report", lesson: "Call system_info once", verified: true }, s);
  assert.equal(retrieveLessons("check complete pc system report", s).length, 1);
  setBeastUser("userB");
  assert.equal(retrieveLessons("check complete pc system report", s).length, 0);
  assert.equal(lessonStats(s).total, 0);
  learnLesson({ task: "check complete pc system report", lesson: "B apna tareeka use kare", verified: true }, s);
  setBeastUser("userA");
  assert.equal(lessonStats(s).total, 1);
  assert.match(retrieveLessons("check complete pc system report", s)[0].lesson, /system_info/);
  setBeastUser(null);
});

test("skills, audit, Full PC Access are per user too", () => {
  const s = fakeStorage();
  setBeastUser("userA");
  saveLearnedSkill(deriveLearnedSkill("build website landing page", "done", []), s);
  appendBeastAudit({ kind: "goal-done", task: "A ka kaam", ok: true }, s);
  setFullPcAccess(true, s);
  assert.equal(isFullPcAccessEnabled(s), true);
  setBeastUser("userB");
  assert.equal(readLearnedSkills(s).length, 0);
  assert.equal(readBeastAudit(s).length, 0);
  assert.equal(isFullPcAccessEnabled(s), false); // B ko A ka ON nahi milta
  setBeastUser("userA");
  assert.equal(readLearnedSkills(s).length, 1);
  assert.equal(readBeastAudit(s).length, 1);
  assert.equal(isFullPcAccessEnabled(s), true);
  setBeastUser(null);
});

test("guest keeps legacy device store; scoped keys carry uid", () => {
  const s = fakeStorage();
  setBeastUser(null);
  learnLesson({ task: "open chrome youtube", lesson: "Chrome kholo phir youtube", verified: true }, s);
  assert.ok(s.map.has(LESSONS_KEY));
  assert.equal(beastScopedKey(LESSONS_KEY, "userA"), `${LESSONS_KEY}:userA`);
  setBeastUser("userA");
  assert.equal(lessonStats(s).total, 0); // guest lessons user A ko nahi milte
  setBeastUser(null);
});

test("wiring: auth sets beast user, settings per account, version 1.0.48", () => {
  assert.match(read("lib/auth-context.tsx"), /setBeastUser\(u\?\.uid \?\? null\)/);
  assert.match(read("components/settings/appubot-sections.tsx"), /isFullPcAccessEnabled\(\)/);
  assert.match(read("components/settings/appubot-sections.tsx"), /Lessons belong to your account only/);
  assert.match(read("lib/build-version.ts"), /1\.0\.48/);
  assert.match(read("desktop/package.json"), /"version": "1\.0\.48"/);
});
