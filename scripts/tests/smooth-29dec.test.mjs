// 29 Dec 2026 smoothness: Prince — group drag and the agent inside the
// chat were not smooth. Guards: streamed chunks coalesce to ~one dashboard
// update per 50ms, unchanged messages do not re-parse markdown or re-run
// card extraction, drag work happens once per animation frame with a DOM
// highlight (no sidebar re-render per target change, no clone drop-shadow
// filter), and a dropped group appears immediately, then reconciles.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createCoalescedEmitter, dragAutoScrollDelta, dropOptimisticChat,
  isOptimisticChatId, OPTIMISTIC_GROUP_PREFIX, replaceOptimisticChat,
} from "../../lib/smooth-core.ts";

const src = (rel) => readFileSync(new URL("../../" + rel, import.meta.url), "utf8");

/** Fake clock + scheduler so coalescing is tested without real timers. */
function harness(minMs = 50) {
  let t = 0;
  const timers = new Map();
  let nextId = 1;
  const emitted = [];
  const emitter = createCoalescedEmitter((v) => emitted.push(v), {
    minMs,
    now: () => t,
    schedule: (delay, cb) => { const id = nextId++; timers.set(id, { at: t + delay, cb }); return id; },
    unschedule: (id) => timers.delete(id),
  });
  const advance = (ms) => {
    t += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= t) { timers.delete(id); timer.cb(); }
  };
  return { emitter, emitted, advance, pendingTimers: () => timers.size };
}

test("stream coalescing: first chunk at once, a burst collapses to one update", () => {
  const { emitter, emitted, advance } = harness();
  emitter.push("H");
  assert.deepEqual(emitted, ["H"]); // responsive first paint
  for (const s of ["He", "Hel", "Hell", "Hello"]) { advance(5); emitter.push(s); }
  assert.deepEqual(emitted, ["H"]); // 25ms of chunks, no extra renders
  advance(30); // window passes
  assert.deepEqual(emitted, ["H", "Hello"]); // only the newest text
});

test("stream coalescing: steady chunks emit at most once per window", () => {
  const { emitter, emitted, advance } = harness(50);
  for (let i = 0; i < 40; i++) { emitter.push(`chunk-${i}`); advance(10); }
  // 400ms of chunks every 10ms -> about 400/50 + first, never 40
  assert.ok(emitted.length <= 10, `emitted ${emitted.length} times`);
  emitter.flush();
  assert.equal(emitted[emitted.length - 1], "chunk-39");
});

test("flush shows the final text; cancel drops pending so a removed placeholder stays gone", () => {
  const a = harness();
  a.emitter.push("a");
  a.advance(10);
  a.emitter.push("ab");
  a.emitter.flush();
  assert.deepEqual(a.emitted, ["a", "ab"]);
  assert.equal(a.pendingTimers(), 0);

  const b = harness();
  b.emitter.push("x");
  b.advance(10);
  b.emitter.push("xy");
  b.emitter.cancel();
  b.advance(500);
  assert.deepEqual(b.emitted, ["x"]);
  assert.equal(b.pendingTimers(), 0);
});

test("drag auto-scroll: still in the middle, faster deeper into the edge", () => {
  assert.equal(dragAutoScrollDelta(300, 100, 500), 0);
  assert.ok(dragAutoScrollDelta(150, 100, 500) < 0); // near top scrolls up
  assert.ok(dragAutoScrollDelta(460, 100, 500) > 0); // near bottom scrolls down
  assert.ok(Math.abs(dragAutoScrollDelta(105, 100, 500)) > Math.abs(dragAutoScrollDelta(150, 100, 500)));
  assert.ok(Math.abs(dragAutoScrollDelta(495, 100, 500)) <= 14); // capped per frame
});

test("optimistic group: temp chat swaps for the real one in place, never duplicated", () => {
  const temp = { id: `${OPTIMISTIC_GROUP_PREFIX}1-x`, agentName: "Team" };
  const other = { id: "a", agentName: "A" };
  const real = { id: "real-id", agentName: "Team" };
  assert.ok(isOptimisticChatId(temp.id));
  assert.ok(!isOptimisticChatId(real.id));
  assert.deepEqual(replaceOptimisticChat([temp, other], temp.id, real), [real, other]);
  // real already arrived another way: temp copy is dropped, no duplicate
  assert.deepEqual(replaceOptimisticChat([temp, real, other], temp.id, real), [real, other]);
  assert.deepEqual(dropOptimisticChat([temp, other], temp.id), [other]);
});

test("wiring: dashboard coalesces stream text and flushes/cancels around the placeholder", () => {
  const page = src("app/dashboard/page.tsx");
  assert.match(page, /createCoalescedEmitter<string>/);
  assert.match(page, /streamView\?\.push\(/);
  assert.match(page, /finally \{ streamView\.flush\(\); \}/);
  assert.match(page, /streamView\?\.cancel\(\); \/\/ nothing pending may resurrect/);
  // the raw per-chunk path is gone
  assert.doesNotMatch(page, /const showText = \(t: string\) => showPlaceholder/);
});

test("wiring: optimistic group shows before the network, reconciles, undoes on failure", () => {
  const page = src("app/dashboard/page.tsx");
  const inner = page.slice(page.indexOf("async function createGroupInner"), page.indexOf("Drag-and-drop merge"));
  assert.ok(inner.indexOf("setChats((prev) => [temp, ...prev])") < inner.indexOf("await fetchAccess"), "temp group on screen before plan check");
  assert.ok(inner.indexOf("setActiveId(tempId)") < inner.indexOf("await createChat"), "temp group open before Firestore create");
  assert.match(inner, /replaceOptimisticChat\(chatsRef\.current, tempId, group\)/);
  assert.match(inner, /undoOptimistic\(\); toast\(groupFullMessage/);
  assert.match(inner, /catch \{\s*undoOptimistic\(\);/);
  // messages typed during the gap ride over; a deleted temp group stays deleted
  assert.match(inner, /tempNow\.messages\.filter\(\(m\) => m\.at !== welcome\.at\)/);
  assert.match(inner, /deleteChat\(user\.uid, group\.id\)/);
});

test("wiring: markdown is memoized and message derivation is cached by identity", () => {
  const md = src("components/Markdown.tsx");
  assert.match(md, /const Markdown = memo\(MarkdownView\);/);
  assert.match(md, /export default Markdown;/);
  const thread = src("components/dashboard/ChatThread.tsx");
  assert.match(thread, /new WeakMap<ChatMessage, Derived>\(\)/);
  assert.match(thread, /const d = derivedOf\(m, chatId \?\? ""\);/);
  // extraction runs only inside derivedOf (once per message), not inline per render
  assert.equal(thread.match(/extractJobCards\(body\)/g)?.length, 1);
  assert.equal(thread.match(/extractConnectCards\(jobExtract\.text/g)?.length, 1);
});

test("wiring: drag is frame-coalesced, highlight is DOM-only, clone has no drop-shadow filter", () => {
  const sidebar = src("components/dashboard/Sidebar.tsx");
  const css = src("components/dashboard/workspace.css");
  // pointermove only records the point; one rAF does the work
  assert.match(sidebar, /pendingMove = \{ x: ev\.clientX, y: ev\.clientY \};\s*scheduleFrame\(\);/);
  assert.match(sidebar, /requestAnimationFrame\(frame\)/);
  assert.match(sidebar, /flushFrame\(\);/); // fast flick: drop target never a frame stale
  // target changes never setState the sidebar
  assert.doesNotMatch(sidebar, /setDrag\(\{ chat, targetId \}\)/);
  assert.doesNotMatch(sidebar, /drag\?\.targetId/);
  assert.match(sidebar, /classList\.add\("grp-drop-on"\)/);
  assert.match(sidebar, /cloneLabelRef/);
  // frame-based auto-scroll that keeps gliding while the pointer rests
  assert.match(sidebar, /dragAutoScrollDelta\(lastY, scrollerRect\.top, scrollerRect\.bottom\)/);
  assert.match(sidebar, /if \(session\.active && autoScroll\(\)\) scheduleFrame\(\);/);
  // cleanup cancels the frame and clears the highlight
  assert.match(sidebar, /cancelAnimationFrame\(raf\)/);
  assert.match(sidebar, /clearHighlight\(\);/);
  // the expensive CPU-paint filter is gone from the clone
  assert.doesNotMatch(css, /\.grp-drag-clone \{[^}]*filter: drop-shadow/);
});
