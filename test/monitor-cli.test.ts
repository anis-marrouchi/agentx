import { describe, expect, it } from "vitest"
import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { monitor, errorText, readTranscript } from "../src/commands/monitor"
import { registrationSchema, stopSchema } from "../src/daemon/session-monitor"

describe("agentx monitor help (#2763)", () => {
  it("describes every subcommand, and the group starts lowercase", () => {
    expect(monitor.commands.map((c) => c.name()).sort()).toEqual(["ended", "register"])
    for (const c of monitor.commands) expect(c.description().trim()).not.toBe("")
    expect(monitor.description()).toMatch(/^[a-z]/)
  })
})

describe("agentx monitor errors (#2764)", () => {
  const dir = mkdtempSync(join(tmpdir(), "monitor-cli-"))

  it("names a missing transcript file in one sentence", async () => {
    const path = join(dir, "missing.txt")
    await expect(readTranscript(path)).rejects.toThrow(`Transcript file not found: ${path}`)
  })

  it("names an empty transcript file in one sentence", async () => {
    const path = join(dir, "empty.txt")
    writeFileSync(path, "")
    await expect(readTranscript(path)).rejects.toThrow(`Transcript file is empty: ${path}`)
  })

  it("reads a transcript that has text", async () => {
    const path = join(dir, "run.txt")
    writeFileSync(path, "hello")
    expect(await readTranscript(path)).toBe("hello")
  })

  it("prints one short line per schema issue, not zod JSON", () => {
    const stop = stopSchema.safeParse({ sessionId: "s", runId: "r", transcript: "" })
    expect(stop.success).toBe(false)
    if (!stop.success) expect(errorText(stop.error)).toBe("transcript: must not be empty")
    const reg = registrationSchema.safeParse({ id: "s", runtime: "claude", label: "" })
    if (!reg.success) expect(errorText(reg.error)).toBe("label: must not be empty")
    expect(errorText(new Error("plain"))).toBe("plain")
  })
})
