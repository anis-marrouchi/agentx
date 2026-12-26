import { describe, expect, it } from "vitest"
import { ProgramWatch, findingsText, programOf, type ProgramProc } from "../src/incidents/program-memory"

const p = (mb: number, program: ProgramProc["program"] = "board", pid = 10): ProgramProc => ({ pid, program, mb, name: "x" })

describe("programOf", () => {
  it("names the AgentX programs", () => {
    expect(programOf("node dist/cli.js daemon", 5, 5)).toBe("daemon")
    expect(programOf("node dist/cli.js board serve --port 1", 6, 5)).toBe("board")
    expect(programOf("/x/whisper-server -m m.bin", 7, 5)).toBe("speech")
    expect(programOf("/Users/x/.local/bin/claude -p", 8, 5)).toBe("agent session")
    expect(programOf("/usr/bin/vim", 9, 5)).toBeNull()
  })
})

describe("ProgramWatch", () => {
  it("needs 3 readings over the limit in a row", () => {
    const w = new ProgramWatch()
    expect(w.observe([p(900)])).toEqual([])
    expect(w.observe([p(900)])).toEqual([])
    expect(w.observe([p(900)])).toHaveLength(1)
  })
  it("a dip below the limit resets the hold", () => {
    const w = new ProgramWatch()
    w.observe([p(900)]); w.observe([p(900)]); w.observe([p(100)])
    expect(w.observe([p(900)])).toEqual([])
  })
  it("catches steady growth under the limit", () => {
    const w = new ProgramWatch()
    let out: ReturnType<ProgramWatch["observe"]> = []
    for (const mb of [100, 200, 300, 400, 500, 600]) out = w.observe([p(mb)])
    expect(out[0]?.why).toBe("growing")
  })
  it("honours a setting and ignores a limit of 0", () => {
    const w = new ProgramWatch()
    for (let i = 0; i < 3; i++) w.observe([p(900)], { board: 0 })
    expect(w.observe([p(900)], { board: 0 })).toEqual([])
    const v = new ProgramWatch()
    for (let i = 0; i < 2; i++) v.observe([p(300)], { board: 200 })
    expect(v.observe([p(300)], { board: 200 })).toHaveLength(1)
  })
  it("forgets a process that ended", () => {
    const w = new ProgramWatch()
    w.observe([p(900)]); w.observe([p(900)]); w.observe([])
    expect(w.observe([p(900)])).toEqual([])
  })
  it("words the finding", () => {
    const w = new ProgramWatch()
    w.observe([p(900)]); w.observe([p(900)])
    expect(findingsText(w.observe([p(900)]))).toContain("900")
  })
})
