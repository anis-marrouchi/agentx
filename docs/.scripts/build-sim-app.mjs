// Builds the AgentX window of the desktop simulator (#2639) into
// docs/public/try/app/: the real React Hub (src/hub, vite.hub.config.ts)
// plus the simulator's page (docs/.vitepress/theme/sim/app/sim.ts), which
// puts a fake backend under it. And the orb beside it (build-sim-orb.mjs). Run before the docs build (docs:dev,
// docs:build, docs:check). The output is not committed (.gitignore).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "vite"
import { buildSimOrb } from "./build-sim-orb.mjs"

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const out = join(repo, "docs", "public", "try", "app")
const base = "/try/app/"
const sim = join(repo, "docs", ".vitepress", "theme", "sim", "app", "sim.ts")

await build({
  configFile: join(repo, "vite.hub.config.ts"),
  base,
  logLevel: "warn",
  build: {
    outDir: out,
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { hub: join(repo, "src", "hub", "main.tsx"), sim } },
  },
})

const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))
const entryOf = (src) => Object.entries(manifest).find(([k, v]) => v.isEntry && (k === src || k.endsWith(src)))?.[1]
const hub = entryOf("main.tsx")
const page = entryOf("sim.ts")
if (!hub || !page) throw new Error("build-sim-app: the Hub or the simulator entry is missing from the manifest")

// Every CSS file the Hub's entry pulls in, as the daemon's /hub writes them (hub-react.ts).
const css = new Set()
const walk = (chunk, seen = new Set()) => {
  for (const c of chunk.css ?? []) css.add(c)
  for (const k of chunk.imports ?? []) if (!seen.has(k)) { seen.add(k); walk(manifest[k], seen) }
}
walk(hub)

for (const f of ["Geist-Variable.woff2", "GeistMono-Variable.woff2", "OFL-Geist.txt"]) {
  copyFileSync(join(repo, "src", "web", "public", "fonts", f), join(out, f))
}

mkdirSync(out, { recursive: true })
writeFileSync(join(out, "index.html"), `<!doctype html>
<html lang="en" data-theme="light" data-hub-entry="${base}${hub.file}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>AgentX</title>
${[...css].map((c) => `<link rel="stylesheet" href="${base}${c}">`).join("\n")}
<script type="module" src="${base}${page.file}"></script>
</head>
<body class="ax-wall is-hub"><div id="ax-hub-root"></div></body>
</html>
`)
console.log(`build-sim-app: wrote ${out}`)

buildSimOrb()
