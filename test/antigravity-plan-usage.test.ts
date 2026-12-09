import { afterEach, describe, expect, it } from "vitest"
import { agyGroupOf, agyUsageFromOutput, askAgyPlanUsage, clearAgyPlanUsageCache, readAgyPlanUsageCached, AGY_ASK_CACHE_MS } from "../src/agents/antigravity-plan-usage"

// The first stream-json line of `agy -p /usage --output-format stream-json`,
// agy 1.5.25 on this Mac, 2026-12-05 (descriptions shortened).
const LINE = JSON.stringify({
  event: "command_result",
  command: { name: "usage", data: { description: "…", groups: [
    { name: "Gemini Models", description: "…", buckets: [
      { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.24811463057994843, reset_time: "2026-12-08T12:45:36Z" },
      { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-12-05T12:06:55Z" },
    ] },
    { name: "Claude and GPT models", description: "…", buckets: [
      { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-05T18:56:27Z" },
      { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", disabled: true, remaining_fraction: 1 },
    ] },
  ] } },
})
const OUT = `${LINE}\n{"event":"result","result":{"status":"SUCCESS"}}\n`

afterEach(() => clearAgyPlanUsageCache())

describe("agyUsageFromOutput", () => {
  it("reads both groups' windows as used fractions with reset times, leaving disabled ones out", () => {
    expect(agyUsageFromOutput(OUT, 7)).toEqual({
      readAt: 7, source: "asked",
      windows: [
        { window: "gemini_seven_day", utilization: 1 - 0.24811463057994843, resetsAt: Date.parse("2026-12-08T12:45:36Z") },
        { window: "gemini_five_hour", utilization: 0, resetsAt: Date.parse("2026-12-05T12:06:55Z") },
        { window: "other_seven_day", utilization: 1, resetsAt: Date.parse("2026-12-05T18:56:27Z") },
      ],
    })
  })

  it("is null for output with no usage result", () => {
    expect(agyUsageFromOutput('{"event":"result","result":{"status":"ERROR"}}\nnot json', 1)).toBeNull()
  })
})

describe("agyGroupOf", () => {
  it("puts gemini-* in the Gemini group and anything else in the other", () => {
    expect(agyGroupOf("gemini-4-neon-high")).toBe("gemini")
    expect(agyGroupOf("claude-opus-5-5-high")).toBe("other")
    expect(agyGroupOf(undefined)).toBe("other")
  })
})

describe("askAgyPlanUsage", () => {
  it("runs agy -p /usage with the account folder as HOME", async () => {
    let seen: { args: string[]; home?: string } | undefined
    const r = await askAgyPlanUsage("/tmp/agy-2", { bin: () => "/bin/agy", run: async (_b, args, env) => { seen = { args, home: env.HOME }; return OUT }, now: () => 3 })
    expect(seen).toEqual({ args: ["-p", "/usage", "--output-format", "stream-json"], home: "/tmp/agy-2" })
    expect(r?.windows).toHaveLength(3)
  })

  it("is null when agy is not installed", async () => {
    expect(await askAgyPlanUsage("/tmp/x", { bin: () => null })).toBeNull()
  })
})

describe("readAgyPlanUsageCached", () => {
  it("asks once per AGY_ASK_CACHE_MS and keeps the last good reading on a failed ask", async () => {
    let n = 0
    const ask = async () => (++n === 2 ? null : agyUsageFromOutput(OUT, n))
    expect((await readAgyPlanUsageCached("/h", 0, ask))?.readAt).toBe(1)
    expect((await readAgyPlanUsageCached("/h", AGY_ASK_CACHE_MS - 1, ask))?.readAt).toBe(1)
    expect(n).toBe(1)
    expect((await readAgyPlanUsageCached("/h", AGY_ASK_CACHE_MS, ask))?.readAt).toBe(1)
    expect((await readAgyPlanUsageCached("/h", 2 * AGY_ASK_CACHE_MS, ask))?.readAt).toBe(3)
  })
})
