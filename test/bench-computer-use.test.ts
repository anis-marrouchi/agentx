import { describe, expect, it } from "vitest"
import { APPS, COMMANDS, type Command } from "../bench/computer-use/commands"
import { judge, median, p90, report, split, type Result } from "../bench/computer-use/score"
import { riskyClick } from "../src/voice/safety"

const cmd = (expect: Command["expect"]): Command => ({ id: "x", app: "chrome", kind: "named", target: "Save", start: "page", expect })

describe("the computer-use accuracy test (#3805)", () => {
  it("covers every app, and each kind of target, with a missing one per app", () => {
    for (const app of APPS) {
      const kinds = new Set(COMMANDS.filter((c) => c.app === app).map((c) => c.kind))
      expect([...kinds].sort(), app).toEqual(["icon", "missing", "named", "repeated", "small"])
    }
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length)
    expect(COMMANDS.filter((c) => c.kind === "missing").every((c) => c.expect === null)).toBe(true)
  })

  it("asks for nothing that sends, buys or deletes", () => {
    expect(COMMANDS.filter((c) => riskyClick(c.target, "AXButton")).map((c) => c.id)).toEqual([])
  })

  it("judges by the app's state, not by what the tool says", () => {
    const save = cmd({ pressed: "save" }), at = { pressed: "" }
    expect(judge(save, at, { pressed: "save" }, { ok: true })).toBe("right")
    // The tool saw no change, but the app has the press.
    expect(judge(save, at, { pressed: "save" }, { ok: false, effect: "no change" })).toBe("right")
    expect(judge(save, at, { pressed: "export" }, { ok: true })).toBe("wrong")
    // It says it clicked; the app got nothing.
    expect(judge(save, at, at, { ok: true, effect: "changed" })).toBe("wrong")
    expect(judge(save, at, at, { ok: false, error: "Nothing reads" })).toBe("not found")
    // The right thing and something else too is not right.
    expect(judge(save, { ...at, menu: "" }, { pressed: "save", menu: "open" }, { ok: true })).toBe("wrong")
  })

  it("wants nothing pressed when the target is missing", () => {
    const none = cmd(null), at = { pressed: "" }
    expect(judge(none, at, at, { ok: false, error: "Nothing reads" })).toBe("right")
    expect(judge(none, at, at, { ok: true })).toBe("wrong")
    expect(judge(none, at, { pressed: "edit" }, { ok: true })).toBe("wrong")
  })

  it("splits a command into its four parts, which add up", () => {
    const s = split({ start: 100, read: 300, press: 450, appGotIt: 500, end: 620 })
    expect(s).toEqual({ parts: { reading: 200, finding: 150, acting: 50, checking: 120 }, joined: false })
    expect(split({ start: 0, read: 200, press: 300, appGotIt: null, end: 500 }))
      .toEqual({ parts: { reading: 200, finding: 100, acting: 200, checking: null }, joined: true })
    expect(split({ start: 0, read: 200, press: null, appGotIt: null, end: 500 }).parts)
      .toEqual({ reading: 200, finding: 300, acting: null, checking: null })
  })

  it("reports per app and in total, with the misses and what was not run", () => {
    expect([median([3, 1, 2]), median([4, 1, 3, 2]), p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]).toEqual([2, 2.5, 9])
    const r = (id: string, outcome: Result["outcome"], totalMs: number): Result => ({
      id, app: "chrome", kind: "named", target: "Save", outcome, source: outcome === "not found" ? null : "tree", totalMs,
      parts: { reading: 100, finding: 20, acting: 300, checking: 80 }, joined: false, after: { pressed: "" }, said: "Nothing | reads",
    })
    const out = report([r("a", "right", 500), r("b", "not found", 1500)], { version: 1, commit: "abc", at: "now", rounds: 1, mac: "M2", skipped: { finder: "Not started: busy" } })
    expect(out).toContain("| Chrome | 1 of 2 | 0 | 1 | 1.00 s | 1.50 s | 1 | 0 | 0 |")
    expect(out).toContain("| Chrome | 0.10 s | 0.02 s | 0.30 s | 0.08 s | acting |")
    expect(out).toContain("| Click | 1.50 s | 1.00 s, not a pass |")
    expect(out).toContain("Not run: Finder. Not started: busy")
    expect(out).toContain("Nothing / reads")
  })
})
