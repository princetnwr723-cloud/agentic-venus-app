import type { ArtifactFile } from "./artifacts.ts";

export type CloudMode = "web" | "cli" | "video";

export function artifactRunPlan(files: ArtifactFile[]): { mode: CloudMode; command: string; port: number; label: string } {
  const paths = files.map((f) => f.path.replace(/^\.\//, ""));
  const pkg = files.find((f) => f.path.replace(/^\.\//, "") === "package.json");
  if (pkg) {
    let scripts: Record<string, string> = {};
    try { scripts = (JSON.parse(pkg.content) as { scripts?: Record<string, string> }).scripts ?? {}; } catch { /* plain node below */ }
    const script = scripts.dev ? "dev" : scripts.start ? "start" : "";
    if (script) return { mode: "web", port: 3000, label: `npm run ${script}`, command: `npm install --no-audit --no-fund && PORT=3000 HOST=0.0.0.0 npm run ${script} -- --port 3000 --host 0.0.0.0` };
  }
  if (paths.includes("index.html"))
    return { mode: "web", port: 3000, label: "Static site", command: "python3 -m http.server 3000 --bind 0.0.0.0" };
  const main = paths.find((p) => /^(main|index|app)\.(py|js|mjs)$/.test(p)) ?? paths.find((p) => /\.(py|js|mjs)$/.test(p));
  if (main?.endsWith(".py")) return { mode: "cli", port: 0, label: `python3 ${main}`, command: `python3 ${JSON.stringify(main)}` };
  if (main) return { mode: "cli", port: 0, label: `node ${main}`, command: `node ${JSON.stringify(main)}` };
  return { mode: "cli", port: 0, label: "Files saved", command: "ls -la" };
}

