// 2 Jan Prince photos: 10-task report. Task 10 (complete website + test
// + deploy ready + daily routine, free deepseek model, Harness on) ended
// "Status: blocked — nothing was built... Every tool call failed with
// 'No tool named ... is currently available' (tried run_command,
// tool_search, list_files, workspace_info)".
// Jad: harness tools run through the JSON reply, but the free model
// called them as NATIVE OpenCode runtime tools, which do not exist
// there. Fix: prompt says so explicitly, and a tool-unavailable
// blocked-final is never accepted — the loop repairs format (bounded)
// and continues the goal.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
// venus-harness-client.ts imports via the @/ alias (Next), which plain
// node cannot resolve — extract the pure helper from source and run it.
const harnessSrc = read("lib/venus-harness-client.ts");
const fnMatch = harnessSrc.match(/export function isToolUnavailableFinal\(text: string\): boolean \{[\s\S]*?\n\}/);
assert.ok(fnMatch, "isToolUnavailableFinal not found in harness client");
const isToolUnavailableFinal = new Function(
  fnMatch[0].replace("export function isToolUnavailableFinal(text: string): boolean", "function isToolUnavailableFinal(text)")
    + "\nreturn isToolUnavailableFinal;",
)();
const photoFinal =
  'Status: blocked — nothing was built, tested or deployed this turn. Every tool call failed with "No tool named ... is currently available" (tried run_command, tool_search, list_files, workspace_info), so I could not inspect the workspace, create the website, run tests, take proof screenshots, or set up the daily morning routine.';

test("photo case: tool-unavailable blocked final is detected", () => {
  assert.equal(isToolUnavailableFinal(photoFinal), true);
  assert.equal(isToolUnavailableFinal("No tool named run_command is currently available"), true);
});

test("normal finals are not flagged", () => {
  assert.equal(isToolUnavailableFinal("Website ready, tests pass, proof attached."), false);
  assert.equal(isToolUnavailableFinal(""), false);
  assert.equal(isToolUnavailableFinal("The tool_search found the right capability and the task is done."), false);
});

test("prompt: tools are JSON-only, never native function calls", () => {
  const src = read("lib/venus-harness-client.ts");
  assert.match(src, /NOT native\/function tools/);
  assert.match(src, /No tool named \.\.\. is currently available/);
});

test("loop repairs format bounded times instead of finishing blocked", () => {
  const src = read("lib/venus-harness-client.ts");
  assert.match(src, /isToolUnavailableFinal\(finalText\) && toolFormatRepairs < 3/);
  assert.match(src, /Repairing tool format — tools run through JSON/);
  assert.match(src, /Do not finish as blocked because of tool format/);
});

test("version 1.0.48", () => {
  assert.match(read("lib/build-version.ts"), /1\.0\.48/);
  assert.match(read("desktop/package.json"), /"version": "1\.0\.48"/);
});
