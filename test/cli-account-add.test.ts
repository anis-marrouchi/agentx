import { EventEmitter } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pendingLogin, sendLoginCode, stopLogin, withSignIn } from "../src/agents/cli-account-login"
import { startNewAccount } from "../src/agents/cli-account-add"
import { accountNameFor, addSignedInAccount, cliAccountsView, readCliAccounts } from "../src/agents/cli-accounts"
import { claudeWho, codexWho, readCodexAccount } from "../src/agents/cli-account-who"
import { hubAccountDialogHtml, hubAccountsHtml, hubAccountsLoginRunning } from "../src/daemon/ui/pages/hub-status"

// #2113 D1–D4: Add account signs in first and keeps the account only then,
// named after its login email; the rows show the email, the account in use
// is marked, folders wait behind Details.

const EMAIL = "sam.rivers@example.test"

function fakeChild() {
  const c: any = new EventEmitter()
  c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough()
  c.written = ""
  c.stdin.on("data", (d: Buffer) => { c.written += d.toString() })
  c.exitCode = null; c.signalCode = null; c.kills = 0
  c.kill = (sig: string) => { c.kills++; if (c.exitCode == null && c.signalCode == null) { c.signalCode = sig; c.emit("exit", null, sig) } return true }
  return c
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

let home: string, file: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "acct-add-")); file = join(home, ".agentx", "cli-accounts.json") })
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe("the name AgentX gives a new account", () => {
  it("is the email's part before @, -2 when taken, the vendor's name without an email", () => {
    expect(accountNameFor("claude", EMAIL, [])).toBe("sam-rivers")
    expect(accountNameFor("claude", EMAIL, ["sam-rivers"])).toBe("sam-rivers-2")
    expect(accountNameFor("claude", "default@x.test", [])).toBe("default-2")
    expect(accountNameFor("antigravity", undefined, [])).toBe("antigravity-2")
    expect(accountNameFor("antigravity", undefined, ["antigravity-2"])).toBe("antigravity-3")
  })
  it("is written with its email, and a folder is not added twice", () => {
    expect(addSignedInAccount("claude", "/acc/x", EMAIL, file)).toBe("sam-rivers")
    expect(addSignedInAccount("claude", "/acc/x", EMAIL, file)).toBe("sam-rivers")
    expect(readCliAccounts(file).claude?.profiles).toEqual([{ name: "sam-rivers", dir: "/acc/x", email: EMAIL }])
  })
  it("drops an email that is not one when the file is read", () => {
    addSignedInAccount("codex", "/acc/y", "not an email", file)
    expect(readCliAccounts(file).codex?.profiles[0]).toEqual({ name: "codex-2", dir: "/acc/y" })
  })
})

describe("Add account signs in first (D1, D2)", () => {
  const claudeStatus = (out: string) => ({ bin: () => "/bin/claude", run: async () => out })

  it("keeps the account only after the sign-in worked, named after its email", async () => {
    const child = fakeChild()
    const v = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => child, urlWaitMs: 20,
      status: claudeStatus(JSON.stringify({ loggedIn: true, email: EMAIL, subscriptionType: "max", orgId: "org-secret" })) })
    expect(v).toMatchObject({ state: "running", pending: true })
    expect(v.name).toMatch(/^new-[0-9a-f]{6}$/)
    const dir = join(home, ".agentx", "accounts", "claude-" + v.name)
    expect(existsSync(dir)).toBe(true)
    // Nothing is written while it runs.
    expect(readCliAccounts(file).claude).toBeUndefined()
    child.stdout.write("https://claude.ai/oauth/authorize?z=1\nPaste code here > ")
    sendLoginCode("claude", v.name, "abc")
    expect(child.written).toBe("abc\n")
    child.exitCode = 0; child.emit("exit", 0)
    await tick()
    expect(pendingLogin("claude")).toMatchObject({ state: "done", added: "sam-rivers", email: EMAIL })
    expect(readCliAccounts(file).claude?.profiles).toEqual([{ name: "sam-rivers", dir, email: EMAIL }])
    expect(readFileSync(file, "utf8")).not.toContain("org-secret")
    stopLogin("claude", v.name)
    // A done account stays when its pop-up is gone.
    expect(existsSync(dir)).toBe(true)
  })

  it("a failed, cancelled or unconfirmed sign-in leaves no account and no folder", async () => {
    const a = fakeChild()
    const va = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => a, urlWaitMs: 5 })
    const dirA = join(home, ".agentx", "accounts", "claude-" + va.name)
    a.exitCode = 1; a.emit("exit", 1)
    expect(pendingLogin("claude")).toMatchObject({ state: "failed" })
    expect(existsSync(dirA)).toBe(false)

    const b = fakeChild()
    const vb = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => b, urlWaitMs: 5 })
    const dirB = join(home, ".agentx", "accounts", "claude-" + vb.name)
    stopLogin("claude", vb.name)
    expect(b.kills).toBe(1)
    expect(existsSync(dirB)).toBe(false)

    const c = fakeChild()
    const vc = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => c, urlWaitMs: 5, status: claudeStatus('{"loggedIn": false}') })
    const dirC = join(home, ".agentx", "accounts", "claude-" + vc.name)
    c.exitCode = 0; c.emit("exit", 0)
    await tick()
    expect(pendingLogin("claude")).toMatchObject({ state: "failed", error: "Claude Code did not report a sign-in" })
    expect(existsSync(dirC)).toBe(false)
    expect(readCliAccounts(file).claude).toBeUndefined()
    stopLogin("claude", vc.name)
  })

  it("a second Add account replaces the first, whose folder goes", async () => {
    const a = fakeChild(), b = fakeChild()
    const va = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => a, urlWaitMs: 5 })
    const vb = await startNewAccount("claude", { home, file, bin: () => "/bin/claude", spawn: () => b, urlWaitMs: 5 })
    expect(existsSync(join(home, ".agentx", "accounts", "claude-" + va.name))).toBe(false)
    expect(pendingLogin("claude")?.name).toBe(vb.name)
    stopLogin("claude", vb.name)
  })
})

describe("who an account is signed in as, without the token", () => {
  it("keeps only the email and plan of `claude auth status`", () => {
    expect(claudeWho(JSON.stringify({ loggedIn: true, email: EMAIL, subscriptionType: "max", orgId: "o", orgName: "n" }))).toEqual({ email: EMAIL, plan: "max" })
    expect(claudeWho('{"loggedIn": false, "email": "x@y.z"}')).toEqual({})
    expect(claudeWho("nope")).toEqual({})
  })
  it("keeps only the email and plan of Codex account/read", () => {
    expect(codexWho({ account: { type: "chatgpt", email: EMAIL, planType: "plus" }, userId: "u-1", workspaceRouting: { chatgptAccountId: "a" } })).toEqual({ email: EMAIL, plan: "plus" })
    expect(codexWho({ account: null })).toBeNull()
  })
  it("the rows show the email from the CLI; the plan when it says", async () => {
    const view = cliAccountsView({ claude: { profiles: [], active: "default" } }, home)
    const v = await withSignIn(view.map((p) => ({ ...p, profiles: p.profiles.map((x) => ({ ...x, dir: join(home, p.provider), exists: p.provider === "claude" })) })), {
      bin: () => "/bin/claude", run: async () => JSON.stringify({ loggedIn: true, email: EMAIL, subscriptionType: "pro" }), codexWho: async () => null, agyKeychain: async () => false,
    })
    expect(v.find((p) => p.provider === "claude")!.profiles[0]).toMatchObject({ name: "default", signIn: "signed-in", email: EMAIL, plan: "pro" })
  })
})

describe("codex app-server always ends (condition 3)", () => {
  const env = { CODEX_HOME: "/acc/codex" }
  it("on its answer: asks account/read without a token refresh, then stops it", async () => {
    const c = fakeChild()
    const p = readCodexAccount("/bin/codex", env, { spawn: (_b, args) => { expect(args).toEqual(["app-server"]); return c } })
    const sent = c.written.trim().split("\n").map((l: string) => JSON.parse(l))
    expect(sent.find((m: any) => m.id === 2)).toEqual({ id: 2, method: "account/read", params: { refreshToken: false } })
    expect(JSON.stringify(sent)).not.toContain("getAuthStatus")
    c.stdout.write('{"id":1,"result":{}}\n{"method":"account/updated","params":{}}\n{"id":2,"result":{"account":{"type":"chatgpt","email":"' + EMAIL + '","planType":"plus"}}}\n')
    expect(await p).toEqual({ email: EMAIL, plan: "plus" })
    expect(c.kills).toBe(1)
  })
  it("on a timeout", async () => {
    const c = fakeChild()
    expect(await readCodexAccount("/bin/codex", env, { spawn: () => c, timeoutMs: 10 })).toBeNull()
    expect(c.kills).toBe(1)
  })
  it("on an error answer, a spawn error, or its own exit", async () => {
    const a = fakeChild()
    const pa = readCodexAccount("/bin/codex", env, { spawn: () => a })
    a.stdout.write('{"id":2,"error":{"message":"no"}}\n')
    expect(await pa).toBeNull()
    expect(a.kills).toBe(1)
    const b = fakeChild()
    const pb = readCodexAccount("/bin/codex", env, { spawn: () => b })
    b.emit("error", new Error("ENOENT"))
    expect(await pb).toBeNull()
    expect(b.kills).toBe(1)
    const c = fakeChild()
    const pc = readCodexAccount("/bin/codex", env, { spawn: () => c })
    c.exitCode = 1; c.emit("exit", 1)
    expect(await pc).toBeNull()
    expect(await readCodexAccount("/bin/codex", env, { spawn: () => { throw new Error("no") } })).toBeNull()
  })
})

describe("the picker and the pop-up (D1, D3, D4)", () => {
  const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  const view = [{ provider: "claude", label: "Claude Code", envVar: "CLAUDE_CONFIG_DIR", signIn: "", active: "sam-rivers", inAppSignIn: true,
    profiles: [
      { name: "default", dir: "/h/.claude", exists: true, signIn: "signed-in" as const, email: "lee.park@example.test", plan: "max" },
      { name: "sam-rivers", dir: "/h/.agentx/accounts/claude-new-abc123", exists: true, signIn: "signed-in" as const, email: EMAIL },
    ] }]

  it("lists the account in use first, marked, each row by its email, one click to switch", () => {
    const h = hubAccountsHtml(view, esc, { check: "<svg data-i=check></svg>" })
    expect(h.indexOf(EMAIL)).toBeLessThan(h.indexOf("lee.park@example.test"))
    expect(h).toMatch(/data-name="sam-rivers" aria-pressed="true" aria-current="true"[^>]*><span class="hsa__mark"><svg data-i=check>/)
    expect(h).toContain('data-name="default" aria-pressed="false"')
    expect(h).toContain("In use")
    expect(h).toContain("Max")
  })
  it("keeps folders and the variable behind a closed Details, and asks no name or folder", () => {
    const h = hubAccountsHtml(view, esc)
    const [rows, details] = h.split('<details class="hsa__det">')
    expect(rows).not.toContain("/h/.claude")
    expect(rows).not.toContain("CLAUDE_CONFIG_DIR")
    expect(details).toContain("/h/.agentx/accounts/claude-new-abc123")
    expect(details).toContain("CLAUDE_CONFIG_DIR")
    expect(h).not.toContain("<details open")
    expect(h).not.toMatch(/<input[^>]*name="(name|dir)"/)
    expect(h).toContain('data-hsa-new="claude"')
  })
  it("the pop-up: opening, the link as the one primary action, the code box, Cancel, failed with Try again", () => {
    const p = { provider: "claude", label: "Claude Code" }
    expect(hubAccountDialogHtml(p, null, esc)).toContain("Opening the sign-in…")
    const run = hubAccountDialogHtml(p, { name: "new-abc123", state: "running", url: "https://claude.ai/oauth/authorize?x=1", wantsCode: true, pending: true }, esc)
    expect(run).toContain("Sign in to Claude Code")
    expect(run.match(/ax-btn--primary/g)).toHaveLength(1)
    expect(run).toContain('class="ax-btn ax-btn--primary" href="https://claude.ai/oauth/authorize?x=1"')
    expect(run).toContain('data-hsa-code data-hsa-p="claude" data-name="new-abc123"')
    expect(run).toContain("data-hsa-dlg-cancel")
    const term = hubAccountDialogHtml({ provider: "antigravity", label: "Antigravity" }, { name: "new-1", state: "running", wantsCode: false, terminal: "HOME=/acc/a agy, then sign in with Google" }, esc)
    expect(term).toContain("<code>HOME=/acc/a agy, then sign in with Google</code>")
    const bad = hubAccountDialogHtml(p, { name: "new-abc123", state: "failed", wantsCode: false, error: "cancelled" }, esc)
    expect(bad).toContain("Not signed in: cancelled.")
    expect(bad).toContain('data-hsa-new="claude">Try again')
    expect(hubAccountsLoginRunning([{ ...view[0], adding: { name: "new-abc123", state: "running", wantsCode: false } }])).toBe(true)
  })
})
