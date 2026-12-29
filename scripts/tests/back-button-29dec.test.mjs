import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// Prince's photo (29 Dec): Connectors opened full-page inside the dashboard
// with no way back to chats. Every full-page workspace view now carries a
// labelled Back button.
test("connectors inside dashboard has a labelled Back button to chats", () => {
  const src = read("app/dashboard/page.tsx");
  assert.match(src, /aria-label="Back to chats"[^>]*><ChevronLeft size=\{22\} \/> Back<\/button>\s*<h1 className="cx-title">Connectors<\/h1>/);
  assert.match(src, /onClick=\{\(\) => setWorkspaceView\("chat"\)\} aria-label="Back to chats"/);
});

test("home/library/planning/workflows/usage views have Back via SurfaceShell", () => {
  const src = read("components/surfaces/SurfaceShell.tsx");
  assert.match(src, /setWorkspaceView\("chat"\)\} aria-label="Back to chats"/);
  assert.match(src, /<ArrowLeft size=\{18\} \/> Back<\/button>/);
});

test("standalone connectors page back is labelled, even while loading", () => {
  const src = read("app/connectors/page.tsx");
  const backs = src.match(/aria-label="Back to chats"/g) || [];
  assert.equal(backs.length, 2);
  assert.match(src, /router\.push\("\/dashboard"\)\} aria-label="Back to chats"/);
});

test("build version is 1.0.17 everywhere Prince can see it", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.17"/);
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.17"/);
});
