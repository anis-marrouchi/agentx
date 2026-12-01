import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { autoSwitchClaudeAccount, MIN_STAY_MS } from "../src/agents/account-auto-switch"
import { clearDispatchHistory, preflightQuotaGate, recordRateLimitEvent, setActiveAccountResolver, type QuotaGateAbort } from "../src/agents/claude-code-quota"
import { markUsageOff, PlanUsageReader, planUsageReader } from "../src/agents/claude-plan-usage"
import { claudeAccountHasRoomReading, clearAccountsPlanUsage, readAccountsPlanUsage, ROOM_READING_MAX_MS } from "../src/agents/plan-usage-accounts"
import { changeCliAccounts, cliAccountsView, readCliAccounts } from "../src/agents/cli-accounts"
import { hubAccountsHtml, hubAccountsText, hubAutoSwitchText } from "../src/daemon/ui/pages/hub-status"

// #2351: with auto switch on, a cold run held on the active Claude account
// moves to another account with room; none with room, it is held as today.

const T0 = Date.UTC(2026, 10, 29, 9, 0, 0)
const held = (reason: QuotaGateAbort["reason"] = "provider_rate_limit") => ({ abort: true, reason, message: "held", usage: {} as any }) as QuotaGateAbort
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

let dir: string, file: string
beforeEach(() => {
  clearDispatchHistory()
  dir = mkdtempSync(join(tmpdir(), "acct-auto-"))
  file = join(dir, ".agentx", "cli-accounts.json")
  changeCliAccounts({ provider: "claude", action: "add", name: "work", dir: join(dir, "claude-work") }, file, dir)
  changeCliAccounts({ provider: "claude", action: "add", name: "spare", dir: join(dir, "claude-spare") }, file, dir)
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  setActiveAccountResolver()
  clearAccountsPlanUsage()
})

/** A reader of an added account that reads `utilization` on the five-hour window, or fails with `error`. */
const fakeReader = (utilization: number, at: number, error?: "no-login") => () => new PlanUsageReader({
  now: () => at,
  readLogin: async () => (error ? { token: undefined, source: "none" } : { token: "t", source: "keychain", renewable: true }) as any,
  fetchUsage: async () => [{ window: "five_hour", utilization, resetsAt: at + 3600_000 }],
})

const on = () => changeCliAccounts({ provider: "claude", action: "auto", on: true }, file, dir)
const allRead = () => true
const noHold = () => null

describe("the rule", () => {
  it("is off by default: a held run stays held and nothing is written", () => {
    const before = readFileSync(file, "utf-8")
    expect(autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold })).toBeNull()
    expect(readFileSync(file, "utf-8")).toBe(before)
  })

  it("on: moves new runs to an account with room and records the switch", () => {
    on()
    const r = autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold, fullest: (a) => (a === "work" ? 0.2 : 0.5) })
    expect(r).toEqual({ from: "default", to: "work", why: "plan window used up" })
    const s = readCliAccounts(file).claude!
    expect(s.active).toBe("work")
    expect(s.lastSwitch).toEqual({ from: "default", to: "work", why: "plan window used up", at: T0 })
  })

  it("picks the least used account with room", () => {
    on()
    const r = autoSwitchClaudeAccount("default", held("plan_priority"), { priority: "background" }, { file, now: T0, hasReading: allRead, gate: noHold, fullest: (a) => (a === "work" ? 0.6 : 0.1) })
    expect(r?.to).toBe("spare")
    expect(r?.why).toBe("plan past the hold line for background runs")
  })

  it("no account with room: held as today, active unchanged", () => {
    on()
    expect(autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: () => held() })).toBeNull()
    expect(readCliAccounts(file).claude!.active).toBe("default")
  })

  it("an account not read lately is not picked, and a read is started for the next try", () => {
    on()
    const refresh = vi.fn()
    expect(autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: () => false, gate: noHold, refresh })).toBeNull()
    expect(refresh).toHaveBeenCalledOnce()
    expect(readCliAccounts(file).claude!.active).toBe("default")
  })

  it("does not move for a local count cap: another account does not help", () => {
    on()
    expect(autoSwitchClaudeAccount("default", held("hourly_cap"), {}, { file, now: T0, hasReading: allRead, gate: noHold })).toBeNull()
  })

  it("does not move an agent pinned to its own folder (not the active account)", () => {
    on()
    expect(autoSwitchClaudeAccount("env:coder", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold })).toBeNull()
    expect(readCliAccounts(file).claude!.active).toBe("default")
  })

  it("with the real gate: a rejected window on default moves to work, whose gate passes", () => {
    on()
    recordRateLimitEvent({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor((T0 + 3600_000) / 1000) } }, T0, undefined, "default")
    const hold = preflightQuotaGate(false, T0 + 1000, undefined, "work", "default")!
    expect(hold.reason).toBe("provider_rate_limit")
    const r = autoSwitchClaudeAccount("default", hold, { priority: "work" }, { file, now: T0 + 1000, hasReading: (a) => a === "work", fullest: () => 0 })
    expect(r?.to).toBe("work")
    expect(preflightQuotaGate(false, T0 + 1000, undefined, "work", "work")).toBeNull()
  })
})

describe("review fixes (#2634)", () => {
  it("B1, with the real gate: after a switch the main reading (still the old account's) does not hold runs on the new one", async () => {
    on()
    const active = () => readCliAccounts(file).claude!.active
    setActiveAccountResolver(active)
    // The main reader read default at 95 %; work and spare were read at 10 % and 50 %.
    vi.spyOn(planUsageReader, "freshReading").mockReturnValue({ windows: [{ window: "five_hour", utilization: 0.95, resetsAt: T0 + 3600_000 }], readAt: T0, source: "keychain", account: "default" })
    const state = readCliAccounts(file)
    await readAccountsPlanUsage({ state, env: {}, home: dir, now: T0, claudeReader: ((env: NodeJS.ProcessEnv) => fakeReader(String(env.CLAUDE_CONFIG_DIR).endsWith("work") ? 0.1 : 0.5, T0)()) as any, codex: async () => null })
    const hold = preflightQuotaGate(false, T0 + 1000, undefined, "background", "default")!
    expect(hold.reason).toBe("plan_priority")
    const afterSwitch = vi.fn()
    const r = autoSwitchClaudeAccount("default", hold, { priority: "background" }, { file, now: T0 + 1000, afterSwitch })
    expect(r?.to).toBe("work")
    expect(afterSwitch).toHaveBeenCalledOnce()
    // The re-gate on work reads work's own reading, not default's 95 %.
    expect(active()).toBe("work")
    expect(preflightQuotaGate(false, T0 + 1000, undefined, "background", "work")).toBeNull()
  })

  it("B1: the main reading tagged with the active account still counts for it", () => {
    setActiveAccountResolver(() => "work")
    vi.spyOn(planUsageReader, "freshReading").mockReturnValue({ windows: [{ window: "five_hour", utilization: 0.95, resetsAt: T0 + 3600_000 }], readAt: T0, source: "keychain", account: "work" })
    expect(preflightQuotaGate(false, T0 + 1000, undefined, "background", "work")?.reason).toBe("plan_priority")
  })

  it("S1: has room needs a reading under 10 minutes old and no signed-out or no-login error", async () => {
    const state = readCliAccounts(file)
    await readAccountsPlanUsage({ state, env: {}, home: dir, now: T0, claudeReader: ((env: NodeJS.ProcessEnv) => fakeReader(0.1, T0, String(env.CLAUDE_CONFIG_DIR).endsWith("spare") ? "no-login" : undefined)()) as any, codex: async () => null })
    expect(claudeAccountHasRoomReading("work", T0 + 60_000)).toBe(true)
    expect(claudeAccountHasRoomReading("work", T0 + ROOM_READING_MAX_MS + 1)).toBe(false)
    expect(claudeAccountHasRoomReading("spare", T0 + 60_000)).toBe(false)
    expect(claudeAccountHasRoomReading("nobody", T0)).toBe(false)
  })

  it("S2: the account just left is not picked again within the minimum stay", () => {
    on()
    expect(autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold, fullest: (a) => (a === "work" ? 0 : 0.5), afterSwitch: () => {} })?.to).toBe("work")
    // work is held 5 min later on another model: default (just left) is skipped, spare is picked.
    expect(autoSwitchClaudeAccount("work", held("plan_priority"), {}, { file, now: T0 + 5 * 60_000, hasReading: allRead, gate: noHold, fullest: (a) => (a === "default" ? 0 : 0.5), afterSwitch: () => {} })?.to).toBe("spare")
    // Past the stay, default can be picked again.
    expect(autoSwitchClaudeAccount("spare", held(), {}, { file, now: T0 + 5 * 60_000 + MIN_STAY_MS, hasReading: allRead, gate: noHold, fullest: (a) => (a === "default" ? 0 : 0.5), afterSwitch: () => {} })?.to).toBe("default")
  })

  it("S4: with plan usage reading off the picker says no automatic switch happens", () => {
    on()
    const view = markUsageOff(cliAccountsView(readCliAccounts(file), dir), { session: { planUsage: { enabled: false } } })
    expect(hubAccountsHtml(view as any, esc)).toContain("Plan usage reading is off in Settings")
    expect(hubAccountsHtml(cliAccountsView(readCliAccounts(file), dir) as any, esc)).not.toContain("Plan usage reading is off")
  })

  it("#2644: the note follows the setting, not this process's reader (board serve never configures it)", () => {
    on()
    planUsageReader.configure({ enabled: false, intervalMinutes: 5 })
    const view = (cfg: { session: { planUsage?: { enabled?: boolean } } }) => hubAccountsHtml(markUsageOff(cliAccountsView(readCliAccounts(file), dir), cfg) as any, esc)
    expect(view({ session: {} })).not.toContain("Plan usage reading is off")
    expect(view({ session: { planUsage: { enabled: true } } })).not.toContain("Plan usage reading is off")
    expect(view({ session: { planUsage: { enabled: false } } })).toContain("Plan usage reading is off")
  })
})

describe("the setting", () => {
  it("turns on and off for Claude, refuses Antigravity and a missing on", () => {
    expect(on().claude!.auto).toBe(true)
    expect(changeCliAccounts({ provider: "claude", action: "auto", on: false }, file, dir).claude!.auto).toBeUndefined()
    const bad = (b: any) => { try { changeCliAccounts(b, file, dir); throw new Error("no throw") } catch (e: any) { expect(e.status).toBe(400) } }
    bad({ provider: "antigravity", action: "auto", on: true })
    bad({ provider: "claude", action: "auto" })
  })

  it("the owner's own pick clears the record of an automatic switch", () => {
    on()
    autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold, fullest: () => 0 })
    expect(readCliAccounts(file).claude!.lastSwitch).toBeDefined()
    changeCliAccounts({ provider: "claude", action: "use", name: "default" }, file, dir)
    expect(readCliAccounts(file).claude!.lastSwitch).toBeUndefined()
  })
})

describe("the picker", () => {
  it("shows the box for Claude and Codex (#2351), the bar says (auto), and the last switch in words", () => {
    on()
    autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold, fullest: (a) => (a === "work" ? 0 : 1) })
    const view = cliAccountsView(readCliAccounts(file), dir)
    const html = hubAccountsHtml(view as any, esc)
    expect(html.match(/data-hsa-auto=/g)).toHaveLength(2)
    expect(html).toContain('data-hsa-auto="codex">')
    expect(html).toContain('data-hsa-auto="claude" checked')
    expect(hubAccountsText(view as any)).toContain("work (auto)")
    expect(hubAutoSwitchText(view[0] as any)).toMatch(/^Switched default → work at .+: plan window used up\.$/)
    expect(JSON.stringify(view)).not.toMatch(/token|secret/i)
  })
})
