// The app's log file (#2731): src/app-log.ts. Run with `npm test`.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, existsSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import appLog from "../dist/app-log.js"

const { fileLog, logLine, logPath, LOG_FILE, LOG_MAX_BYTES } = appLog

test("the log is desktop.log in the app's log folder", () => {
  assert.equal(LOG_FILE, "desktop.log")
  assert.equal(logPath(join("/Users", "someone", "Library", "Logs", "AgentX")), join("/Users", "someone", "Library", "Logs", "AgentX", "desktop.log"))
  assert.equal(LOG_MAX_BYTES, 1024 * 1024)
})

test("a line has the time, the message and the error with its code", () => {
  const at = new Date("2026-01-02T03:04:05.000Z")
  assert.equal(logLine("orb: POST /api/assistant sent", undefined, at), "2026-01-02T03:04:05.000Z orb: POST /api/assistant sent\n")
  const err = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })
  assert.equal(logLine("orb: failed", err, at), "2026-01-02T03:04:05.000Z orb: failed: fetch failed (ECONNREFUSED)\n")
  assert.equal(logLine("x", "plain", at), "2026-01-02T03:04:05.000Z x: plain\n")
})

test("lines are appended, the folder is made, and past the cap one older copy is kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentx-desktop-log-"))
  try {
    const file = logPath(join(dir, "Logs", "AgentX"))
    const write = fileLog(file, 100)
    write("a".repeat(59) + "\n")
    write("b".repeat(29) + "\n")
    assert.equal(readFileSync(file, "utf8"), "a".repeat(59) + "\n" + "b".repeat(29) + "\n")
    write("c".repeat(29) + "\n") // 90 + 30 > 100: the file moves to .1
    assert.equal(readFileSync(`${file}.1`, "utf8").length, 90)
    assert.equal(readFileSync(file, "utf8"), "c".repeat(29) + "\n")
    write("d".repeat(79) + "\n")
    write("e".repeat(9) + "\n") // .1 is replaced, never a .2
    assert.ok(!existsSync(`${file}.2`))
    assert.ok(statSync(file).size <= 100)
    // A new writer (the app started again) goes on from the file's size.
    const again = fileLog(file, 100)
    again("f".repeat(99) + "\n")
    assert.equal(readFileSync(file, "utf8"), "f".repeat(99) + "\n")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a log that cannot be written never throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentx-desktop-log-"))
  try {
    // A file where the folder should be: every write fails, quietly.
    writeFileSync(join(dir, "nope.txt"), "")
    const write = fileLog(join(dir, "nope.txt", "desktop.log"))
    write("x\n")
    assert.ok(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
