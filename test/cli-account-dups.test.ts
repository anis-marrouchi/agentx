import { EventEmitter } from "node:events"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pendingLogin, stopLogin } from "../src/agents/cli-account-login"
import { accountEmailRows, startNewAccount } from "../src/agents/cli-account-add"
import { addSignedInAccount, mergeDuplicateAccounts, readCliAccounts, removeAccountDir } from "../src/agents/cli-accounts"
import { hubAccountDialogHtml, hubAccountLabel, hubAccountsText } from "../src/daemon/ui/pages/hub-status"
import { hubEnginePopHtml, hubUseWithEmails } from "../src/daemon/ui/pages/hub-status-usage"

// #2113 D7–D9 (Anis, 11-30): the owner sees each account by its login email,
// a second sign-in with a login already listed adds no row, and rows that are
// one login already are merged into one.

const EMAIL = "sam.rivers@example.test"
const OTHER = "lee.park@example.test"

function fakeChild() {
  const c: any = new EventEmitter()
  c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough()
  c.exitCode = null; c.signalCode = null
  c.kill = (sig: string) => { if (c.exitCode == null && c.signalCode == null) { c.signalCode = sig; c.emit("exit", null, sig) } return true }
  return c
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

let home: string, file: string
const acct = (name: string) => join(home, ".agentx", "accounts", name)
const write = (state: unknown) => { mkdirSync(join(home, ".agentx"), { recursive: true }); writeFileSync(file, JSON.stringify(state)) }
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "acct-dup-")); file = join(home, ".agentx", "cli-accounts.json") })
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe("D8: a login already listed adds no row", () => {
  it("matches a row's kept email, without case", () => {
    write({ codex: { profiles: [{ name: "codex-2", dir: "/acc/a", email: EMAIL }], active: "default" } })
    expect(addSignedInAccount("codex", "/acc/b", EMAIL.toUpperCase(), file)).toEqual({ name: "codex-2", already: true })
    expect(readCliAccounts(file).codex?.profiles).toHaveLength(1)
  })
  it("matches the default row by the email its CLI reports now", () => {
    expect(addSignedInAccount("codex", "/acc/b", EMAIL, file, [{ provider: "codex", name: "default", email: EMAIL }])).toEqual({ name: "default", already: true })
    expect(addSignedInAccount("codex", "/acc/b", EMAIL, file, [{ provider: "claude", name: "default", email: EMAIL }])).toEqual({ name: "codex-2" })
  })

  // The status command answers per folder: the default (no variable set) is OTHER unless `defaultEmail` is given.
  const status = (byDir: (dir: string | undefined) => string) => ({
    bin: () => "/bin/claude", run: async (_b: string, _a: string[], env: NodeJS.ProcessEnv) => JSON.stringify({ loggedIn: true, email: byDir(env.CLAUDE_CONFIG_DIR) }),
  })

  it("signing in again as an account listed: says so, puts it in use, removes the new folder", async () => {
    mkdirSync(acct("claude-new-aaaaaa"), { recursive: true })
    write({ claude: { profiles: [{ name: "claude-2", dir: acct("claude-new-aaaaaa"), email: EMAIL }], active: "default" } })
    const child = fakeChild()
    const v = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => child, urlWaitMs: 5, status: status((d) => d ? EMAIL : OTHER) })
    const dir = acct("claude-" + v.name)
    expect(existsSync(dir)).toBe(true)
    child.exitCode = 0; child.emit("exit", 0)
    await tick()
    expect(pendingLogin("claude")).toMatchObject({ state: "done", added: "claude-2", email: EMAIL, already: true })
    const s = readCliAccounts(file).claude!
    expect(s.profiles.map((x) => x.name)).toEqual(["claude-2"])
    expect(s.active).toBe("claude-2")
    expect(existsSync(dir)).toBe(false)
    expect(existsSync(acct("claude-new-aaaaaa"))).toBe(true)
    stopLogin("claude", v.name)
  })

  it("signing in as the CLI's own (default) account: no row, default in use", async () => {
    mkdirSync(join(home, ".claude"), { recursive: true })
    mkdirSync(acct("claude-new-bbbbbb"), { recursive: true })
    write({ claude: { profiles: [{ name: "claude-2", dir: acct("claude-new-bbbbbb"), email: OTHER }], active: "claude-2" } })
    const child = fakeChild()
    const v = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => child, urlWaitMs: 5,
      status: status((d) => d === acct("claude-new-bbbbbb") ? OTHER : EMAIL) })
    child.exitCode = 0; child.emit("exit", 0)
    await tick()
    expect(pendingLogin("claude")).toMatchObject({ state: "done", added: "default", already: true })
    expect(readCliAccounts(file).claude).toMatchObject({ active: "default", profiles: [{ name: "claude-2" }] })
    expect(existsSync(acct("claude-" + v.name))).toBe(false)
    stopLogin("claude", v.name)
  })

  it("a new login is still added as before", async () => {
    const child = fakeChild()
    const v = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => child, urlWaitMs: 5, status: status((d) => d ? EMAIL : OTHER) })
    child.exitCode = 0; child.emit("exit", 0)
    await tick()
    expect(pendingLogin("claude")).toMatchObject({ state: "done", added: "claude-2", email: EMAIL })
    expect(pendingLogin("claude")?.already).toBeUndefined()
    stopLogin("claude", v.name)
  })
})

describe("D9: rows that are one login are merged", () => {
  it("keeps the default, else the row in use; drops the others and their folders", () => {
    for (const n of ["codex-new-2", "codex-new-3", "codex-new-4"]) mkdirSync(acct(n), { recursive: true })
    write({ codex: { active: "codex-4", profiles: [
      { name: "codex-2", dir: acct("codex-new-2") }, { name: "codex-3", dir: acct("codex-new-3"), email: OTHER }, { name: "codex-4", dir: acct("codex-new-4") },
    ] } })
    const merged = mergeDuplicateAccounts([
      { provider: "codex", name: "default", email: EMAIL }, { provider: "codex", name: "codex-2", email: EMAIL },
      { provider: "codex", name: "codex-3", email: OTHER }, { provider: "codex", name: "codex-4", email: OTHER.toUpperCase() },
    ], file, home)
    expect(merged).toEqual(["codex-2 into default", "codex-3 into codex-4"])
    expect(readCliAccounts(file).codex).toMatchObject({ active: "codex-4", profiles: [{ name: "codex-4" }] })
    expect(existsSync(acct("codex-new-2"))).toBe(false)
    expect(existsSync(acct("codex-new-3"))).toBe(false)
    expect(existsSync(acct("codex-new-4"))).toBe(true)
  })
  it("a merged row that was in use hands it to the default", () => {
    write({ codex: { active: "codex-2", profiles: [{ name: "codex-2", dir: acct("codex-new-2") }] } })
    expect(mergeDuplicateAccounts([{ provider: "codex", name: "default", email: EMAIL }, { provider: "codex", name: "codex-2", email: EMAIL }], file, home)).toEqual(["codex-2 into default"])
    expect(readCliAccounts(file).codex).toEqual({ active: "default", profiles: [] })
  })
  it("no duplicates: nothing written; rows without an email are never merged", () => {
    write({ codex: { active: "default", profiles: [{ name: "codex-2", dir: "/acc/a" }, { name: "codex-3", dir: "/acc/b" }] } })
    const before = readFileSync(file, "utf8")
    expect(mergeDuplicateAccounts([{ provider: "codex", name: "default", email: EMAIL }, { provider: "codex", name: "codex-2" }, { provider: "codex", name: "codex-3" }], file, home)).toEqual([])
    expect(readFileSync(file, "utf8")).toBe(before)
  })
  it("takes emails only from signed-in rows", () => {
    expect(accountEmailRows([{ provider: "codex", profiles: [
      { name: "default", signIn: "signed-in", email: EMAIL }, { name: "codex-2", signIn: "signed-out", email: EMAIL }, { name: "codex-3", signIn: "signed-in" },
    ] }])).toEqual([{ provider: "codex", name: "default", email: EMAIL }])
  })
})

describe("only folders AgentX made are removed", () => {
  it("keeps a folder outside ~/.agentx/accounts and a Claude folder with its own chats", () => {
    const mine = join(home, "my-claude")
    mkdirSync(mine)
    expect(removeAccountDir(mine, home)).toBe(false)
    expect(existsSync(mine)).toBe(true)
    mkdirSync(join(acct("claude-own"), "projects"), { recursive: true })
    expect(removeAccountDir(acct("claude-own"), home)).toBe(false)
    expect(existsSync(acct("claude-own"))).toBe(true)
    expect(removeAccountDir(join(home, ".agentx", "accounts"), home)).toBe(false)
  })
  it("keeps a Codex folder with chats in sessions/, removes one whose sessions/ is empty (B1)", () => {
    mkdirSync(join(acct("codex-3"), "sessions", "2026", "11", "30"), { recursive: true })
    writeFileSync(join(acct("codex-3"), "sessions", "2026", "11", "30", "rollout.jsonl"), "{}")
    expect(removeAccountDir(acct("codex-3"), home)).toBe(false)
    expect(existsSync(join(acct("codex-3"), "sessions", "2026", "11", "30", "rollout.jsonl"))).toBe(true)
    mkdirSync(join(acct("codex-4"), "sessions"), { recursive: true })
    expect(removeAccountDir(acct("codex-4"), home)).toBe(true)
    expect(existsSync(acct("codex-4"))).toBe(false)
  })
  it("removes a linked projects/ as a link: the shared chats stay", () => {
    const shared = join(home, ".claude", "projects")
    mkdirSync(join(shared, "-w"), { recursive: true })
    writeFileSync(join(shared, "-w", "s.jsonl"), "{}")
    mkdirSync(acct("claude-dup"), { recursive: true })
    symlinkSync(shared, join(acct("claude-dup"), "projects"), "dir")
    expect(lstatSync(join(acct("claude-dup"), "projects")).isSymbolicLink()).toBe(true)
    expect(removeAccountDir(acct("claude-dup"), home)).toBe(true)
    expect(existsSync(acct("claude-dup"))).toBe(false)
    expect(existsSync(join(shared, "-w", "s.jsonl"))).toBe(true)
  })
})

describe("D7: the owner sees emails, not codex-2", () => {
  const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  const view = [{ provider: "codex", label: "Codex", envVar: "CODEX_HOME", signIn: "", active: "codex-2",
    profiles: [{ name: "default", dir: "/h/.codex", exists: true, email: OTHER }, { name: "codex-2", dir: "/a", exists: true, email: EMAIL }, { name: "codex-3", dir: "/b", exists: true }] }]

  it("the bar's Accounts tip and the label fall back to the name only with no email", () => {
    expect(hubAccountsText(view)).toBe("Codex: " + EMAIL)
    expect(hubAccountLabel(view, "codex", "codex-3")).toBe("codex-3")
    expect(hubAccountLabel(null, "codex", "codex-2")).toBe("codex-2")
  })
  it("the usage drop-down titles each account section by its email", () => {
    const use = { engine: "codex-cli", rows: [], readAt: null, source: "session", accounts: [
      { name: "default", active: false, rows: [], readAt: null, source: "session" }, { name: "codex-2", active: true, rows: [], readAt: null, source: "session" },
    ] }
    const labelled = hubUseWithEmails("codex-cli", use, (p, n) => hubAccountLabel(view, p, n))!
    expect(labelled.accounts!.map((a) => a.label)).toEqual([OTHER, EMAIL])
    const h = hubEnginePopHtml("codex-cli", labelled, [], [], Date.now(), esc, () => "", false)
    expect(h).toContain("<b>" + EMAIL + "</b>")
    expect(h).toContain("<b>" + OTHER + "</b>")
    expect(h).not.toContain("<b>codex-2</b>")
    // Not the owner (no accounts list): the names stay; an engine with no accounts is left as it is.
    expect(hubEnginePopHtml("codex-cli", hubUseWithEmails("codex-cli", use, (_p, n) => hubAccountLabel(null, "codex", n)), [], [], Date.now(), esc, () => "", false)).toContain("<b>codex-2</b>")
    expect(hubUseWithEmails("gemini-cli", use, () => "x")).toBe(use)
  })
  it("the pop-up says an account is already connected", () => {
    const h = hubAccountDialogHtml({ provider: "codex", label: "Codex" }, { name: "new-1", state: "done", wantsCode: false, added: "codex-2", email: EMAIL, already: true }, (s) => s)
    expect(h).toContain(EMAIL + " is already connected.")
  })
})
