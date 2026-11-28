#!/usr/bin/env node
// Hub screen gate (#2616): fails a PR that changes a frozen old Hub file
// (docs/design/screens.md, read from the base branch so a PR cannot unfreeze
// a file by editing the register) unless its body has a line
// `Old page change: <reason, with the issue number>`.
//
//   node scripts/hub-screen-gate.mjs --base <ref> --head <ref>
// Reads PR_BODY from the env. Exit 1 on a failed gate.
import { execFileSync } from "node:child_process"
import { screenGate } from "./hub-screen-gate-lib.mjs"

const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const base = opt("base")
const head = opt("head") ?? "HEAD"
if (!base) { console.error("usage: hub-screen-gate.mjs --base <ref> [--head <ref>]"); process.exit(2) }

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
const REGISTER = "docs/design/screens.md"
let register = ""
try { register = git("show", `${base}:${REGISTER}`) } catch { console.log(`No ${REGISTER} on the base branch: nothing is frozen yet.`); process.exit(0) }
const files = git("diff", "--name-only", "--no-renames", `${base}...${head}`).split("\n").filter(Boolean)

const r = screenGate({ register, files, body: process.env.PR_BODY ?? "" })
const inActions = process.env.GITHUB_ACTIONS === "true"
if (r.ok && !r.touched.length) { console.log("No frozen old Hub file changed."); process.exit(0) }
if (r.ok) { console.log(`Frozen old Hub files changed, with a reason (${r.reason}):\n  ${r.touched.join("\n  ")}`); process.exit(0) }
for (const f of r.touched) {
  const msg = `${f} is a frozen old Hub page (docs/design/screens.md): its screen is built in React now. Change the React screen instead, or add a line "Old page change: <reason, with the issue number>" to the PR body.`
  console.log(inActions ? `::error file=${f}::${msg}` : `error: ${msg}`)
}
process.exit(1)
