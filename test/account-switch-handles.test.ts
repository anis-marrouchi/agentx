import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { changeCliAccounts, claudeSessionInDir, readCliAccounts, shareClaudeProjects } from "../src/agents/cli-accounts"
import { claudeConfigDirOf } from "../src/agents/claude-process-factory"
import {
  ProcessRegistry,
  type ProcessFactory,
  type ProcessHandle,
  type ProcessKey,
  type ProcessSnapshot,
  type ProcessState,
  type SpawnOptions,
  type TurnEvent,
  type TurnInput,
} from "../src/agents/process-registry"

// #2113 C5: after a manual account switch, warm processes on the old
// account's folder stop once idle, so the next message starts on the new
// account. Busy ones finish their turn first; agents pinned by their own
// .env keep their folder and are left running.

class FakeHandle implements ProcessHandle {
  private _state: ProcessState = "idle"
  private _snap: ProcessSnapshot
  killReasons: string[] = []
  constructor(public readonly key: ProcessKey, public readonly opts: SpawnOptions, configDir: string | undefined) {
    this._snap = {
      key, pid: 1, claudeSessionId: null, state: "idle",
      spawnedAt: Date.now(), lastTurnAt: Date.now(), lastActivityAt: Date.now(), turnCount: 1, lastInputTokens: 0,
      pendingTaskId: null, claudeMdHash: null, configDir,
    }
  }
  state(): ProcessState { return this._state }
  snapshot(): ProcessSnapshot { return { ...this._snap, state: this._state } }
  set(state: ProcessState): void { this._state = state }
  openBackground(n: number): void { this._snap = { ...this._snap, backgroundTasks: n } }
  claim(): void {}
  async *runTurn(_input: TurnInput): AsyncIterable<TurnEvent> { yield { type: "result", raw: { type: "result" } } }
  async kill(reason: string): Promise<void> { this.killReasons.push(reason); this._state = "dead" }
}

/** Each handle starts on the folder its workspace resolves to right now. */
class FakeFactory implements ProcessFactory {
  spawned: FakeHandle[] = []
  constructor(private dirOf: (ws: string) => string | undefined) {}
  spawn(key: ProcessKey, opts: SpawnOptions): ProcessHandle {
    const h = new FakeHandle(key, opts, this.dirOf(opts.workspace))
    this.spawned.push(h)
    return h
  }
}

const key = (agentId: string, chatId = "c1"): ProcessKey => ({ agentId, channel: "telegram", chatId })
const opts = (agentId: string, workspace: string, chatId = "c1"): SpawnOptions => ({ agentId, channel: "telegram", chatId, workspace })
const sweep = (r: ProcessRegistry) => (r as any).sweepIdle()

describe("a manual switch and the warm processes (C5)", () => {
  // The folder new runs use: "/acc/work" after the switch, except the
  // pinned workspace, whose .env keeps "/acc/pinned".
  let active = "/acc/default"
  const dirFor = (ws: string) => (ws === "/ws/pinned" ? "/acc/pinned" : active)
  let factory: FakeFactory
  let reg: ProcessRegistry
  beforeEach(() => {
    active = "/acc/default"
    factory = new FakeFactory(dirFor)
    reg = new ProcessRegistry({ factory, idleTimeoutMs: 60_000, currentConfigDir: (_k, ws) => dirFor(ws) })
  })

  it("stops idle old-account processes at the next sweep, leaves busy and pinned ones running", () => {
    const idle = reg.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    const busy = reg.acquire(key("b"), opts("b", "/ws/b")) as FakeHandle
    const pinned = reg.acquire(key("p"), opts("p", "/ws/pinned")) as FakeHandle
    busy.set("busy")

    sweep(reg)
    expect(reg.list()).toHaveLength(3)

    active = "/acc/work"
    sweep(reg)
    expect(idle.killReasons).toEqual(["account changed (/acc/default -> /acc/work)"])
    expect(busy.killReasons).toEqual([])
    expect(pinned.killReasons).toEqual([])
    expect(reg.hasLive(key("a"))).toBe(false)

    // The busy one ends its turn: the next sweep stops it.
    busy.set("idle")
    sweep(reg)
    expect(busy.killReasons).toEqual(["account changed (/acc/default -> /acc/work)"])
    expect(pinned.killReasons).toEqual([])
  })

  it("the next message starts a process on the new account, even before a sweep", () => {
    const old = reg.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    active = "/acc/work"
    const next = reg.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    expect(next).not.toBe(old)
    expect(old.killReasons[0]).toMatch(/account changed/)
    expect(next.snapshot().configDir).toBe("/acc/work")
  })

  it("a busy process is reused for its own chat: the turn in flight is never cut", () => {
    const h = reg.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    h.set("busy")
    active = "/acc/work"
    expect(reg.acquire(key("a"), opts("a", "/ws/a"))).toBe(h)
    expect(h.killReasons).toEqual([])
  })

  it("open background work keeps the process until it ends", () => {
    const h = reg.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    h.openBackground(1)
    active = "/acc/work"
    sweep(reg)
    expect(h.killReasons).toEqual([])
    h.openBackground(0)
    sweep(reg)
    expect(h.killReasons[0]).toMatch(/account changed/)
  })

  it("a message that comes during open background work is served by the same process", () => {
    const h = reg.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    h.openBackground(1)
    active = "/acc/work"
    expect(reg.acquire(key("a"), opts("a", "/ws/a"))).toBe(h)
    expect(h.killReasons).toEqual([])
  })

  it("a process with no recorded folder, or a failed read, is left alone", () => {
    const f = new FakeFactory(() => undefined)
    const r = new ProcessRegistry({ factory: f, idleTimeoutMs: 60_000, currentConfigDir: () => { throw new Error("boom") } })
    const h = r.acquire(key("a"), opts("a", "/ws/a")) as FakeHandle
    sweep(r)
    expect(h.killReasons).toEqual([])
  })
})

describe("folders, compared as the CLI reads them", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "acct-switch-")) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("a relative folder is the workspace's, and a linked folder is its target", () => {
    const ws = join(dir, "ws")
    mkdirSync(join(ws, "own"), { recursive: true })
    expect(claudeConfigDirOf({ CLAUDE_CONFIG_DIR: "own" }, ws)).toBe(claudeConfigDirOf({ CLAUDE_CONFIG_DIR: join(ws, "own") }, "/"))
  })
})

describe("chats and memory follow the switch", () => {
  let home: string, file: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "acct-home-"))
    file = join(home, ".agentx", "cli-accounts.json")
    mkdirSync(join(home, ".claude", "projects", "-ws-a"), { recursive: true })
    writeFileSync(join(home, ".claude", "projects", "-ws-a", "s1.jsonl"), "{}\n")
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it("switching to a profile links its projects/ to the default folder's", () => {
    const work = join(home, ".agentx", "accounts", "claude-work")
    changeCliAccounts({ provider: "claude", action: "add", name: "work", dir: work }, file, home)
    changeCliAccounts({ provider: "claude", action: "use", name: "work" }, file, home)
    expect(lstatSync(join(work, "projects")).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(work, "projects"))).toBe(join(home, ".claude", "projects"))
    // The session the chat resumes is there on the new account.
    expect(readFileSync(join(work, "projects", "-ws-a", "s1.jsonl"), "utf-8")).toBe("{}\n")
    expect(lstatSync(work).mode & 0o777).toBe(0o700)
  })

  it("a profile that has its own projects/ keeps it, and a second switch changes nothing", () => {
    const own = join(home, "claude-own")
    mkdirSync(join(own, "projects"), { recursive: true })
    expect(shareClaudeProjects(own, home)).toBe("own")
    expect(lstatSync(join(own, "projects")).isSymbolicLink()).toBe(false)
    const work = join(home, "claude-work")
    expect(shareClaudeProjects(work, home)).toBe("linked")
    expect(shareClaudeProjects(work, home)).toBe("kept")
  })

  it("a switch to a profile with its own projects/ says open chats start new sessions (#2630 review)", () => {
    const own = join(home, "claude-own")
    mkdirSync(join(own, "projects"), { recursive: true })
    changeCliAccounts({ provider: "claude", action: "add", name: "own", dir: own }, file, home)
    const notes: string[] = []
    changeCliAccounts({ provider: "claude", action: "use", name: "own" }, file, home, notes)
    expect(notes).toEqual(["own has its own projects folder: open chats start a new session there, without their earlier turns."])
    expect(readCliAccounts(file).claude!.active).toBe("own")
  })

  it("a link that cannot be made does not stop the switch (#2630 review)", () => {
    const blocked = join(home, "not-a-dir")
    writeFileSync(blocked, "a file where the folder should be")
    changeCliAccounts({ provider: "claude", action: "add", name: "blocked", dir: blocked }, file, home)
    const notes: string[] = []
    expect(() => changeCliAccounts({ provider: "claude", action: "use", name: "blocked" }, file, home, notes)).not.toThrow()
    expect(readCliAccounts(file).claude!.active).toBe("blocked")
    expect(notes[0]).toMatch(/^Could not share the chats with blocked/)
  })

  it("a session the account's folder lacks is found missing, so the run starts fresh (#2630 review)", () => {
    expect(claudeSessionInDir(join(home, ".claude"), "s1")).toBe(true)
    const own = join(home, "claude-own2")
    mkdirSync(join(own, "projects", "-ws-a"), { recursive: true })
    expect(claudeSessionInDir(own, "s1")).toBe(false)
    expect(claudeSessionInDir(join(home, "no-such"), "s1")).toBeNull()
  })

  it("the default folder and Codex profiles are not touched", () => {
    expect(shareClaudeProjects(join(home, ".claude"), home)).toBe("kept")
    const cx = join(home, "codex-alt")
    changeCliAccounts({ provider: "codex", action: "add", name: "alt", dir: cx }, file, home)
    changeCliAccounts({ provider: "codex", action: "use", name: "alt" }, file, home)
    expect(() => lstatSync(join(cx, "projects"))).toThrow()
  })
})
