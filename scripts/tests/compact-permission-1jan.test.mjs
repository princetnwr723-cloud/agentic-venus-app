// Prince (1 Jan): "sab kuch itna bada hai text aur sab, chota aur
// professional bnao chats setting aur sab" + "harness har command har
// step pe permission maagta hai, bss permission bahut bahut important
// task me magega".
//
// Root cause of the permission spam: the client runs Harness in "smart"
// mode, but desktop/preload.js and desktop/local-main.js whitelisted only
// manual/accept-edits/plan/auto — "smart" fell back to "manual", and
// manual asks before every write and every command.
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
const { VenusHarness, commandRisk } = require(path.join(root, "desktop/lib/venus-harness.js"));

test("bridge passes smart mode through (the har-step permission jad)", () => {
  for (const f of ["desktop/preload.js", "desktop/local-main.js"]) {
    assert.match(read(f), /\["smart", "manual", "accept-edits", "plan", "auto", "beast"\]/, f);
  }
  assert.match(read("lib/venus-harness-client.ts"), /"smart"/);
});

test("only very, very important commands ask", () => {
  const runs = [
    "npm install left-pad", "npm ci", "pip install requests",
    "curl https://example.com/api", "wget https://example.com/file.zip",
    "rm some-file.txt", "del old.log", "chmod +x run.sh",
    "taskkill /IM node.exe", "git commit -m fix", "npm run build",
    "node server.js", "mkdir new-folder", "copy a.txt b.txt",
  ];
  for (const c of runs) assert.notEqual(commandRisk(c), "ask", c);
  const asks = [
    "git push origin main", "git reset --hard HEAD~1", "git clean -fd",
    "npm publish", "rm -rf build", "Remove-Item -Recurse -Force dist",
    "rmdir /s /q dist", "del /s *.tmp", "sudo apt install x",
    "curl -d @data.json https://example.com/upload",
    "terraform destroy", "kubectl delete deployment app",
  ];
  for (const c of asks) assert.equal(commandRisk(c), "ask", c);
  assert.equal(commandRisk("format C:"), "deny");
});

test("smart harness: edits, installs, deletes run; push/restore ask", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venus-compact-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  const h = new VenusHarness({ stateFile: path.join(dir, "..", `${path.basename(dir)}-state.json`) });
  h.trust(dir);
  await h.setSession("chat-1", dir, "folder");
  const write = await h.tool("chat-1", "write_file", { path: "b.txt", content: "x" }, { mode: "smart" });
  assert.equal(write.ok, true);
  const del = await h.tool("chat-1", "delete_file", { path: "b.txt" }, { mode: "smart" });
  assert.equal(del.needsApproval, undefined);
  assert.equal(del.ok, true);
  const cmd = await h.tool("chat-1", "run_command", { command: "echo compact-ok" }, { mode: "smart" });
  assert.equal(cmd.ok, true);
  const unknown = await h.tool("chat-1", "no_such_tool", {}, { mode: "smart" });
  assert.equal(unknown.needsApproval, undefined); // error, not a card
  assert.equal(unknown.ok, false);
  const push = await h.tool("chat-1", "git_push", {}, { mode: "smart" });
  assert.equal(push.needsApproval, true);
  const restore = await h.tool("chat-1", "checkpoint_restore", {}, { mode: "smart" });
  assert.equal(restore.needsApproval, true);
  const worktree = await h.tool("chat-1", "git_worktree", { name: "x" }, { mode: "smart" });
  assert.equal(worktree.needsApproval, undefined);
});

test("compact professional sizes: chat, sidebar, settings", () => {
  const thread = read("components/dashboard/ChatThread.tsx");
  assert.doesNotMatch(thread, /rounded-\[22px\] px-4 py-2\.5 text-\[15px\]/);
  assert.match(thread, /text-\[14px\] leading-\[1\.55\]/);
  const css = read("components/dashboard/workspace.css");
  assert.match(css, /Compact professional density \(Prince 1 Jan/);
  assert.match(css, /\.vs-panel \.vs-chat \{ min-height: 50px/);
  assert.match(css, /\.vs-chat-name \{ font-size: 14px/);
  const settings = read("components/dashboard/SettingsModal.tsx");
  assert.match(settings, /text-\[22px\] font-semibold/);
  assert.doesNotMatch(settings, /text-\[28px\]/);
  const sections = read("components/settings/appubot-sections.tsx");
  assert.match(sections, /text-\[13\.5px\] font-medium text-ink/);
  // phone composer input stays 16px (iOS never auto-zooms)
  assert.match(read("components/dashboard/ChatComposer.tsx"), /cc-ta[^"]*text-\[16px\][^"]*sm:text-\[14\.5px\]/);
});

test("version is 1.0.46 everywhere Prince looks", () => {
  assert.match(read("desktop/package.json"), /"version": "1\.0\.46"/);
  assert.match(read("lib/build-version.ts"), /BUILD_VERSION = "1\.0\.46"/);
});
