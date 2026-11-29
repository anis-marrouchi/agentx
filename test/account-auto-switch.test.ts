import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { autoSwitchClaudeAccount } from "../src/agents/account-auto-switch"
import { clearDispatchHistory, preflightQuotaGate, recordRateLimitEvent, type QuotaGateAbort } from "../src/agents/claude-code-quota"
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
afterEach(() => rmSync(dir, { recursive: true, force: true }))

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

describe("the setting", () => {
  it("turns on and off for Claude, refuses Codex and a missing on", () => {
    expect(on().claude!.auto).toBe(true)
    expect(changeCliAccounts({ provider: "claude", action: "auto", on: false }, file, dir).claude!.auto).toBeUndefined()
    const bad = (b: any) => { try { changeCliAccounts(b, file, dir); throw new Error("no throw") } catch (e: any) { expect(e.status).toBe(400) } }
    bad({ provider: "codex", action: "auto", on: true })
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
  it("shows the box for Claude only, the bar says (auto), and the last switch in words", () => {
    on()
    autoSwitchClaudeAccount("default", held(), {}, { file, now: T0, hasReading: allRead, gate: noHold, fullest: (a) => (a === "work" ? 0 : 1) })
    const view = cliAccountsView(readCliAccounts(file), dir)
    const html = hubAccountsHtml(view as any, esc)
    expect(html.match(/data-hsa-auto=/g)).toHaveLength(1)
    expect(html).toContain('data-hsa-auto="claude" checked')
    expect(hubAccountsText(view as any)).toContain("work (auto)")
    expect(hubAutoSwitchText(view[0] as any)).toMatch(/^Switched default → work at .+: plan window used up\.$/)
    expect(JSON.stringify(view)).not.toMatch(/token|secret/i)
  })
})
