// Data views (#2755, orca-design advanced-components.md): the adapters turn
// daemon records into the views' input, and each view says its answer in its
// summary line and gives a table. Invented data.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  DailyTokens, MIN_BLOCK, RequestLanes, laneBlocks, RunWaterfall, TooltipProvider, UsageMeter, dayParts, lanesSummary, laneParts, runStepState,
  span, tokens, usageForecast, usageParts, waterfallParts, waterfallSummary,
} from "../src/hub/ui"

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(TooltipProvider, null, el))
const H = 3600_000
const D = 24 * H

describe("adapters", () => {
  it("places plan steps in their owner's lane; only finished steps end", () => {
    const parts = laneParts([
      { idx: 1, name: "Build", agentId: "dev", state: "done", dispatchedAt: 1000, updatedAt: 5000 },
      { idx: 2, name: "Review", agentId: "pm", state: "active", dispatchedAt: 6000, updatedAt: 7000 },
      { idx: 3, name: "Ship", agentId: "", state: "pending", dispatchedAt: null, updatedAt: 0 },
    ], (id) => id.toUpperCase())
    expect(parts.map((p) => [p.owner, p.state, p.startAt, p.endAt])).toEqual([
      ["DEV", "done", 1000, 5000], ["PM", "running", 6000, null], ["Unassigned", "pending", null, null],
    ])
  })

  it("maps run statuses to the one state set", () => {
    expect(["ok", "failed", "timeout", "running", "paused", "skipped", "canceled", "odd"].map(runStepState))
      .toEqual(["done", "failed", "failed", "running", "waiting", "skipped", "cancelled", "pending"])
  })

  it("turns a pause and its resume into one wait row, and an open pause into a running wait", () => {
    const parts = waterfallParts([
      { nodeId: "read", status: "ok", startedAt: "2026-01-01T00:00:00.000Z", at: "2026-01-01T00:00:01.000Z", durationMs: 1000 },
      { nodeId: "check", status: "paused", startedAt: "2026-01-01T00:00:01.000Z", at: "2026-01-01T00:00:01.001Z" },
      { nodeId: "check", status: "resumed", at: "2026-01-01T00:00:21.000Z" },
      { nodeId: "send", status: "failed", startedAt: "2026-01-01T00:00:21.000Z", at: "2026-01-01T00:00:22.000Z", note: "403 from the mail server" },
      { nodeId: "ask", status: "paused", startedAt: "2026-01-01T00:00:22.000Z", at: "2026-01-01T00:00:22.001Z" },
    ], (id) => "the " + id)
    expect(parts.map((p) => [p.title, p.state, p.durationMs, !!p.wait])).toEqual([
      ["the read", "done", 1000, false],
      ["Wait: the check", "done", 20000, true],
      ["the send", "failed", 1000, false],
      ["Wait: the ask", "waiting", 1, true],
    ])
    expect(waterfallSummary(parts)).toEqual({ text: "Failed at the send: 403 from the mail server", tone: "err" })
  })

  it("reads usage windows it can place in time, and keeps a signed-out account", () => {
    const parts = usageParts([
      { name: "Claude", active: true, rows: [{ window: "seven_day", utilization: 0.5, resetsAt: 10 * D }, { window: "odd", utilization: 0.1, resetsAt: 5 }, { window: "five_hour", resetsAt: 5 }] },
      { name: "Claude 2", active: false, signedOut: true, rows: [] },
    ])
    expect(parts.map((p) => [p.label, p.used, p.startAt, !!p.signedOut])).toEqual([["Claude, this week", 0.5, 3 * D, false], ["Claude 2", 0, 0, true]])
  })

  it("forecasts the share at the reset, and when it is full if that comes first", () => {
    const w = { startAt: 0, resetsAt: 7 * D }
    expect(usageForecast({ ...w, used: 0.2 }, 3.5 * D)).toMatchObject({ atReset: 0.4, fullAt: null, measured: false })
    const hot = usageForecast({ ...w, used: 0.6 }, 3.5 * D)!
    expect(hot.atReset).toBeCloseTo(1.2)
    expect(hot.fullAt).toBeCloseTo((3.5 * D) / 0.6)
    expect(usageForecast({ ...w, used: 0.01 }, 0.1 * D)).toBeNull()
  })

  it("uses the measured burn when the daemon has one, even early in the window (#3137)", () => {
    const H = 3_600_000
    const w = { startAt: 0, resetsAt: 5 * H, used: 0.7, burnPerHour: 30 }
    const f = usageForecast(w, 3 * H)!
    expect(f.measured).toBe(true)
    expect(f.fullAt).toBeCloseTo(4 * H) // 30 points left at 30 an hour
    expect(usageForecast({ ...w, used: 0.01 }, 0.1 * H)).toMatchObject({ measured: true })
    const out = html(createElement(UsageMeter, { windows: [{ id: "a", label: "Claude, 5 hours", active: true, ...w }], now: 3 * H }))
    expect(out).toContain('data-state="full-before-reset"')
    expect(out).toContain('data-slot="usage-meter-details"')
    expect(out).toContain("Measured from this account&#x27;s readings of the last three hours: 30 points of the window an hour.")
  })

  it("splits a day's tokens into new, cache and written, by day", () => {
    expect(dayParts([
      { day: "2026-01-02", tasks: 2, input: 1, output: 2, cacheRead: 3, cacheCreate: 4 },
      { day: "2026-01-01", tasks: 1, input: 0, output: 0, cacheRead: 0, cacheCreate: 0 },
    ])).toEqual([
      { day: "2026-01-01", tasks: 1, fresh: 0, cacheRead: 0, output: 0 },
      { day: "2026-01-02", tasks: 2, fresh: 5, cacheRead: 3, output: 2 },
    ])
    expect([940, 12_400, 428_844_713, 1_215_132_929].map(tokens)).toEqual(["940", "12 k", "429 M", "1.2 B"])
    expect([610, 4878, 42 * 60_000, 125 * 60_000, 76 * H].map(span)).toEqual(["610 ms", "4.9 s", "42 m", "2 h 5 m", "3 d 4 h"])
  })
})

describe("views", () => {
  it("lanes: says who holds the work and draws a handoff between lanes", () => {
    const steps = laneParts([
      { idx: 1, name: "Build", agentId: "Coder", state: "done", dispatchedAt: 0, updatedAt: H },
      { idx: 2, name: "Review", agentId: "Hakim", state: "active", dispatchedAt: 2 * H, updatedAt: 2 * H },
      { idx: 3, name: "Ship", agentId: "DevOps", state: "pending", dispatchedAt: null, updatedAt: 0 },
    ], (id) => id)
    expect(lanesSummary(steps, 3 * H)).toEqual({ text: "Step 2 of 3, held by Hakim for 1 h" })
    const out = html(createElement(RequestLanes, { steps, now: 3 * H }))
    expect(out.match(/data-slot="request-lanes-step"/g)).toHaveLength(3)
    expect(out.match(/data-slot="request-lanes-handoff"/g)).toHaveLength(2)
    expect(out).toContain('aria-label="Review, Hakim, working for 1 h"')
    expect(lanesSummary([{ ...steps[1], state: "waiting" }], 0)).toEqual({ text: "Step 1 waits on Hakim: Review", tone: "warn" })
  })

  it("lanes: short steps 1 s apart in one lane both show, side by side (#2775 B1)", () => {
    const steps = laneParts([
      { idx: 1, name: "Post", agentId: "Coder", state: "done", dispatchedAt: 0, updatedAt: 20_000 },
      { idx: 2, name: "Write", agentId: "Coder", state: "done", dispatchedAt: 21_000, updatedAt: 60_000 },
      { idx: 3, name: "Review", agentId: "Hakim", state: "done", dispatchedAt: 2 * H, updatedAt: 3 * H },
    ], (id) => id)
    const [a, b] = laneBlocks(steps, 3 * H).blocks
    expect(a.width).toBeGreaterThanOrEqual(MIN_BLOCK)
    expect(b.width).toBeGreaterThanOrEqual(MIN_BLOCK)
    expect(b.left).toBeGreaterThanOrEqual(a.left + a.width)
    const out = html(createElement(RequestLanes, { steps, now: 3 * H }))
    const lefts = [...out.matchAll(/data-slot="request-lanes-step"[^>]*style="left:([\d.]+)%;width:([\d.]+)%/g)].map((m) => [Number(m[1]), Number(m[2])])
    expect(lefts).toHaveLength(3)
    expect(lefts[1][0]).toBeGreaterThanOrEqual(lefts[0][0] + lefts[0][1] - 1e-9)
    expect(out).toMatch(/>1<\/span>/)
    expect(out).toMatch(/>2<\/span>/)
  })

  it("waterfall: marks the slowest row in words and offers Retry on a failed step", () => {
    const steps = waterfallParts([
      { nodeId: "a", status: "ok", startedAt: "2026-01-01T00:00:00.000Z", at: "2026-01-01T00:00:01.000Z", durationMs: 1000 },
      { nodeId: "b", status: "failed", startedAt: "2026-01-01T00:00:01.000Z", at: "2026-01-01T00:00:05.000Z", durationMs: 4000, note: "Timed out" },
    ])
    const out = html(createElement(RunWaterfall, { steps, onRetry: () => {} }))
    expect(out).toContain("Slowest")
    expect(out).toContain('aria-label="b, failed, 4.0 s, the slowest"')
    expect(out).toContain("Retry")
  })

  it("waterfall: Slowest marks the slowest work step, not a longer wait (#2775 N1)", () => {
    const steps = waterfallParts([
      { nodeId: "read", status: "ok", startedAt: "2026-01-01T00:00:00.000Z", at: "2026-01-01T00:00:05.000Z", durationMs: 5000 },
      { nodeId: "check", status: "paused", startedAt: "2026-01-01T00:00:05.000Z", at: "2026-01-01T00:00:05.001Z" },
      { nodeId: "check", status: "resumed", at: "2026-01-01T00:00:25.000Z" },
      { nodeId: "send", status: "ok", startedAt: "2026-01-01T00:00:25.000Z", at: "2026-01-01T00:00:26.000Z", durationMs: 1000 },
    ])
    const out = html(createElement(RunWaterfall, { steps }))
    expect(out).toContain('aria-label="read, done, 5.0 s, the slowest"')
    expect(out).toContain('aria-label="Wait: check, done, 20 s"')
  })

  it("waterfall: a step's source shows on hover of its title and figures (#3138)", () => {
    const steps = [{ id: "c", title: "Model call 1", state: "done" as const, startAt: 0, durationMs: 1000, figures: "in 1 k · out 9 · ~$0.010", source: "Claude Code log usage" }]
    const out = html(createElement(RunWaterfall, { steps }))
    expect(out).toContain('title="Model call 1\nSource: Claude Code log usage"')
    expect(out).toContain('title="in 1 k · out 9 · ~$0.010\nSource: Claude Code log usage"')
  })

  it("usage: warns and offers the switch when the pace fills a window before its reset", () => {
    const windows = usageParts([{ name: "Claude", active: true, rows: [{ window: "seven_day", utilization: 0.6, resetsAt: 7 * D }] }])
    const out = html(createElement(UsageMeter, { windows, now: 3.5 * D, onSwitch: () => {} }))
    expect(out).toContain('data-state="full-before-reset"')
    expect(out).toContain("Switch account")
    expect(out).toContain('data-slot="usage-meter-forecast"')
    expect(out).toContain("In use")
  })

  it("daily tokens: marks the busiest day, the live day and gives each bar a sentence", () => {
    const days = dayParts([
      { day: "2026-01-01", tasks: 3, input: 0, output: 10, cacheRead: 80, cacheCreate: 10 },
      { day: "2026-01-02", tasks: 1, input: 0, output: 5, cacheRead: 20, cacheCreate: 0 },
    ])
    const out = html(createElement(DailyTokens, { days, agents: [{ name: "Coder", tokens: 75 }, { name: "Hakim", tokens: 25 }], today: "2026-01-02" }))
    expect(out).toContain(">Most<")
    expect(out).toContain('data-today="true"')
    expect(out).toContain("3 tasks, 100 tokens, 80% from cache, 10 written")
    expect(out).toContain("125 tokens in 2 days, 80% read from cache")
    // Shares are of all 125 tokens, not of the two agents listed (#2775 S2).
    expect(out).toContain("Top 2 agents, share of all tokens")
    expect(out).toContain(">60%<")
    expect(out).toContain(">20%<")
    expect(out).toContain('data-slot="daily-tokens-cache" aria-pressed="false"')
    expect(html(createElement(DailyTokens, { days, agents: [{ name: "Coder", tokens: 75 }], agentsTotal: 300 }))).toContain(">25%<")
  })

  it("carries no attribute the Hub's page-wide click handler acts on, so a switch changes only the view", () => {
    // wall.client.ts answers clicks on any element matching this list (data-view
    // there means Feed/List and rewrote the address to an empty feed).
    const src = readFileSync(join(__dirname, "../src/daemon/ui/pages/wall.client.ts"), "utf8")
    const list = src.match(/ev\.target\.closest\('(\[data-act\][^']*)'\)/)?.[1]
    expect(list).toBeTruthy()
    const caught = [...list!.matchAll(/\[(data-[a-z-]+)\]/g)].map((m) => m[1])
    expect(caught).toContain("data-view")
    const lanes = laneParts([{ idx: 1, name: "Build", agentId: "dev", state: "done", dispatchedAt: 0, updatedAt: H }], (id) => id)
    const run = waterfallParts([{ nodeId: "a", status: "failed", startedAt: "2026-01-01T00:00:00.000Z", at: "2026-01-01T00:00:01.000Z", durationMs: 1000 }])
    const windows = usageParts([{ name: "Claude", active: true, rows: [{ window: "seven_day", utilization: 0.6, resetsAt: 7 * D }] }])
    const days = dayParts([{ day: "2026-01-01", tasks: 1, input: 0, output: 5, cacheRead: 20, cacheCreate: 0 }])
    const out = [
      html(createElement(RequestLanes, { steps: lanes, now: H })),
      html(createElement(RunWaterfall, { steps: run, onRetry: () => {} })),
      html(createElement(UsageMeter, { windows, now: 3.5 * D, onSwitch: () => {} })),
      html(createElement(DailyTokens, { days, agents: [{ name: "Coder", tokens: 25 }], today: "2026-01-01" })),
    ].join("")
    expect(out.match(/data-slot="data-view"/g)).toHaveLength(4)
    for (const attr of caught) expect(out).not.toMatch(new RegExp(`\\s${attr}=`))
  })
})
