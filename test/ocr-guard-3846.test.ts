import { describe, expect, it } from "vitest"
import { guardedOcr, setOcrGate } from "../src/computer-use/ocr-guard"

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
})
