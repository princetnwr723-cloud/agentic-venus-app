"use strict";
// Venus Harness (Prince, 31 Dec): the local coding harness inside the PC app.
// It only runs after the person chooses Harness in the chat box and trusts a
// folder. The renderer owns the model loop (chat model + user key); this main
// process module owns every local file / terminal / Git action and enforces
// the folder boundary, secret guard, permission rules and checkpoints.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { spawn } = require("child_process");

const MAX_READ_BYTES = 240_000;
const MAX_WRITE_BYTES = 1_500_000;
const MAX_SEARCH_FILES = 12_000;
const MAX_LIST_FILES = 2_000;
const MAX_OUTPUT_CHARS = 60_000;
const IGNORED_DIRS = new Set([
  ".git", "node_modules", ".next", "dist", "build", "out", "coverage",
  ".turbo", ".cache", "vendor", "__pycache__", ".venv", "venv", "target",
]);
const SECRET_BASENAMES = new Set([
  ".env", ".env.local", ".env.production", ".env.development", ".env.test",
  "credentials.json", "service-account.json", "id_rsa", "id_ed25519",
  ".npmrc", ".pypirc", ".netrc",
]);
const READ_TOOLS = new Set([
  "list_files", "search_text", "read_file", "git_status", "git_diff",
  "memory_list", "memory_read", "skill_list", "skill_read", "agent_list",
  "agent_read", "workspace_info", "system_info",
]);
const WRITE_TOOLS = new Set([
  "write_file", "edit_file", "apply_patch", "delete_file", "memory_write",
  "checkpoint_restore",
]);
const COMMAND_TOOLS = new Set(["run_command", "git_commit", "git_push", "git_worktree"]);

function cleanText(value, max = 4000) {
  return String(value ?? "").replace(/\0/g, "").slice(0, max);
}
function sha(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}
function nowId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
function toPosix(p) { return String(p).split(path.sep).join("/"); }
function scrubSecrets(text) {
  return String(text ?? "")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{12,}|xai-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|pplx-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|AKIA[0-9A-Z]{16})\b/g, "•••")
    .replace(/((?:api[_-]?key|access[_-]?token|secret|password|authorization)\s*[:=]\s*)[^\s"']+/gi, "$1•••");
}
function isSecretPath(rel) {
  const parts = toPosix(rel).split("/").filter(Boolean);
  const base = (parts[parts.length - 1] || "").toLowerCase();
  if (SECRET_BASENAMES.has(base)) return true;
  if (/^\.env(\..+)?$/.test(base) && !/example|sample|template/.test(base)) return true;
  if (/\.(pem|key|p12|pfx|keystore)$/i.test(base)) return true;
  if (parts.some((p) => [".ssh", ".aws", ".gnupg"].includes(p.toLowerCase()))) return true;
  if (/credential|secret|private[-_]?key/i.test(base) && !/example|sample|template|test|spec/i.test(base)) return true;
  return false;
}
function globToRegExp(glob) {
  const g = cleanText(glob, 300).trim();
  if (!g) return null;
  let out = "^";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") { out += ".*"; i++; if (g[i + 1] === "/") i++; }
    else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return new RegExp(out + "$", "i");
}
function patternMatches(pattern, value) {
  const p = cleanText(pattern, 500).trim();
  if (!p) return false;
  if (p === "*") return true;
  const re = globToRegExp(p.includes("*") || p.includes("?") ? p : `*${p}*`);
  return Boolean(re && re.test(String(value ?? "")));
}
function permissionDecision(settings, tool, args = {}) {
  const perms = settings && typeof settings === "object" ? settings.permissions || {} : {};
  const subject = `${tool} ${args.path || ""} ${args.command || ""} ${args.message || ""}`.trim();
  const lists = [
    ["deny", Array.isArray(perms.deny) ? perms.deny : []],
    ["ask", Array.isArray(perms.ask) ? perms.ask : []],
    ["allow", Array.isArray(perms.allow) ? perms.allow : []],
  ];
  for (const [decision, patterns] of lists) {
    for (const raw of patterns) {
      const pattern = String(raw ?? "").trim();
      if (!pattern) continue;
      // Claude-style Bash(git push *) and Edit(src/**), plus plain tool names.
      const m = /^([A-Za-z_]+)\((.*)\)$/.exec(pattern);
      if (m) {
        const aliases = { bash: "run_command", read: "read_file", edit: "edit_file", write: "write_file" };
        const wanted = aliases[m[1].toLowerCase()] || m[1];
        if (wanted === tool && patternMatches(m[2], args.command || args.path || subject)) return decision;
      } else if (pattern === tool || patternMatches(pattern, subject)) return decision;
    }
  }
  return null;
}
function commandRisk(command) {
  const c = cleanText(command, 4000).trim();
  const lower = c.toLowerCase();
  const catastrophic = [
    /\b(format|diskpart|mkfs|shutdown|restart-computer|stop-computer)\b/,
    /\brm\s+(-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r)\s+(\/|~|\$home|[a-z]:\\)(\s|$)/,
    /\b(remove-item|rmdir|del)\b[^\n]*\b(c:\\windows|c:\\users\\[^\\]+\\appdata|\/etc|\/usr|\/home)\b/,
    /\breg\s+(delete|add)\b/,
    /\bnet\s+user\b.*\/add/,
    /\b(curl|wget|invoke-webrequest)\b[^\n|]*\|\s*(sh|bash|powershell|pwsh|iex|invoke-expression)\b/,
    /\b(mimikatz|sekurlsa|lsass)\b/,
  ];
  if (catastrophic.some((re) => re.test(lower))) return "deny";
  // Prince (1 Jan): permission ONLY for very, very important work.
  // Installing packages, reading a URL, deleting one file, chmod, killing
  // a stuck process — ordinary dev steps, they run without asking.
  // Ask only when it leaves the PC, publishes/deploys/destroys, wipes a
  // tree, or needs admin rights.
  const ask = [
    /\bgit\s+(push\b|reset\s+--hard\b|clean\s+-[^\s]*f|branch\s+-D\b)/,
    /\b(npm|pnpm|yarn|bun|cargo|gem|composer|twine)\s+publish\b/,
    /\b(docker|kubectl|terraform|aws|gcloud|az|vercel|netlify|flyctl|railway)\b[^\n]*\b(delete|destroy|remove|deploy|apply|push)\b/,
    /\brm\s+(-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r|-[^\s]*r)\b/,
    /\b(remove-item)\b[^\n]*-recurse\b/,
    /\b(rmdir|rd)\b[^\n]*\/s\b/,
    /\b(del|erase)\b[^\n]*\/s\b/,
    /\b(curl|wget|invoke-webrequest|invoke-restmethod)\b[^\n]*(\s-d\s+@|--data(-binary|-raw)?\s+@|-F\s+\S+=@|--upload-file|\s-T\s)/,
    /\bscp\b[^\n]*\S+@\S+:/,
    /(^|\s)(sudo|runas)\b/,
  ];
  if (ask.some((re) => re.test(lower))) return "ask";
  const safe = [
    /^(npm|pnpm|yarn|bun)\s+(test|run\s+(test|build|lint|check|typecheck|dev))\b/,
    /^(node|python|python3|pytest|go\s+test|cargo\s+test|dotnet\s+test|mvn\s+test|gradle\w*\s+test)\b/,
    /^git\s+(status|diff|log|show|branch|rev-parse|ls-files)\b/,
    /^(ls|dir|pwd|whoami|node\s+--version|npm\s+--version|python\s+--version)\b/,
  ];
  if (safe.some((re) => re.test(lower))) return "safe";
  return "normal";
}

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}
function listNames(dir, suffix = "") {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => !suffix || e.name.toLowerCase().endsWith(suffix))
      .map((e) => ({ name: e.name, directory: e.isDirectory() }))
      .slice(0, 200);
  } catch { return []; }
}
function readSmall(file, max = 32_000) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 2_000_000) return "";
    return fs.readFileSync(file, "utf8").slice(0, max);
  } catch { return ""; }
}

class VenusHarness {
  constructor({ stateFile, log = () => {}, platform = process.platform, homeDir = os.homedir() } = {}) {
    this.stateFile = stateFile;
    this.log = log;
    this.platform = platform;
    this.homeDir = homeDir;
    this.sessions = new Map(); // chatId -> { root, trustedAt, checkpointId }
    this.running = new Map(); // chatId -> child process
    this.state = stateFile ? readJsonSafe(stateFile, { trusted: {}, chats: {} }) : { trusted: {}, chats: {} };
    if (!this.state.trusted || typeof this.state.trusted !== "object") this.state.trusted = {};
    // Prince (31 Dec night): the folder/scope a chat chose is remembered.
    // Harness off -> normal work -> Harness on again (even after an app
    // restart) must not ask for the folder again.
    if (!this.state.chats || typeof this.state.chats !== "object") this.state.chats = {};
  }

  saveState() {
    if (this.stateFile) writeJsonAtomic(this.stateFile, this.state);
  }
  canonicalRoot(root) {
    const raw = cleanText(root, 2000).trim();
    if (!raw) throw new Error("Choose a folder first.");
    const resolved = fs.realpathSync(path.resolve(raw));
    const st = fs.statSync(resolved);
    if (!st.isDirectory()) throw new Error("That is not a folder.");
    return resolved;
  }
  trustKey(root) { return sha(root.toLowerCase()); }
  isTrusted(root) { return Boolean(this.state.trusted[this.trustKey(root)]); }
  trust(root) {
    const canonical = this.canonicalRoot(root);
    this.state.trusted[this.trustKey(canonical)] = { root: canonical, trustedAt: Date.now() };
    this.saveState();
    return canonical;
  }
  untrust(root) {
    const canonical = this.canonicalRoot(root);
    delete this.state.trusted[this.trustKey(canonical)];
    this.saveState();
    return canonical;
  }
  setSession(chatId, root, scope = "folder") {
    const id = cleanText(chatId || "main", 160) || "main";
    const canonical = this.canonicalRoot(root);
    const prev = this.sessions.get(id);
    const nextScope = scope === "pc" ? "pc" : "folder";
    this.sessions.set(id, {
      root: canonical,
      scope: nextScope,
      checkpointId: prev?.root === canonical && prev?.scope === nextScope ? prev.checkpointId : null,
    });
    this.state.chats[id] = { root: canonical, scope: nextScope, at: Date.now() };
    this.saveState();
    return this.info(id);
  }
  // Prince (31 Dec): the agent asks in chat — local folder, or whole PC?
  // Choosing whole PC is the explicit consent: work starts in the home
  // folder, absolute paths elsewhere on this PC are allowed, secret files
  // stay blocked and risky steps still ask. Nothing runs before the choice.
  async useWholePc(chatId) {
    const home = this.canonicalRoot(this.homeDir);
    this.trust(home);
    return this.setSession(chatId, home, "pc");
  }
  rememberedSession(id) {
    let s = this.sessions.get(id);
    if (s) return s;
    const saved = this.state.chats[id];
    if (!saved?.root) return null;
    try {
      const root = this.canonicalRoot(saved.root);
      s = { root, scope: saved.scope === "pc" ? "pc" : "folder", checkpointId: null };
      this.sessions.set(id, s);
      return s;
    } catch { return null; }
  }
  session(chatId) {
    const id = cleanText(chatId || "main", 160) || "main";
    const s = this.rememberedSession(id);
    if (!s) throw new Error("Choose a folder for Venus Harness first.");
    if (!this.isTrusted(s.root)) throw new Error("Trust this folder before Venus Harness can work in it.");
    return { id, ...s };
  }
  settings(root) {
    const candidates = [
      path.join(root, ".agenticvenus", "settings.json"),
      path.join(root, ".agenticvenus", "settings.local.json"),
      path.join(root, ".claude", "settings.json"),
      path.join(root, ".claude", "settings.local.json"),
    ];
    const merged = { permissions: { allow: [], ask: [], deny: [] }, hooks: {} };
    for (const file of candidates) {
      const data = readJsonSafe(file, null);
      if (!data || typeof data !== "object") continue;
      for (const k of ["allow", "ask", "deny"]) {
        if (Array.isArray(data.permissions?.[k])) merged.permissions[k].push(...data.permissions[k].map(String));
      }
      if (data.hooks && typeof data.hooks === "object") {
        for (const [event, hooks] of Object.entries(data.hooks)) {
          if (!Array.isArray(hooks)) continue;
          merged.hooks[event] = [...(merged.hooks[event] || []), ...hooks];
        }
      }
    }
    return merged;
  }
  resolvePath(root, rel, { allowMissing = false, scope = "folder" } = {}) {
    const raw = cleanText(rel, 2000).trim().replace(/\\/g, "/");
    if (!raw || raw.includes("\0")) throw new Error("A file path is required.");
    const absolute = path.isAbsolute(raw) || /^[a-z]:\//i.test(raw);
    if (absolute && scope !== "pc") throw new Error("Use a path inside the chosen folder.");
    const target = absolute ? path.resolve(raw) : path.resolve(root, raw);
    if (scope !== "pc" && !isInside(root, target)) throw new Error("That path is outside the chosen folder.");
    const relative = scope === "pc" && !isInside(root, target)
      ? toPosix(target)
      : toPosix(path.relative(root, target));
    if (isSecretPath(relative)) throw new Error("That file is protected because it may contain secrets.");
    // Symlink guard: the real target (or its nearest existing parent) must
    // still be inside the trusted folder.
    let probe = target;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const realProbe = fs.realpathSync(probe);
    if (scope !== "pc" && !isInside(root, realProbe)) throw new Error("That path leaves the chosen folder through a link.");
    if (scope === "pc" && isSecretPath(toPosix(realProbe))) throw new Error("That file is protected because it may contain secrets.");
    if (!allowMissing && !fs.existsSync(target)) throw new Error(`File not found: ${relative}`);
    return { target, relative };
  }
  walk(root, { max = MAX_SEARCH_FILES, includeIgnored = false } = {}) {
    const out = [];
    const stack = [root];
    while (stack.length && out.length < max) {
      const dir = stack.pop();
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (out.length >= max) break;
        const full = path.join(dir, entry.name);
        const rel = toPosix(path.relative(root, full));
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (!includeIgnored && IGNORED_DIRS.has(entry.name)) continue;
          if (rel === ".agenticvenus/checkpoints" || rel === ".agenticvenus/worktrees") continue;
          stack.push(full);
        } else if (entry.isFile() && !isSecretPath(rel)) out.push({ full, rel });
      }
    }
    return out.sort((a, b) => a.rel.localeCompare(b.rel));
  }
  async git(root, args, timeoutMs = 30_000) {
    return this.exec(root, "git", args, { timeoutMs, shell: false });
  }
  exec(root, command, args = [], { timeoutMs = 120_000, shell = true, envExtra = {}, chatId = null } = {}) {
    return new Promise((resolve) => {
      const env = { ...process.env, ...envExtra, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" };
      for (const key of Object.keys(env)) {
        if (/(API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)) delete env[key];
      }
      let child;
      try {
        if (shell) {
          const isWin = this.platform === "win32";
          child = spawn(isWin ? "powershell.exe" : (process.env.SHELL || "/bin/bash"),
            isWin ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command] : ["-lc", command],
            { cwd: root, env, windowsHide: true });
        } else {
          child = spawn(command, args, { cwd: root, env, windowsHide: true });
        }
      } catch (e) {
        resolve({ ok: false, code: null, stdout: "", stderr: e.message, timedOut: false });
        return;
      }
      if (chatId) this.running.set(chatId, child);
      let stdout = "", stderr = "", timedOut = false;
      const cap = (s) => s.length > MAX_OUTPUT_CHARS ? s.slice(0, MAX_OUTPUT_CHARS) + "\n…output trimmed…" : s;
      child.stdout?.on("data", (d) => { stdout = cap(stdout + d.toString()); });
      child.stderr?.on("data", (d) => { stderr = cap(stderr + d.toString()); });
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGTERM"); } catch {}
        setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 2500).unref?.();
      }, Math.max(1000, Math.min(timeoutMs, 600_000)));
      child.on("error", (e) => {
        clearTimeout(timer);
        if (chatId && this.running.get(chatId) === child) this.running.delete(chatId);
        resolve({ ok: false, code: null, stdout: scrubSecrets(stdout), stderr: scrubSecrets(e.message), timedOut });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (chatId && this.running.get(chatId) === child) this.running.delete(chatId);
        resolve({
          ok: code === 0 && !timedOut, code, timedOut,
          stdout: scrubSecrets(stdout).trim(), stderr: scrubSecrets(stderr).trim(),
        });
      });
    });
  }
  stop(chatId) {
    const id = cleanText(chatId || "main", 160) || "main";
    const child = this.running.get(id);
    if (!child) return { ok: true, stopped: false };
    try { child.kill("SIGTERM"); } catch {}
    return { ok: true, stopped: true };
  }
  async info(chatId) {
    const s = this.rememberedSession(cleanText(chatId || "main", 160) || "main");
    if (!s) return { ok: true, chosen: false, trusted: false };
    const root = s.root;
    const files = this.walk(root, { max: 400 });
    const rules = {};
    for (const name of ["AGENTS.md", "CLAUDE.md", "README.md"]) {
      const text = readSmall(path.join(root, name), name === "README.md" ? 6000 : 32_000);
      if (text) rules[name] = text;
    }
    const pkg = readJsonSafe(path.join(root, "package.json"), null);
    const gitProbe = await this.git(root, ["rev-parse", "--is-inside-work-tree"], 8000);
    let git = { repository: false };
    if (gitProbe.ok && /true/.test(gitProbe.stdout)) {
      const [branch, status] = await Promise.all([
        this.git(root, ["branch", "--show-current"], 8000),
        this.git(root, ["status", "--short"], 8000),
      ]);
      git = { repository: true, branch: branch.stdout.trim(), status: status.stdout.trim().slice(0, 6000) };
    }
    const skills = [];
    for (const base of [".agenticvenus/skills", ".agents/skills", ".claude/skills"]) {
      for (const item of listNames(path.join(root, base))) {
        if (item.directory && fs.existsSync(path.join(root, base, item.name, "SKILL.md"))) skills.push({ name: item.name, path: `${base}/${item.name}/SKILL.md` });
      }
    }
    const agents = [];
    for (const base of [".agenticvenus/agents", ".codex/agents", ".claude/agents"]) {
      for (const item of listNames(path.join(root, base))) {
        if (!item.directory && /\.(md|toml|json)$/i.test(item.name)) agents.push({ name: item.name.replace(/\.(md|toml|json)$/i, ""), path: `${base}/${item.name}` });
      }
    }
    return {
      ok: true, chosen: true, trusted: this.isTrusted(root), root,
      scope: s.scope === "pc" ? "pc" : "folder",
      name: s.scope === "pc" ? "Whole PC" : path.basename(root), fileCount: files.length,
      topFiles: files.slice(0, 120).map((f) => f.rel),
      rules, scripts: pkg && typeof pkg.scripts === "object" ? pkg.scripts : {},
      git, skills: skills.slice(0, 100), agents: agents.slice(0, 100),
      memory: listNames(path.join(root, ".agenticvenus", "memory")).filter((x) => !x.directory).map((x) => x.name),
      settings: this.settings(root),
    };
  }
  checkpoint(chatId, root, relative) {
    const session = this.sessions.get(chatId);
    if (!session) return;
    if (!session.checkpointId) session.checkpointId = nowId();
    const dir = path.join(root, ".agenticvenus", "checkpoints", session.checkpointId);
    const manifestFile = path.join(dir, "manifest.json");
    const manifest = readJsonSafe(manifestFile, { id: session.checkpointId, createdAt: Date.now(), files: {} });
    if (Object.prototype.hasOwnProperty.call(manifest.files, relative)) return;
    const { target } = this.resolvePath(root, relative, { allowMissing: true, scope: session.scope });
    const exists = fs.existsSync(target) && fs.statSync(target).isFile();
    manifest.files[relative] = { existed: exists, savedAs: exists ? sha(relative) : null, target };
    if (exists) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(target, path.join(dir, sha(relative)));
    }
    writeJsonAtomic(manifestFile, manifest);
  }
  async runHooks(root, event, tool, args) {
    const settings = this.settings(root);
    const hooks = Array.isArray(settings.hooks?.[event]) ? settings.hooks[event] : [];
    const results = [];
    for (const hook of hooks.slice(0, 10)) {
      const command = typeof hook === "string" ? hook : cleanText(hook?.command, 2000);
      const matcher = typeof hook === "object" ? cleanText(hook.matcher, 300) : "";
      if (!command || (matcher && !patternMatches(matcher, tool))) continue;
      if (commandRisk(command) === "deny") {
        results.push({ event, command, ok: false, blocked: true, stderr: "Hook command blocked by Venus Harness safety." });
        continue;
      }
      const r = await this.exec(root, command, [], {
        timeoutMs: 60_000,
        envExtra: { VENUS_HARNESS_EVENT: event, VENUS_HARNESS_TOOL: tool, VENUS_HARNESS_PATH: cleanText(args.path, 1000) },
      });
      results.push({ event, command, ...r });
      if (event === "PreToolUse" && !r.ok) break;
    }
    return results;
  }
  async tool(chatId, tool, args = {}, { approved = false, mode = "manual" } = {}) {
    const s = this.session(chatId);
    const root = s.root;
    const name = cleanText(tool, 80).trim();
    const input = args && typeof args === "object" ? args : {};
    const settings = this.settings(root);
    const decision = permissionDecision(settings, name, input);
    if (decision === "deny") return { ok: false, denied: true, error: "This action is denied by the project permission rules." };
    if (mode === "plan" && !READ_TOOLS.has(name)) {
      return { ok: false, denied: true, error: "The planning pass is read-only. Finish with a plan; changes start after the user approves it." };
    }
    const needsApproval = (() => {
      if (approved || decision === "allow") return false;
      if (decision === "ask") return true;
      if (READ_TOOLS.has(name)) return false;
      // Prince (1 Jan): permission ONLY for very, very important work.
      // Edits and single-file deletes run at once — every touched file is
      // checkpointed first, so they are undoable. Restoring a checkpoint
      // overwrites many files at once, so that one still asks.
      if (WRITE_TOOLS.has(name)) return mode === "manual" || (mode === "smart" && name === "checkpoint_restore");
      if (name === "run_command") {
        const risk = commandRisk(input.command);
        if (risk === "deny") return false;
        if (mode === "smart" || mode === "auto") return risk === "ask";
        return true;
      }
      // Commit/push leave a permanent mark (push leaves the PC) — ask.
      // A worktree is just a local copy; it runs without asking.
      if (name === "git_commit" || name === "git_push") return true;
      // Unknown tool: no permission card — execute() answers "unknown
      // tool" and the model picks a real one (Prince 1 Jan: har step par
      // permission nahi).
      return false;
    })();
    if (name === "run_command" && commandRisk(input.command) === "deny") {
      return { ok: false, denied: true, error: "That command is blocked because it could damage the computer." };
    }
    if (needsApproval) return { ok: false, needsApproval: true, tool: name, args: input };

    const preHooks = await this.runHooks(root, "PreToolUse", name, input);
    const blockedHook = preHooks.find((h) => !h.ok);
    if (blockedHook) return { ok: false, denied: true, error: `A project hook stopped this step: ${blockedHook.stderr || blockedHook.stdout || blockedHook.command}`, hooks: preHooks };

    let result;
    try {
      result = await this.execute(s.id, root, name, input);
    } catch (e) {
      result = { ok: false, error: scrubSecrets(e?.message || "Venus Harness could not finish that step.") };
    }
    const postHooks = await this.runHooks(root, "PostToolUse", name, input);
    if (postHooks.length) result = { ...result, hooks: [...preHooks, ...postHooks] };
    return result;
  }
  async execute(chatId, root, name, input) {
    const scope = this.sessions.get(chatId)?.scope === "pc" ? "pc" : "folder";
    const rp = (rel, opts = {}) => this.resolvePath(root, rel, { ...opts, scope });
    switch (name) {
      case "workspace_info": return this.info(chatId);
      case "system_info": {
        // Prince (1 Jan): "check my complete system" atka raha — model
        // poora home folder list/search karke report banane ki koshish
        // karta tha. Ek native read-only call me poori system report ka
        // data mil jata hai, reply turant aata hai. Koi secret nahi.
        const gb = (n) => Math.round((Number(n) / 1e9) * 10) / 10;
        const cpus = os.cpus() || [];
        let disk = null;
        try {
          const st = fs.statfsSync(root);
          disk = {
            totalGB: gb(st.blocks * st.bsize),
            freeGB: gb(st.bavail * st.bsize),
          };
        } catch { /* disk stats optional */ }
        let homeEntries = null;
        try { homeEntries = fs.readdirSync(root).length; } catch { /* optional */ }
        return {
          ok: true,
          system: {
            platform: os.platform(),
            osRelease: os.release(),
            arch: os.arch(),
            hostname: os.hostname(),
            cpu: cpus[0]?.model?.trim() || "unknown",
            cpuCores: cpus.length,
            totalMemoryGB: gb(os.totalmem()),
            freeMemoryGB: gb(os.freemem()),
            usedMemoryPercent: os.totalmem()
              ? Math.round((1 - os.freemem() / os.totalmem()) * 100) : null,
            uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
            loadAverage: (os.loadavg() || []).map((n) => Math.round(n * 100) / 100),
            disk,
            homeFolder: root,
            homeEntries,
            scope,
            node: process.versions.node,
            electron: process.versions.electron || null,
          },
        };
      }
      case "list_files": {
        const pattern = globToRegExp(input.pattern || "**/*");
        const files = this.walk(root, { max: MAX_SEARCH_FILES })
          .filter((f) => !pattern || pattern.test(f.rel))
          .slice(0, Math.min(MAX_LIST_FILES, Math.max(1, Number(input.limit) || 500)));
        return { ok: true, files: files.map((f) => f.rel), count: files.length };
      }
      case "search_text": {
        const query = cleanText(input.query, 500);
        if (!query) return { ok: false, error: "Search text is required." };
        const pattern = globToRegExp(input.pattern || "");
        const needle = input.caseSensitive ? query : query.toLowerCase();
        const hits = [];
        for (const file of this.walk(root)) {
          if (pattern && !pattern.test(file.rel)) continue;
          let st;
          try { st = fs.statSync(file.full); } catch { continue; }
          if (!st.isFile() || st.size > 1_500_000) continue;
          let text;
          try { text = fs.readFileSync(file.full, "utf8"); } catch { continue; }
          if (text.includes("\0")) continue;
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const hay = input.caseSensitive ? lines[i] : lines[i].toLowerCase();
            if (hay.includes(needle)) hits.push({ path: file.rel, line: i + 1, text: scrubSecrets(lines[i].trim()).slice(0, 500) });
            if (hits.length >= 200) break;
          }
          if (hits.length >= 200) break;
        }
        return { ok: true, hits, count: hits.length };
      }
      case "read_file": {
        const { target, relative } = rp(input.path);
        const st = fs.statSync(target);
        if (!st.isFile()) return { ok: false, error: "That path is a folder, not a file." };
        if (st.size > 5_000_000) return { ok: false, error: "That file is too large to read safely." };
        const raw = fs.readFileSync(target);
        if (raw.includes(0)) return { ok: false, error: "That looks like a binary file." };
        const lines = raw.toString("utf8").split(/\r?\n/);
        const start = Math.max(1, Number(input.startLine) || 1);
        const end = Math.min(lines.length, Math.max(start, Number(input.endLine) || start + 399));
        let text = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`).join("\n");
        if (Buffer.byteLength(text) > MAX_READ_BYTES) text = text.slice(0, MAX_READ_BYTES) + "\n…trimmed…";
        return { ok: true, path: relative, startLine: start, endLine: end, totalLines: lines.length, text: scrubSecrets(text) };
      }
      case "write_file": {
        const content = String(input.content ?? "");
        if (Buffer.byteLength(content) > MAX_WRITE_BYTES) return { ok: false, error: "That file content is too large." };
        const { target, relative } = rp(input.path, { allowMissing: true });
        this.checkpoint(chatId, root, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, "utf8");
        return { ok: true, path: relative, bytes: Buffer.byteLength(content), changed: true };
      }
      case "edit_file": {
        const { target, relative } = rp(input.path);
        const oldText = String(input.oldText ?? "");
        const newText = String(input.newText ?? "");
        if (!oldText) return { ok: false, error: "edit_file needs the exact oldText." };
        const before = fs.readFileSync(target, "utf8");
        const first = before.indexOf(oldText);
        if (first < 0) return { ok: false, error: "The exact old text was not found. Read the file again and retry." };
        if (before.indexOf(oldText, first + oldText.length) >= 0 && !input.replaceAll) {
          return { ok: false, error: "That old text appears more than once. Add more context or use replaceAll." };
        }
        this.checkpoint(chatId, root, relative);
        const after = input.replaceAll ? before.split(oldText).join(newText) : before.slice(0, first) + newText + before.slice(first + oldText.length);
        fs.writeFileSync(target, after, "utf8");
        return { ok: true, path: relative, changed: true, replacements: input.replaceAll ? before.split(oldText).length - 1 : 1 };
      }
      case "apply_patch": {
        const operations = Array.isArray(input.operations) ? input.operations : [];
        if (!operations.length) return { ok: false, error: "apply_patch needs operations." };
        const changed = [];
        for (const op of operations.slice(0, 50)) {
          const kind = cleanText(op?.type, 30);
          if (kind === "create" || kind === "update") {
            const r = await this.execute(chatId, root, "write_file", { path: op.path, content: op.content });
            if (!r.ok) return { ...r, changed };
            changed.push(r.path);
          } else if (kind === "edit") {
            const r = await this.execute(chatId, root, "edit_file", op);
            if (!r.ok) return { ...r, changed };
            changed.push(r.path);
          } else if (kind === "delete") {
            const r = await this.execute(chatId, root, "delete_file", op);
            if (!r.ok) return { ...r, changed };
            changed.push(r.path);
          } else return { ok: false, error: `Unknown patch operation: ${kind}`, changed };
        }
        return { ok: true, changed, count: changed.length };
      }
      case "delete_file": {
        const { target, relative } = rp(input.path);
        if (!fs.statSync(target).isFile()) return { ok: false, error: "Only files can be deleted here." };
        this.checkpoint(chatId, root, relative);
        fs.unlinkSync(target);
        return { ok: true, path: relative, changed: true, deleted: true };
      }
      case "run_command": {
        const command = cleanText(input.command, 4000).trim();
        if (!command) return { ok: false, error: "A command is required." };
        const r = await this.exec(root, command, [], {
          timeoutMs: Math.max(1000, Math.min(Number(input.timeoutMs) || 180_000, 600_000)),
          chatId,
        });
        return { ...r, command, risk: commandRisk(command) };
      }
      case "git_status": {
        const [status, branch] = await Promise.all([
          this.git(root, ["status", "--short", "--branch"]),
          this.git(root, ["branch", "--show-current"]),
        ]);
        return { ok: status.ok, branch: branch.stdout.trim(), status: status.stdout, stderr: status.stderr };
      }
      case "git_diff": {
        const args = ["diff", "--stat"];
        if (input.path) {
          const { relative } = rp(input.path, { allowMissing: true });
          args.push("--", relative);
        }
        const stat = await this.git(root, args);
        const diffArgs = ["diff", "--no-ext-diff", "--unified=3"];
        if (input.path) diffArgs.push("--", rp(input.path, { allowMissing: true }).relative);
        const diff = await this.git(root, diffArgs, 60_000);
        return { ok: diff.ok, stat: stat.stdout, diff: scrubSecrets(diff.stdout).slice(0, 80_000), stderr: diff.stderr };
      }
      case "git_commit": {
        const message = cleanText(input.message, 500).trim();
        if (!message) return { ok: false, error: "A commit message is required." };
        const add = await this.git(root, ["add", "-A"], 60_000);
        if (!add.ok) return { ...add, error: add.stderr || "Git add failed." };
        const commit = await this.git(root, ["commit", "-m", message], 120_000);
        return { ...commit, committed: commit.ok };
      }
      case "git_push": {
        const branch = cleanText(input.branch, 200).trim();
        const args = branch ? ["push", "origin", branch] : ["push"];
        const r = await this.git(root, args, 180_000);
        return { ...r, pushed: r.ok };
      }
      case "git_worktree": {
        const rawName = cleanText(input.name, 80).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
        if (!rawName) return { ok: false, error: "A worktree name is required." };
        const rel = `.agenticvenus/worktrees/${rawName}`;
        const target = path.join(root, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const branch = `venus/${rawName}`;
        const r = await this.git(root, ["worktree", "add", "-b", branch, target], 120_000);
        if (!r.ok) return { ...r, error: r.stderr || "Could not create the worktree." };
        this.trust(target);
        this.setSession(chatId, target);
        return { ok: true, root: target, branch, switched: true, stdout: r.stdout };
      }
      case "memory_list": {
        const dir = path.join(root, ".agenticvenus", "memory");
        return { ok: true, files: listNames(dir).filter((x) => !x.directory).map((x) => x.name) };
      }
      case "memory_read": {
        const name = path.basename(cleanText(input.name, 200));
        const file = path.join(root, ".agenticvenus", "memory", name);
        const text = readSmall(file, 60_000);
        return text ? { ok: true, name, text: scrubSecrets(text) } : { ok: false, error: "Memory file not found." };
      }
      case "memory_write": {
        const name = path.basename(cleanText(input.name || "memory.md", 200));
        const rel = `.agenticvenus/memory/${name}`;
        return this.execute(chatId, root, "write_file", { path: rel, content: String(input.content ?? "").slice(0, 100_000) });
      }
      case "skill_list":
      case "agent_list": {
        const info = await this.info(chatId);
        return { ok: true, items: name === "skill_list" ? info.skills : info.agents };
      }
      case "skill_read":
      case "agent_read": {
        const info = await this.info(chatId);
        const items = name === "skill_read" ? info.skills : info.agents;
        const wanted = cleanText(input.name, 200).toLowerCase();
        const item = items.find((x) => x.name.toLowerCase() === wanted || x.path.toLowerCase() === wanted);
        if (!item) return { ok: false, error: "Not found in this project." };
        return this.execute(chatId, root, "read_file", { path: item.path, startLine: 1, endLine: 500 });
      }
      case "checkpoint_restore": {
        const session = this.sessions.get(chatId);
        const id = cleanText(input.checkpointId || session?.checkpointId, 120);
        if (!id) return { ok: false, error: "No checkpoint exists for this run yet." };
        const dir = path.join(root, ".agenticvenus", "checkpoints", id);
        const manifest = readJsonSafe(path.join(dir, "manifest.json"), null);
        if (!manifest?.files) return { ok: false, error: "Checkpoint not found." };
        const restored = [];
        for (const [relative, meta] of Object.entries(manifest.files)) {
          const { target } = meta.target && scope === "pc"
            ? rp(meta.target, { allowMissing: true })
            : rp(relative, { allowMissing: true });
          if (meta.existed) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(dir, meta.savedAs), target);
          } else if (fs.existsSync(target)) fs.unlinkSync(target);
          restored.push(relative);
        }
        return { ok: true, checkpointId: id, restored };
      }
      default:
        return { ok: false, error: `Unknown Venus Harness tool: ${name}` };
    }
  }
}

module.exports = {
  VenusHarness,
  READ_TOOLS,
  WRITE_TOOLS,
  COMMAND_TOOLS,
  commandRisk,
  isSecretPath,
  permissionDecision,
  scrubSecrets,
};
