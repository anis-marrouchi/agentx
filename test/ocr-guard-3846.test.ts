import { describe, expect, it } from "vitest"
import { guardedOcr, OcrLate, setOcrGate } from "../src/computer-use/ocr-guard"

describe("ocr guard (#3846)", () => {
  it("runs one OCR at a time", async () => {
    setOcrGate(async () => false)
    let active = 0, peak = 0
    const job = async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 10)); active--; return "ok" }
    const out = await Promise.all([guardedOcr(job), guardedOcr(job), guardedOcr(job)])
    expect(out).toEqual(["ok", "ok", "ok"])
    expect(peak).toBe(1)
  })
  it("does not run while the gate is closed", async () => {
    setOcrGate(async () => true)
    let ran = false
    expect(await guardedOcr(async () => { ran = true; return 1 })).toBeNull()
    expect(ran).toBe(false)
    setOcrGate(async () => false)
  })
  it("a failing job does not block the next one", async () => {
    setOcrGate(async () => false)
    await expect(guardedOcr(async () => { throw new Error("x") })).rejects.toThrow("x")
    expect(await guardedOcr(async () => 2)).toBe(2)
  })
  it("a stuck OCR keeps nobody past their wait, and is left to finish (#3880)", async () => {
    let finish!: (v: string) => void
    const stuck = guardedOcr(() => new Promise<string>((r) => { finish = r }), 30)
    await expect(stuck).rejects.toBeInstanceOf(OcrLate)
    // The OCR starts just after its caller's timer: let it be clearly older than the wait.
    await new Promise((r) => setTimeout(r, 10))
    let ran = false
    const t0 = Date.now()
    await expect(guardedOcr(async () => { ran = true }, 30)).rejects.toBeInstanceOf(OcrLate)
    expect(Date.now() - t0).toBeLessThan(25)
    finish("late")
    expect(await guardedOcr(async () => "next", 1000)).toBe("next")
    expect(ran).toBe(false)
  })
  it("one that gave up in the queue never runs (#3880)", async () => {
    let finish!: () => void
    let ran = false
    const first = guardedOcr(() => new Promise<void>((r) => { finish = r }))
    await expect(guardedOcr(async () => { ran = true }, 20)).rejects.toBeInstanceOf(OcrLate)
    finish()
    await first
    await guardedOcr(async () => 1)
    expect(ran).toBe(false)
  })
})
