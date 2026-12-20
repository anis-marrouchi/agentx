import { describe, expect, it } from "vitest"
import { CHECKLIST, timeCommand, verdict, type GateResult } from "../bench/voice-speed-gate"
import { instantCommand } from "../src/voice/instant"

// #3597: the spoken speed gate's checklist. Every command takes the short
// path with the kind the gate times; the full timed run is `pnpm voice:gate`,
// a release step.
describe("spoken speed gate (#3597)", () => {
  it.each(CHECKLIST.map((c) => [c.say, c.kind] as const))("%s is a %s on the short path", (say, kind) => {
    expect(instantCommand(say)?.kind).toBe(kind)
  })

  it("a command passes on 2 of 3 runs within target", () => {
    const r = (ok: boolean, ms: number): GateResult => ({ say: "x", kind: "key", targetMs: 1_200, ms, path: "short", ok, gap: false })
    expect(verdict([r(true, 900), r(false, 1_500), r(true, 950)])).toEqual({ ok: true, medianMs: 950 })
    expect(verdict([r(true, 900), r(false, 1_500), r(false, 1_600)]).ok).toBe(false)
  })

  it("times one spoken key from the end of speech, on the short path", async () => {
    const r = await timeCommand({ say: "Copy.", kind: "key", targetMs: 1_200 }, 0)
    expect(r.path).toBe("short")
    // The short-speech pause (400 ms, #3597) comes before any action.
    expect(r.ms).toBeGreaterThanOrEqual(400)
    expect(r.ms).toBeLessThan(1_200)
  }, 10_000)

  it("a known gap does not block until its date", async () => {
    const c = { say: "Minimize the window.", kind: "window" as const, targetMs: 100, gapUntil: "2026-12-23" }
    expect((await timeCommand(c, 0, "2026-12-22")).gap).toBe(true)
    expect((await timeCommand(c, 0, "2026-12-24")).gap).toBe(false)
  }, 20_000)
})
