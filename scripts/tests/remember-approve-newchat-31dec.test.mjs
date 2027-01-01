// Prince (31 Dec night): remembered harness folder, whole PC by saying it
// in chat, approval only for important work. (31 Dec late correction:
// the pick/create new-agent page is back, and the tools-check page is gone.)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const { VenusHarness } = require(path.join(root, "desktop/lib/venus-harness.js"));

test("harness folder is remembered across off/on and app restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venus-remember-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  const state = path.join(dir, "..", `${path.basename(dir)}-state.json`);
  const first = new VenusHarness({ stateFile: state });
  first.trust(dir);
  await first.setSession("chat-1", dir, "folder");
  // a brand-new process (app restart) with the same state file
  const second = new VenusHarness({ stateFile: state });
  const info = await second.info("chat-1");
  assert.equal(info.chosen, true);
  assert.equal(info.trusted, true);
  assert.equal(info.scope, "folder");
  const r = await second.tool("chat-1", "read_file", { path: "a.txt" }, { mode: "smart" });
  assert.equal(r.ok, true);
  // whole-PC choice is remembered too
  await second.useWholePc("chat-1");
  const third = new VenusHarness({ stateFile: state });
  const pc = await third.info("chat-1");
  assert.equal(pc.scope, "pc");
  assert.equal(pc.trusted, true);

  const ui = read("components/dashboard/VenusHarness.tsx");
  assert.match(ui, /remembered folder/);
  assert.doesNotMatch(ui, /scopeChosen: false, approval/);
  assert.match(ui, /poore\|pura\|pure/); // "abb poore PC par kaam karo" in chat
  assert.match(ui, /chooseWholePc\(chatId\)/);
});

test("approval only for very important work — normal commands and plan run at once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venus-approve-"));
  const state = path.join(dir, "..", `${path.basename(dir)}-state.json`);
  const h = new VenusHarness({ stateFile: state });
  h.trust(dir);
  await h.setSession("chat-2", dir, "folder");
  const normal = await h.tool("chat-2", "run_command", { command: "node --version" }, { mode: "smart" });
  assert.equal(normal.needsApproval, undefined);
  assert.equal(normal.ok, true);
  const echo = await h.tool("chat-2", "run_command", { command: "echo hello-venus" }, { mode: "smart" });
  assert.equal(echo.needsApproval, undefined);
  const del = await h.tool("chat-2", "run_command", { command: "rm some-file.txt" }, { mode: "smart" });
  assert.equal(del.needsApproval, undefined); // Prince 1 Jan: single-file delete is ordinary
  const install = await h.tool("chat-2", "run_command", { command: "npm install left-pad --dry-run" }, { mode: "smart" });
  assert.equal(install.needsApproval, undefined); // installing is an ordinary dev step
  const push = await h.tool("chat-2", "git_push", {}, { mode: "smart" });
  assert.equal(push.needsApproval, true);

  const client = read("lib/venus-harness-client.ts");
  assert.doesNotMatch(client, /plan_approval/);
  assert.match(client, /onPlan/);
});

test("normal agent: only important tools ask (payment/send/delete), ordinary work runs", () => {
  const core = read("lib/tools/approval-core.ts");
  assert.match(core, /importantTool/);
  assert.match(core, /importantComposioTool/);
  const registry = read("lib/tools/registry.ts");
  assert.match(registry, /importantTool\(toolName, args\)/);
  const composio = read("lib/tools/composio-tools.ts");
  assert.match(composio, /importantComposioTool\(tool, args\)/);
});

test("new-agent page recovered, tools-check page gone (Prince 31 Dec late)", () => {
  const page = read("app/dashboard/page.tsx");
  assert.match(page, /NewChatModal/);
  assert.match(page, /newChatOpen/);
  assert.match(page, /handleCreateAgent/);
  assert.doesNotMatch(page, /handleNewChatDirect|connectedApps=/);
  const modal = read("components/dashboard/NewChatModal.tsx");
  assert.match(modal, /Pick a teammate/);
  assert.match(modal, /Create a new agent/);
  const screen = read("components/dashboard/NewChatScreen.tsx");
  assert.doesNotMatch(screen, /Checking my tools|All set\. You can say:|SuggestionOptions|Check my email deeply/);
});
