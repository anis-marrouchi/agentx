import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3077: Coder on Antigravity. A turn that runs Antigravity out mid-way is
// rerun once on the CLI the chat moves to, Antigravity is marked full, and
// the new session gets a memo of the work the Antigravity run did.

const run = vi.hoisted(() => ({
  calls: [] as Array<{ tier: string; model?: string }>,
  room: true,
}))
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: async (def: any, task: any) => {
      run.calls.push({ tier: def.tier, model: task.model ?? def.model })
      if (def.tier === "antigravity-cli") {
        return {
          content: "", error: "Antigravity hit its usage limit: RESOURCE_EXHAUSTED", errorKind: "rate_limit", duration: 1,
          agyWork: { steps: ["edit_file /w/src/a.ts", "run_command npm test"], partial: "Fixed a.ts, now running" },
        }
      }
      return { content: "done on claude", duration: 1 }
    },
  }
})
vi.mock("../src/agents/cli-accounts", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    readCliAccounts: () => ({ limitSwitch: { cli: true, mayDropModel: false, order: ["claude"], agents: { coder: { clis: ["claude"], accepted: [] } } } }),
    changeLimitSwitch: () => {},
    activeCliDir: () => "/nowhere",
  }
})
vi.mock("../src/agents/antigravity-plan-usage", async (importOriginal) => {
  const real: any = await importOriginal()
  // A fresh reading with room: only the mid-turn failure holds Antigravity.
  return {
    ...real,
    readAgyPlanUsageCached: async () => ({
      readAt: Date.now(), source: "asked",
      windows: [{ window: "gemini_five_hour", utilization: 0.3 }, { window: "gemini_seven_day", utilization: 0.3 }],
    }),
  }
})
vi.mock("../src/node-env/run-sensor", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    runSensor: async () => ({
      agent: "coder", checkedAt: "", current: {}, switch: { accounts: {}, cli: "off" },
      others: [{ engine: "claude-code", label: "Claude", account: "default", installed: true, signedIn: true, reading: "ok", windows: [{ window: "five_hour", usedPercent: run.room ? 30 : 100, resetsAt: null }], readAt: null, model: "claude-opus-5-5" }],
    }),
  }
})
vi.mock("../src/agents/limit-switch-fit", async (importOriginal) => ({ ...(await importOriginal<any>()), fitLosses: () => [] }))

import { AgentRegistry } from "../src/agents/registry"
import { cliMarkedFull, resetFullMarks } from "../src/agents/limit-switch"
import { agyMoveMemo, moveMemo } from "../src/agents/agy-move-memo"
import { daemonConfigSchema } from "../src/daemon/config"

let tmp: string
const home = process.cwd()
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "agentx-agy-midturn-")); process.chdir(tmp) })
afterAll(() => { process.chdir(home); rmSync(tmp, { recursive: true, force: true }) })
beforeEach(() => { run.calls = []; run.room = true; resetFullMarks() })

function registry() {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "n", name: "n" },
    agents: { coder: { name: "Coder", tier: "antigravity-cli", model: "gemini-4-neon-high", workspace: tmp } },
  })
  const log: string[] = []
  return { reg: new AgentRegistry(config, (m: string) => log.push(m)), log }
}

describe("a limit hit mid-turn on the agent's own Antigravity (#3077)", () => {
  it("is rerun once on Claude, Antigravity is marked full, the log names both CLIs, and the new session gets a memo", async () => {
    const { reg, log } = registry()
    const res = await reg.execute({ agentId: "coder", message: "fix the failing test in a.ts", context: { channel: "telegram", chatId: "c1" } } as any)
    expect(run.calls.map((c) => c.tier)).toEqual(["antigravity-cli", "claude-code"])
    expect(res.content).toBe("done on claude")
    expect(cliMarkedFull("antigravity", Date.now())).toBe(true)
    expect(log.join("\n")).toMatch(/antigravity-cli hit its limit mid-turn, turn rerun on claude/)
    const memo = (reg as any).sessions.getRotationMemo("coder", "telegram", "c1")?.memo as string
    expect(memo).toContain("moved from Antigravity to claude")
    expect(memo).toContain("edit_file /w/src/a.ts")
    expect(memo).toContain("Fixed a.ts, now running")
  })

  it("is not rerun when no CLI has room: the error goes out as it is", async () => {
    run.room = false
    const { reg, log } = registry()
    const res = await reg.execute({ agentId: "coder", message: "x", context: { channel: "telegram", chatId: "c2" } } as any)
    expect(run.calls.map((c) => c.tier)).toEqual(["antigravity-cli"])
    expect(res.errorKind).toBe("rate_limit")
    expect(cliMarkedFull("antigravity", Date.now())).toBe(true)
    expect(log.join("\n")).toMatch(/hit its limit mid-turn, no CLI with room, not rerun/)
  })

  it("a rerun is never rerun again", async () => {
    const { reg, log } = registry()
    const res = await reg.execute({ agentId: "coder", message: "x", limitRerun: "claude", context: { channel: "telegram", chatId: "c3" } } as any)
    expect(run.calls).toHaveLength(1)
    expect(res.errorKind).toBe("rate_limit")
    expect(log.join("\n")).toMatch(/already a rerun, not rerun/)
  })
})

describe("the memo on a move (#3077)", () => {
  const work = { request: "fix it", steps: ["read_file /a"] }
  it("a move off Antigravity makes one; a move off Claude makes none (blocker 5)", () => {
    expect(moveMemo("antigravity-cli", work, "claude", "x")).toContain("read_file /a")
    expect(moveMemo("claude-code", work, "codex", "x")).toBeNull()
    expect(moveMemo("antigravity-cli", undefined, "claude", "x")).toBeNull()
  })

  it("keeps the last 20 tool steps and says how many there were", () => {
    const steps = Array.from({ length: 25 }, (_, i) => `step ${i}`)
    const memo = agyMoveMemo({ request: "r", steps }, "codex", "why")
    expect(memo).toContain("(last 20 of 25)")
    expect(memo).not.toContain("step 4\n")
    expect(memo).toContain("step 24")
  })
})
