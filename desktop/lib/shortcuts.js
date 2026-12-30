"use strict";
// Shortcut pakka (Prince, 30 Dec): install ke baad app band karke
// dobara kholna ho to desktop / Start menu par AgenticVenus milna hi
// chaahie — exe dobara install kabhi nahi. NSIS config me shortcut
// explicit hai, aur ye self-heal har packaged Windows launch par
// missing shortcut dobara bana deta hai, chahe installer se chhoot
// gaya ho ya galti se delete ho gaya ho.
const path = require("path");
const fs = require("fs");

function shortcutTargets(app) {
  const targets = [];
  try {
    targets.push(path.join(app.getPath("desktop"), "AgenticVenus.lnk"));
  } catch {}
  try {
    targets.push(
      path.join(
        app.getPath("appData"),
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "AgenticVenus.lnk"
      )
    );
  } catch {}
  return targets;
}

function ensureWindowsShortcuts(app, shell, log, deps = {}) {
  const platform = deps.platform || process.platform;
  const execPath = deps.execPath || process.execPath;
  const exists = deps.existsSync || fs.existsSync;
  const mkdir = deps.mkdirSync || fs.mkdirSync;
  if (platform !== "win32" || !app || !app.isPackaged) return [];
  const made = [];
  for (const linkPath of shortcutTargets(app)) {
    try {
      if (exists(linkPath)) continue;
      mkdir(path.dirname(linkPath), { recursive: true });
      const ok = shell.writeShortcutLink(linkPath, "create", {
        target: execPath,
        cwd: path.dirname(execPath),
        description: "AgenticVenus",
        icon: execPath,
        iconIndex: 0,
        appUserModelId: "app.agenticvenus.desktop",
      });
      if (ok) {
        made.push(linkPath);
        log("shortcut banaya: " + linkPath);
      } else {
        log("shortcut nahi bana: " + linkPath);
      }
    } catch (e) {
      log("shortcut error: " + (e && e.message));
    }
  }
  return made;
}

module.exports = { ensureWindowsShortcuts, shortcutTargets };
