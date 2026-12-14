// The silent looping demo at the top of the README: converted from the
// rendered Mirage "AgentX on Mirage" scene (hero-video.json, fictional task)
// into a self-contained pure-CSS + inline WebP delta-patch SVG so GitHub's
// <img> tag plays it without JavaScript or external requests.
//
// Checked in directly at docs/public/diagrams/readme-demo.svg so CI does not
// need ffmpeg or the Mirage video repo to run `pnpm docs:diagrams --check`.
import { readFileSync } from "node:fs"

const svg = readFileSync(new URL("../../public/diagrams/readme-demo.svg", import.meta.url), "utf8")

if (!svg.startsWith("<svg")) {
  throw new Error("docs/public/diagrams/readme-demo.svg must start with <svg")
}
if (!/prefers-reduced-motion:\s*reduce/.test(svg)) {
  throw new Error("docs/public/diagrams/readme-demo.svg must include a prefers-reduced-motion rule")
}

export default svg
