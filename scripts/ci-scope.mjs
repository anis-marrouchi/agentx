// What CI runs on a pull request (#2227): everything, or only the tests that
// read the changed kind of file. ci.yml's `scope` job runs it on GitHub's
// merge commit, whose first parent is the base branch, so the diff is exactly
// what the PR changes.
//
//   node scripts/ci-scope.mjs           prints full=true or full=false
//   node scripts/ci-scope.mjs --tests   prints the test files a light PR runs
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

/** Files the package build and most tests never read: pages and pictures, and
 *  the apps, which have their own workflows or are built on the Mac. Anything
 *  not listed here runs everything. A release PR changes package.json, so it
 *  always does, and release.yml counts on that to skip its own test run. */
const LIGHT = [/^docs\/.+\.(md|png|jpe?g|gif|webp|svg|mp4)$/, /^notes\/.+\.md$/, /^[^/]+\.md$/, /^apps\//]

/** True when the PR needs the whole suite and the build. A deleted file does
 *  too: the package check lists files that must be there. */
export function needsFullRun(changes) {
  return !changes.length || changes.some(({ status, path }) => status === "D" || !LIGHT.some((re) => re.test(path)))
}

/** `git diff --name-status -z --no-renames`: status, path, status, path, ... */
export function parseChanges(out) {
  const parts = out.split("\0").filter(Boolean)
  return Array.from({ length: parts.length / 2 }, (_, i) => ({ status: parts[2 * i], path: parts[2 * i + 1] }))
}

/** A test that names a page, an app, a Swift file or a script may read a light
 *  file. Broad on purpose: one test too many costs a second. */
export function readsLightFiles(source) {
  return /docs\/|apps\/|notes\/|scripts\/|["'](docs|apps|notes)["']|[A-Z][A-Z_]+\.md|\.swift/.test(source)
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--tests")) {
    const tests = git("ls-files", "-z", "--", "test", "src").split("\0").filter((f) => /\.test\.tsx?$/.test(f))
    console.log(tests.filter((f) => readsLightFiles(readFileSync(f, "utf8"))).join("\n"))
  } else {
    console.log(`full=${needsFullRun(parseChanges(git("diff", "--name-status", "-z", "--no-renames", "HEAD^1", "HEAD")))}`)
  }
}
