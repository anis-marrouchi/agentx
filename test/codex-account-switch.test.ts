import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { changeCliAccounts, cliAccountsView, readCliAccounts, withCliAccountEnv } from "../src/agents/cli-accounts"
import { MIN_STAY_MS } from "../src/agents/account-auto-switch"
import {
  autoSwitchCodexAccount, codexAccountFull, codexAccountMarkedFull, codexSessionInDir, markCodexAccountFull, resetCodexFullMarks,
} from "../src/agents/codex-account-switch"
import type { CodexPlanUsage } from "../src/agents/codex-plan-usage"

// #2351: with auto switch on for Codex, a Codex account that hits its limit
// hands the next run to another Codex account with room. Only
// cli-accounts.json changes; no account's sessions/ is touched (#2790).

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0)
const H = 3_600_000

let dir: string, file: string, b: string
beforeEach(() => {
  resetCodexFullMarks()
  dir = mkdtempSync(join(tmpdir(), "codex-auto-"))
  file = join(dir, ".agentx", "cli-accounts.json")
  b = join(dir, "codex-3")
  changeCliAccounts({ provider: "codex", action: "add", name: "codex-3", dir: b }, file, dir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const reading = (utilization: number, resetsAt = T0 + H): CodexPlanUsage => ({ windows: [{ window: "five_hour", utilization, resetsAt }], readAt: T0 })
/** Plan readings by folder: the default folder (A) full, codex-3 (B) with room, unless told otherwise. */
const reads = (byDir: Record<string, number> = {}) => async (d: string) => reading(byDir[d] ?? (d === b ? 0.2 : 1))
const on = () => changeCliAccounts({ provider: "codex", action: "auto", on: true }, file, dir)

/** Every file under `root` with its size and mtime, to show nothing changed. */
function snapshot(root: string): string[] {
  const out: string[] = []
  const walk = (p: string) => {
    for (const n of readdirSync(p)) {
      const f = join(p, n)
      const s = statSync(f)
      if (s.isDirectory()) walk(f)
      else out.push(`${f}:${s.size}:${s.mtimeMs}`)
    }
  }
  walk(root)
  return out.sort()
}

describe("Codex account auto switch", () => {
  it("can be turned on for Codex, and still not for other CLIs", () => {
    on()
    expect(readCliAccounts(file).codex!.auto).toBe(true)
    expect(cliAccountsView(readCliAccounts(file), dir).find((r) => r.provider === "codex")!.autoAvailable).toBe(true)
    expect(() => changeCliAccounts({ provider: "antigravity", action: "auto", on: true }, file, dir)).toThrow(/Claude Code and Codex/)
  })

  it("is off by default: nothing is written", async () => {
    const before = readFileSync(file, "utf-8")
    markCodexAccountFull("default", T0)
    expect(await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: reads() })).toBeNull()
    expect(readFileSync(file, "utf-8")).toBe(before)
  })

  it("account A hits its limit: the next run uses account B", async () => {
    on()
    markCodexAccountFull("default", T0, T0 + 2 * H)
    const r = await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: reads() })
    expect(r).toEqual({ from: "default", to: "codex-3", why: "hit its limit" })
    const s = readCliAccounts(file).codex!
    expect(s.active).toBe("codex-3")
    expect(s.lastSwitch).toEqual({ from: "default", to: "codex-3", why: "hit its limit", at: T0 })
    // The next Codex process starts with B's folder.
    expect(withCliAccountEnv({}, [], readCliAccounts(file)).CODEX_HOME).toBe(b)
    // A stays full until the reset Codex gave, then is free again.
    expect(codexAccountMarkedFull("default", T0 + H)).toBe(true)
    expect(codexAccountMarkedFull("default", T0 + 2 * H)).toBe(false)
  })

  it("does not switch to an account that is full too, or has no reading", async () => {
    on()
    expect(await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: reads({ [b]: 1 }) })).toBeNull()
    expect(await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: async () => null })).toBeNull()
    markCodexAccountFull("codex-3", T0)
    expect(await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: reads() })).toBeNull()
    expect(readCliAccounts(file).codex!.active).toBe("default")
  })

  it("a window past its reset counts as room", async () => {
    on()
    const r = await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: async (d) => (d === b ? reading(1, T0 - 1) : reading(1)) })
    expect(r?.to).toBe("codex-3")
  })

  it("does not bounce straight back to the account it just left", async () => {
    on()
    await autoSwitchCodexAccount("default", "hit its limit", { file, now: T0, read: reads() })
    const back = await autoSwitchCodexAccount("codex-3", "hit its limit", { file, now: T0 + MIN_STAY_MS - 1, read: async () => reading(0.1) })
    expect(back).toBeNull()
    expect(readCliAccounts(file).codex!.active).toBe("codex-3")
  })

  it("only switches away from the account still in use", async () => {
    on()
    expect(await autoSwitchCodexAccount("codex-3", "hit its limit", { file, now: T0, read: reads() })).toBeNull()
  })

  it("knows an account is full from a run's mark or from its reading", async () => {
    const state = readCliAccounts(file)
    expect(await codexAccountFull("codex-3", { now: T0, state, read: reads() })).toBe(false)
    expect(await codexAccountFull("codex-3", { now: T0, state, read: reads({ [b]: 1 }) })).toBe(true)
    markCodexAccountFull("codex-3", T0)
    expect(await codexAccountFull("codex-3", { now: T0, state, read: reads() })).toBe(true)
  })
})

describe("Codex chats stay where they are", () => {
  const id = "019a1b2c-3d4e-7f00-8000-000000000001"
  const writeSession = (home: string) => {
    const day = join(home, "sessions", "2026", "12", "01")
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, `rollout-2026-12-01T08-00-00-${id}.jsonl`), "{}\n")
  }

  it("finds a session in the account's own sessions/ and not in the other's", () => {
    const a = join(dir, "codex-a")
    writeSession(a)
    expect(codexSessionInDir(a, id)).toBe(true)
    expect(codexSessionInDir(b, id)).toBe(false)
  })

  it("a switch removes, moves or links no chat history", async () => {
    const a = join(dir, "codex-a")
    changeCliAccounts({ provider: "codex", action: "add", name: "codex-a", dir: a }, file, dir)
    changeCliAccounts({ provider: "codex", action: "use", name: "codex-a" }, file, dir)
    writeSession(a)
    writeSession(b)
    const before = [...snapshot(a), ...snapshot(b)]
    on()
    markCodexAccountFull("codex-a", T0)
    const r = await autoSwitchCodexAccount("codex-a", "hit its limit", { file, now: T0, read: reads() })
    expect(r?.to).toBe("codex-3")
    expect(codexSessionInDir(a, id)).toBe(true)
    expect([...snapshot(a), ...snapshot(b)]).toEqual(before)
  })
})
