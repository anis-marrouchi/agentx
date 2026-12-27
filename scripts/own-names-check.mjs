#!/usr/bin/env node
// The own-names check (#3882): AgentX core holds nothing specific to one
// team, so no person, agent, company or private project name enters src/.
// Runs in CI (ci.yml). The words are a setting, never kept in this repo:
//
//   OWN_NAMES_FORBIDDEN='[{"pattern":"\\bAcme\\b","why":"a company name"}]' \
//     node scripts/own-names-check.mjs
//
// Unset (locally, or on a pull request from a fork): nothing to look for, it
// passes and says so. Exit 1 lists every line found.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { findNames, readNames, repoSlug } from "./own-names-check-lib.mjs"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")

let names
try {
  names = readNames(process.env.OWN_NAMES_FORBIDDEN)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
if (!names.length) {
  console.log("OWN_NAMES_FORBIDDEN is not set: no names to look for.")
  process.exit(0)
}

const slug = repoSlug(JSON.parse(readFileSync(resolve(repo, "package.json"), "utf8")))
const files = execFileSync("git", ["ls-files", "--", "src"], { cwd: repo, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(?:[cm]?[jt]sx?|css|html|json|ya?ml|md)$/.test(f))
let found = 0
for (const file of files) {
  for (const hit of findNames(readFileSync(resolve(repo, file), "utf8"), names, slug ? [slug] : [])) {
    found++
    console.log(`${file}:${hit.line}: ${hit.why}: ${hit.text}`)
  }
}
console.log(`Checked ${files.length} file(s) in src for a team's own names: ${found} found.`)
if (found) {
  console.log("Read the name from agentx.json (people, agents, business.name), or use a neutral example.")
  process.exit(1)
}
