import { describe, expect, it } from "vitest"
import { matchModel, modelClass, normalModel } from "../src/agents/conventions/model-match"
import { runSensor, sensorWindows } from "../src/node-env/run-sensor"
import { formatNode } from "../src/node-env/format"
import type { NodeReport } from "../src/node-env"
import type { PlanUsageState } from "../src/agents/claude-plan-usage"

// #2351 PR 2: the usage sensor ("This run") and the model match table.

const T0 = Date.parse("2026-11-29T15:00:00Z")
const H = 3_600_000

const claudeState = (over: Partial<PlanUsageState> = {}): PlanUsageState => ({
  enabled: true,
  reading: { windows: [{ window: "five_hour", utilization: 0.96, resetsAt: T0 + H }, { window: "seven_day", utilization: 0.4, resetsAt: T0 + 50 * H }], readAt: T0 - 60_000, source: "keychain" },
  lastError: null, nextReadAt: null, ...over,
})

const agents = {
  coder: { tier: "claude-code", model: "claude-opus-5-5" },
  writer: { tier: "codex-cli", model: "gpt-6.2-sol" },
} as any

const deps = (over: Record<string, unknown> = {}) => ({
  now: T0,
  accounts: () => ({ claude: { profiles: [{ name: "work", dir: "/tmp/claude-work" }], active: "default", auto: true } }),
  claude: () => claudeState(),
  codex: async () => ({ windows: [{ window: "five_hour", utilization: 0.3, resetsAt: T0 - H }, { window: "seven_day", utilization: 0.2, resetsAt: T0 + 90 * H }], readAt: T0 - 3 * H }),
  codexLogin: async () => "signed-in" as const,
  agy: async () => ({ windows: [{ window: "gemini_seven_day", utilization: 0.75, resetsAt: T0 + 70 * H }, { window: "gemini_five_hour", utilization: 0, resetsAt: T0 + 5 * H }, { window: "other_seven_day", utilization: 1, resetsAt: T0 + 11 * H }], readAt: T0 - 60_000, source: "asked" as const }),
  installed: (c: string) => (c === "claude" || c === "codex" ? true : null),
  ...over,
})

describe("model match table", () => {
  it("keeps the same model where the other CLI offers it", () => {
    expect(matchModel("claude-opus-5-5", "claude-code", "antigravity-cli")).toEqual({ model: "claude-opus-5-5-high", exact: true })
    expect(matchModel("claude-sonnet-5-5", "claude-code", "antigravity-cli")).toEqual({ model: "claude-sonnet-5-5-medium", exact: true })
  })

  it("takes the model of the same class otherwise", () => {
    expect(matchModel("claude-opus-5-5", "claude-code", "codex-cli")).toEqual({ model: "gpt-6.2-astra", exact: false })
    expect(matchModel("claude-haiku-5-5", "claude-code", "codex-cli")).toEqual({ model: "gpt-6-luna", exact: false })
    expect(matchModel("gpt-6.2-sol", "codex-cli", "claude-code")).toEqual({ model: "claude-sonnet-5-5", exact: false })
  })

  it("reads short names and context suffixes", () => {
    expect(normalModel("claude-code", "opus")).toBe("claude-opus-5-5")
    expect(normalModel("claude-code", "claude-opus-5-5[1m]")).toBe("claude-opus-5-5")
    expect(modelClass("claude-code", "sonnet")).toBe("everyday")
  })

  it("ranks Gemini 4 as Anis set it: Neon top, Carbon everyday, Hydrogen fast", () => {
    expect(matchModel("gemini-4-neon-high", "antigravity-cli", "claude-code")).toEqual({ model: "claude-opus-5-5", exact: false })
    expect(matchModel("gemini-4-carbon-medium", "antigravity-cli", "codex-cli")).toEqual({ model: "gpt-6.2-sol", exact: false })
    expect(modelClass("antigravity-cli", "gemini-4-hydrogen-medium")).toBe("fast")
  })

  it("does not guess an unranked model", () => {
    expect(matchModel("gemini-4-argon-medium", "antigravity-cli", "claude-code")).toBeNull()
    expect(matchModel(undefined, "claude-code", "codex-cli")).toBeNull()
    expect(matchModel("claude-opus-5-5", "claude-code", "opencode")).toBeNull()
  })
})

describe("usage sensor: This run", () => {
  it("shows the agent's CLI, account, model and plan use", async () => {
    const r = (await runSensor("coder", agents, deps()))!
    expect(r.current).toMatchObject({ engine: "claude-code", account: "default", installed: true, signedIn: true, reading: "ok", model: "claude-opus-5-5" })
    expect(r.current.windows[0]).toEqual({ window: "five_hour", usedPercent: 96, resetsAt: new Date(T0 + H).toISOString() })
    expect(r.switch).toEqual({ accounts: { claude: true }, cli: "off" })
  })

  it("reads codex on only when auto is on and there is a second account to switch to", async () => {
    const two = { profiles: [{ name: "codex-3", dir: "/tmp/codex-3" }], active: "default" }
    const read = async (codex: object) => (await runSensor("coder", agents, deps({ accounts: () => ({ codex }) })))!.switch.accounts.codex
    expect(await read({ ...two, auto: true })).toBe(true)
    expect(await read(two)).toBe(false)
    expect(await read({ profiles: [], active: "default", auto: true })).toBe(false)
  })

  it("lists the other CLIs with their use and the model this agent would use there", async () => {
    const r = (await runSensor("coder", agents, deps()))!
    const codex = r.others.find((e) => e.engine === "codex-cli")!
    expect(codex).toMatchObject({ signedIn: true, reading: "ok", model: "gpt-6.2-astra", exactModel: false, readAt: new Date(T0 - 3 * H).toISOString() })
    const agy = r.others.find((e) => e.engine === "antigravity-cli")!
    expect(agy).toMatchObject({ reading: "ok", signedIn: true, model: "claude-opus-5-5-high", exactModel: true })
    expect(agy.windows.map((w) => [w.window, w.usedPercent])).toEqual([["gemini_seven_day", 75], ["gemini_five_hour", 0], ["other_seven_day", 100]])
    expect(r.others.find((e) => e.engine === "opencode")).toMatchObject({ reading: "unread", why: "billed per token, no plan limit", model: null })
  })

  it("counts a window whose reset passed since the reading as unused", () => {
    expect(sensorWindows([{ window: "five_hour", utilization: 0.97, resetsAt: T0 - 1 }], T0)).toEqual([
      { window: "five_hour", usedPercent: 0, resetsAt: new Date(T0 - 1).toISOString(), resetSinceReading: true },
    ])
  })

  it("says why there is no reading", async () => {
    const out = await runSensor("coder", agents, deps({
      claude: () => claudeState({ reading: null, lastError: { kind: "signed-out", message: "Claude Code is signed out", at: T0 } }),
      codex: async () => null,
      codexLogin: async () => "signed-out" as const,
    }))
    expect(out!.current).toMatchObject({ reading: "none", signedIn: false, why: "Claude Code is signed out" })
    expect(out!.others.find((e) => e.engine === "codex-cli")).toMatchObject({ reading: "none", signedIn: false })
  })

  it("does not show the old account's reading under the new one after a switch", async () => {
    const old = claudeState()
    const out = await runSensor("coder", agents, deps({
      accounts: () => ({ claude: { profiles: [{ name: "work", dir: "/tmp/claude-work" }], active: "work" } }),
      claude: () => ({ ...old, reading: { ...old.reading!, account: "default" } }),
    }))
    expect(out!.current).toMatchObject({ account: "work", reading: "none", windows: [], readAt: null, why: "the reading is for account default; work is not read yet" })
    const same = await runSensor("coder", agents, deps({ claude: () => ({ ...old, reading: { ...old.reading!, account: "default" } }) }))
    expect(same!.current).toMatchObject({ account: "default", reading: "ok" })
  })

  it("works from a Codex agent too, and returns null for an unknown agent", async () => {
    const r = (await runSensor("writer", agents, deps()))!
    expect(r.current).toMatchObject({ engine: "codex-cli", model: "gpt-6.2-sol" })
    expect(r.others.find((e) => e.engine === "claude-code")).toMatchObject({ model: "claude-sonnet-5-5", exactModel: false })
    expect(await runSensor("nobody", agents, deps())).toBeNull()
  })

  it("never carries a folder or a token", async () => {
    const text = JSON.stringify(await runSensor("coder", agents, deps({
      accounts: () => ({ claude: { profiles: [{ name: "work", dir: "/Users/x/.agentx/accounts/claude-work" }], active: "work" } }),
    })))
    expect(text).not.toMatch(/\/Users\/|claude-work|"(access|refresh)?token"|accessToken|refreshToken/i)
    expect(text).toContain('"account":"work"')
  })

  it("is printed as a This run section with check times", async () => {
    const run = (await runSensor("coder", agents, deps()))!
    const report = {
      checkedAt: new Date(T0).toISOString(),
      node: { id: "n", name: "n", version: null, commit: null, startedAt: new Date(T0).toISOString() },
      host: null, tools: { checkedAt: null, nextCheckAt: null, items: [] },
      account: { provider: "claude", checkedAt: null, billing: { subscription: [], api: [] }, lastSession: null, windows: [], holds: [], accounts: [], lifted: [], dispatches: { lastHour: 0, last5h: 0, maxPerHour: null, maxPer5h: null, checkedAt: new Date(T0).toISOString() } },
      work: null, run,
    } as NodeReport
    const text = formatNode(report, T0)
    expect(text).toContain("This run — coder")
    expect(text).toMatch(/on {7}Claude Code \(account default, installed, signed in\): five hour 96% used, resets .*\(in 60 min\)/)
    expect(text).toContain("model there: gpt-6.2-astra (closest of its class)")
    expect(text).toContain("model there: claude-opus-5-5-high (same model)")
    expect(text).toContain("five hour 0% used (reset since the reading)")
    expect(text).toContain("switch   accounts: claude on; CLI: off")
  })
})

describe("run sensor forecast (#3137)", () => {
  const now = Date.parse("2026-12-09T20:00:00Z")
  const sensor = (runsOut: boolean) => runSensor("coder", { coder: { tier: "claude-code" } } as any, {
    now,
    accounts: () => ({}) as any,
    claude: () => ({ enabled: true, reading: { windows: [{ window: "five_hour", utilization: 0.7, resetsAt: now + 7_200_000 }], readAt: now } }) as any,
    codex: async () => null, codexLogin: async () => "unknown", agy: async () => null,
    runway: (cli, _a, w) => cli === "claude-code" && w === "five_hour"
      ? { status: "ok", usedPercent: 70, readAt: now, resetsAt: now + 7_200_000, burnPerHour: 30.04, hoursToLimit: runsOut ? 0.99 : 9, hoursToReset: 2, runsOutBeforeReset: runsOut }
      : null,
  })
  const text = (run: any) => formatNode({
    checkedAt: new Date(now).toISOString(),
    node: { id: "n", name: "n", version: null, commit: null, startedAt: new Date(now).toISOString() },
    host: null, tools: { checkedAt: null, nextCheckAt: null, items: [] },
    account: { provider: "claude", checkedAt: null, billing: { subscription: [], api: [] }, lastSession: null, windows: [], holds: [], accounts: [], lifted: [], dispatches: { lastHour: 0, last5h: 0, maxPerHour: null, maxPer5h: null, checkedAt: new Date(now).toISOString() } },
    work: null, run,
  } as NodeReport, now)

  it("adds each window's burn and runway, rounded", async () => {
    const s = (await sensor(true))!
    expect(s.current.windows[0].forecast).toEqual({ status: "ok", burnPerHour: 30, hoursToLimit: 1, runsOutBeforeReset: true })
    expect(text(s)).toContain("five hour 70% used")
    expect(text(s)).toContain("burning 30 pts/h, full in 1 h (BEFORE the reset)")
  })

  it("says no more than the burn when it lasts to the reset", async () => {
    const t = text((await sensor(false))!)
    expect(t).toContain("burning 30 pts/h, full in 9 h")
    expect(t).not.toContain("BEFORE")
  })
})
