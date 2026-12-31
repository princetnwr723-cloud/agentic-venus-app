import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// Prince 31 Dec: "iss agent ko smooth bnao, modal selectors aur sab cheej
// chats se leke sab smooth". Jad: draft state page me thi aur koi memo nahi
// tha, isliye har keystroke poora dashboard (sidebar + 60 messages + header
// + model pill) re-render karta tha.
test("typing does not re-render the whole dashboard (memo + stable callbacks)", () => {
  const page = read("app/dashboard/page.tsx");
  assert.match(page, /function useStableCallback/);
  for (const name of ["sbNewChat", "thSuggest", "thReact", "stableModelChange", "hdrConnectors"]) {
    assert.match(page, new RegExp(`const ${name} = useStableCallback`), name);
  }
  // inline arrows on memoised children would defeat the memo
  assert.doesNotMatch(page, /onSuggest=\{\(t\) =>/);
  assert.doesNotMatch(page, /onNewChat=\{\(\) =>/);
  for (const f of [
    "components/dashboard/Sidebar.tsx",
    "components/dashboard/ChatThread.tsx",
    "components/dashboard/ChatHeader.tsx",
    "components/dashboard/ModelPicker.tsx",
    "components/dashboard/VenusHarness.tsx",
    "components/dashboard/CallButton.tsx",
  ]) {
    assert.match(read(f), /export default memo\(/, f);
  }
});

test("chat rows skip off-screen paint, streaming row exempt", () => {
  const src = read("components/dashboard/ChatThread.tsx");
  assert.match(src, /contentVisibility/);
  assert.match(src, /containIntrinsicSize/);
});

test("model selector search stays instant (deferred filter, capped list)", () => {
  const src = read("components/dashboard/ModelPicker.tsx");
  assert.match(src, /useDeferredValue/);
  assert.match(src, /slice\(0, 60\)/);
});

test("harness chat flow does not re-render on typing (per-chat store)", () => {
  const harness = read("components/dashboard/VenusHarness.tsx");
  assert.match(harness, /useSyncExternalStore/);
  assert.match(harness, /submitHarnessTask/);
  const composer = read("components/dashboard/ChatComposer.tsx");
  // composer only subscribes to the on/off boolean, never to steps/state
  assert.match(composer, /useHarnessActive\(chatId\)/);
  assert.doesNotMatch(composer, /draft=\{draft\}[^>]*VenusHarness/s);
});
