// The orb on /try (#2664) is the desktop app's own: this copies its page,
// styles and scripts (apps/desktop/resources/orb) into docs/public/try/orb/, so
// the two cannot drift apart. Two lines of the page change: our bridge runs
// before its scripts, and its drawing may come from this site instead of the
// AgentX node on the Mac. Called by build-sim-app.mjs; not committed (.gitignore).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { pictures } from "../.vitepress/theme/sim/orb-pictures.ts"

const repo = fileURLToPath(new URL("../..", import.meta.url))
const from = join(repo, "apps", "desktop", "resources", "orb")
const sim = join(repo, "docs", ".vitepress", "theme", "sim", "orb")

/** One change in the page; the build stops when the app's page no longer has the line. */
function change(html, was, now) {
  if (html.split(was).length !== 2) throw new Error(`build-sim-orb: orb.html should have this exactly once: ${was}`)
  return html.replace(was, now)
}

const picturePage = (svg) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>Lumen (simulated)</title>
<link rel="stylesheet" href="picture.css">
</head>
<body>
<main>${svg}</main>
<p id="words"></p>
<script src="picture.js"></script>
</body>
</html>
`

export function buildSimOrb(out = join(repo, "docs", "public", "try", "orb")) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  cpSync(from, out, { recursive: true })
  for (const f of ["sim-bridge.js", "picture.js", "picture.css"]) cpSync(join(sim, f), join(out, f))
  let html = readFileSync(join(from, "orb.html"), "utf8")
  html = change(html, "frame-src http://127.0.0.1:*", "frame-src 'self'")
  html = change(html, '<script src="orb-cues.js"></script>', '<script src="sim-bridge.js"></script>\n<script src="orb-cues.js"></script>')
  writeFileSync(join(out, "orb.html"), html)
  for (const [name, svg] of Object.entries(pictures)) writeFileSync(join(out, `picture-${name}.html`), picturePage(svg))
  return out
}
