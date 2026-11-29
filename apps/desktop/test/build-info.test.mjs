// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import info from "../dist/build-info.js"

const { readBuildInfo, buildLine } = info

test("the menu names the app's build, so a stale app shows (#2605 follow-up)", () => {
  const dir = mkdtempSync(join(tmpdir(), "build-info-"))
  assert.equal(readBuildInfo(dir), null)
  assert.equal(buildLine(null), "AgentX: build not stamped")
  writeFileSync(join(dir, "build-info.json"), JSON.stringify({ version: "0.322.0", commit: "1a2b3c4d5e6f", builtAt: "2026-11-29T00:10:42.000Z", sourceHash: "h" }))
  const read = readBuildInfo(dir)
  assert.deepEqual(read, { version: "0.322.0", commit: "1a2b3c4d5e6f", builtAt: "2026-11-29T00:10:42.000Z" })
  assert.equal(buildLine(read), "AgentX 0.322.0 · 1a2b3c4d · built 2026-11-29 00:10Z")
  assert.equal(buildLine({ version: "0.322.0", commit: "", builtAt: "" }), "AgentX 0.322.0")
  writeFileSync(join(dir, "build-info.json"), "not json")
  assert.equal(readBuildInfo(dir), null)
})
