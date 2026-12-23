import { describe, it, expect, afterEach } from "vitest"
import Database from "better-sqlite3"
import { ClaudeCodeProvider } from "../src/agent/providers/claude-code"
import { SideCallLog, setSideCallSink, sideCall, usageFrom, type SideCallRecord } from "../src/usage/side-calls"

afterEach(() => setSideCallSink(null))

describe("usageFrom (#3139)", () => {
  it("keeps the cache split and the CLI's price", () => {
    expect(usageFrom({ input_tokens: 12, output_tokens: 30, cache_read_input_tokens: 4000, cache_creation_input_tokens: 200 }, 0.0042))
      .toEqual({ input: 12, output: 30, cacheRead: 4000, cacheCreate: 200, usd: 0.0042 })
  })
  it("reads a missing block as no usage and a missing price as null", () => {
    expect(usageFrom(undefined)).toBeUndefined()
    expect(usageFrom({ input_tokens: 5, output_tokens: 1 })?.usd).toBeNull()
  })
})

describe("claude CLI output carries usage", () => {
  it("parseCliOutput fills usage from the JSON envelope", () => {
    const p = Object.create(ClaudeCodeProvider.prototype)
    const res = p.parseCliOutput.call(p, JSON.stringify({
      result: "{\"ok\":true}", total_cost_usd: 0.01,
      usage: { input_tokens: 9, output_tokens: 7, cache_read_input_tokens: 15000, cache_creation_input_tokens: 0 },
    }))
    expect(res.tokensUsed).toBe(16)
    expect(res.usage).toEqual({ input: 9, output: 7, cacheRead: 15000, cacheCreate: 0, usd: 0.01 })
  })
})

describe("sideCall", () => {
  it("records a good call with its usage and a failed one with ok=false", async () => {
    const seen: SideCallRecord[] = []
    setSideCallSink((r) => seen.push(r))
    const usage = { input: 1, output: 2, cacheRead: 3, cacheCreate: 0, usd: null }
    await sideCall("headline", "haiku", async () => ({ content: "x", usage }))
    await expect(sideCall("classifier", "haiku", async () => { throw new Error("aborted") })).rejects.toThrow("aborted")
    expect(seen.map((r) => [r.site, r.ok, r.usage])).toEqual([["headline", true, usage], ["classifier", false, undefined]])
  })
  it("never fails the call when the sink throws", async () => {
    setSideCallSink(() => { throw new Error("db locked") })
    await expect(sideCall("headline", "haiku", async () => ({ content: "x" }))).resolves.toEqual({ content: "x" })
  })
})

describe("SideCallLog", () => {
  it("sums per day and site, and prunes rows past 30 days", () => {
    const db = new Database(":memory:")
    const log = new SideCallLog(db)
    const now = Date.UTC(2026, 11, 9, 12)
    const u = (input: number) => ({ input, output: 10, cacheRead: 100, cacheCreate: 0, usd: 0.5 })
    log.add({ site: "classifier", model: "m", ms: 100, ok: true, usage: u(20) }, now)
    log.add({ site: "classifier", model: "m", ms: 300, ok: true, usage: u(40) }, now)
    log.add({ site: "classifier", model: "m", ms: 30000, ok: false }, now)
    log.add({ site: "headline", model: "m", ms: 50, ok: true, usage: u(5) }, now)
    log.add({ site: "headline", model: "m", ms: 50, ok: true, usage: u(5) }, now - 40 * 86_400_000)
    expect(log.summary(1, now)).toEqual([
      { day: "2026-12-09", site: "classifier", calls: 3, failed: 1, avgMs: 10133, input: 60, output: 20, cacheRead: 200, cacheCreate: 0, usd: 1 },
      { day: "2026-12-09", site: "headline", calls: 1, failed: 0, avgMs: 50, input: 5, output: 10, cacheRead: 100, cacheCreate: 0, usd: 0.5 },
    ])
    log.prune(now)
    expect((db.prepare("SELECT COUNT(*) AS n FROM side_call_usage").get() as { n: number }).n).toBe(4)
  })
})
