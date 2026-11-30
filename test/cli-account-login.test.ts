import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { describe, expect, it, vi } from "vitest"
import {
  accountEnv, accountSignIn, forgetSignIn, KILL_GRACE_MS, loginUrl, loginView, loginWantsCode, sendLoginCode, startLogin, stopAllLogins, stopLogin, withSignIn,
} from "../src/agents/cli-account-login"
import { cliAccountsView } from "../src/agents/cli-accounts"
import { hubAccountsHtml, hubAccountsLoginRunning, hubAccountsTyping } from "../src/daemon/ui/pages/hub-status"

// #2113 A2 (signed in or not, per account folder) and A3 (Add account runs the CLI's sign-in).

/** A stand-in for the CLI's login process. */
function fakeChild() {
  const c: any = new EventEmitter()
  c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough()
  c.written = ""
  c.stdin.on("data", (d: Buffer) => { c.written += d.toString() })
  c.kill = () => { c.emit("exit", null); return true }
  return c
}

describe("the env a CLI runs with for an account", () => {
  it("sets the folder for an added account, and unsets it for default", () => {
    const base = { CLAUDE_CONFIG_DIR: "/parent", CLAUDECODE: "1", ANTHROPIC_API_KEY: "sk-x", PATH: "/bin" }
    const added = accountEnv("claude", "work", "/acc/work", base)
    expect(added.CLAUDE_CONFIG_DIR).toBe("/acc/work")
    expect(added.CLAUDECODE).toBeUndefined()
    expect(added.ANTHROPIC_API_KEY).toBeUndefined()
    expect(accountEnv("claude", "default", "/home/x/.claude", base).CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(accountEnv("codex", "alt", "/acc/codex", {}).CODEX_HOME).toBe("/acc/codex")
  })
  it("drops CLAUDE_CODE_OAUTH_TOKEN, which would sign in every folder (#2629 review S2)", () => {
    expect(accountEnv("claude", "work", "/acc/work", { CLAUDE_CODE_OAUTH_TOKEN: "t" }).CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })
})

describe("signed in or not (A2)", () => {
  it("asks `claude auth status` with the folder set, and keeps the answer 5 minutes", async () => {
    let calls = 0, seen: string | undefined, t = 1_000_000
    const deps = { now: () => t, bin: () => "/bin/claude", run: async (_b: string, args: string[], env: NodeJS.ProcessEnv) => { calls++; seen = env.CLAUDE_CONFIG_DIR; expect(args).toEqual(["auth", "status"]); return '{"loggedIn": false}' } }
    expect(await accountSignIn("claude", "work", "/a2/work", deps)).toBe("signed-out")
    expect(seen).toBe("/a2/work")
    t += 4 * 60_000
    expect(await accountSignIn("claude", "work", "/a2/work", deps)).toBe("signed-out")
    expect(calls).toBe(1)
    t += 2 * 60_000
    deps.run = async () => { calls++; return '{"loggedIn": true}' }
    expect(await accountSignIn("claude", "work", "/a2/work", deps)).toBe("signed-in")
    expect(calls).toBe(2)
  })
  it("is unknown when the CLI is missing or prints something else", async () => {
    expect(await accountSignIn("claude", "x", "/a2/none", { bin: () => null })).toBe("unknown")
    expect(await accountSignIn("claude", "y", "/a2/odd", { bin: () => "/bin/claude", run: async () => "not json" })).toBe("unknown")
  })
  it("reads Codex from its folder", async () => {
    expect(await accountSignIn("codex", "alt", "/a2/codex", { codexLogin: async () => "signed-in", bin: () => "/bin/codex", codexWho: async () => null })).toBe("signed-in")
  })
  it("the picker's view carries each row's state; a missing folder is signed out", async () => {
    forgetSignIn("claude", "/home/x/.claude")
    const view = cliAccountsView({ claude: { profiles: [{ name: "gone", dir: "/a2/no-such-folder" }], active: "default" } }, "/home/x")
    const v = await withSignIn(view, { bin: () => "/bin/claude", run: async () => '{"loggedIn": true}', codexLogin: async () => "unknown", codexWho: async () => null, agyKeychain: async () => false })
    const rows = v.find((p) => p.provider === "claude")!.profiles
    expect(rows.find((r) => r.name === "gone")!.signIn).toBe("signed-out")
    expect(JSON.stringify(v)).not.toMatch(/token|secret/i)
  })
})

describe("Add account runs the CLI's sign-in (A3)", () => {
  it("finds the link and the code prompt in the CLI's output", () => {
    const out = "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?a=1&b=2\nPaste code here if prompted > "
    expect(loginUrl(out)).toBe("https://claude.ai/oauth/authorize?a=1&b=2")
    expect(loginWantsCode(out)).toBe(true)
    expect(loginWantsCode("Starting local login server")).toBe(false)
  })
  it("runs `claude auth login` in the account's folder, returns the link, passes the code, and ends signed in", async () => {
    const child = fakeChild()
    let ran: { args: string[]; env: NodeJS.ProcessEnv } | null = null
    const p = startLogin("claude", "second", "/acc/second", { bin: () => "/bin/claude", spawn: (_b, args, env) => { ran = { args, env }; return child } })
    child.stdout.write("Opening browser to sign in…\nvisit:\nhttps://claude.ai/oauth/authorize?x=1\nPaste code here if prompted > ")
    const v = await p
    expect(ran!.args).toEqual(["auth", "login", "--claudeai"])
    expect(ran!.env.CLAUDE_CONFIG_DIR).toBe("/acc/second")
    expect(v).toMatchObject({ state: "running", url: "https://claude.ai/oauth/authorize?x=1", wantsCode: true })
    sendLoginCode("claude", "second", "  abc#def  ")
    expect(child.written).toBe("abc#def\n")
    expect(() => sendLoginCode("claude", "second", "a\nb")).toThrow(/one line/)
    child.emit("exit", 0)
    expect(loginView("claude", "second")).toMatchObject({ state: "done", wantsCode: false })
    expect(() => sendLoginCode("claude", "second", "x")).toThrow(/no sign-in is running/)
    const h = hubAccountsHtml([{ provider: "claude", label: "Claude Code", envVar: "CLAUDE_CONFIG_DIR", signIn: "", active: "default", profiles: [{ name: "second", dir: "/acc/second", exists: true, signIn: "signed-in", login: loginView("claude", "second") }] }], (s) => s)
    expect(h).toContain("Signed in. Pick second")
    stopLogin("claude", "second")
    expect(loginView("claude", "second")).toBeNull()
  })
  it("a running sign-in shows the link, the code box and Cancel, and keeps the picker reading", () => {
    const view = [{ provider: "claude", label: "Claude Code", envVar: "CLAUDE_CONFIG_DIR", signIn: "", active: "default",
      profiles: [
        { name: "default", dir: "/h/.claude", exists: true, signIn: "signed-in" as const, login: null },
        { name: "second", dir: "/acc/second", exists: true, signIn: "signed-out" as const, login: { state: "running" as const, url: "https://claude.ai/oauth/authorize?x=1", wantsCode: true } },
      ] }]
    const h = hubAccountsHtml(view, (s) => s)
    expect(h).toContain('href="https://claude.ai/oauth/authorize?x=1"')
    expect(h).toContain("data-hsa-code")
    expect(h).toContain("data-hsa-cancel")
    expect(h).not.toContain('data-hsa-login data-hsa-p="claude" data-name="second"')
    expect(hubAccountsLoginRunning(view)).toBe(true)
  })
  it("a signed-out row has Sign in; Add account asks no name or folder (#2113 D1)", () => {
    const view = [{ provider: "codex", label: "Codex", envVar: "CODEX_HOME", signIn: "", active: "default",
      profiles: [{ name: "alt", dir: "/acc/alt", exists: true, signIn: "signed-out" as const }] }]
    const h = hubAccountsHtml(view, (s) => s)
    expect(h).toContain("Signed out")
    expect(h).toContain('data-hsa-login data-hsa-p="codex" data-name="alt">Sign in')
    expect(h).toContain('data-hsa-new="codex"')
    expect(h).not.toMatch(/<input[^>]*name="(name|dir)"/)
  })
  it("fails in words when the CLI is not installed or ends badly", async () => {
    expect(await startLogin("codex", "alt", "/acc/alt", { bin: () => null })).toMatchObject({ state: "failed", error: "codex is not installed on this computer" })
    const child = fakeChild()
    const p = startLogin("codex", "bad", "/acc/bad", { bin: () => "/bin/codex", spawn: () => child, urlWaitMs: 50 })
    child.emit("exit", 1)
    expect(await p).toMatchObject({ state: "failed", error: "the sign-in command ended with code 1" })
  })
  it("a code written after the CLI ended does not throw (#2629 review S1)", async () => {
    const child = fakeChild()
    const p = startLogin("claude", "late", "/acc/late", { bin: () => "/bin/claude", spawn: () => child, urlWaitMs: 10 })
    child.stdout.write("https://claude.ai/oauth/authorize?l=1\nPaste code here > ")
    await p
    expect(() => child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))).not.toThrow()
    stopLogin("claude", "late")
  })
  it("stop sends SIGTERM, then SIGKILL after the grace time; the daemon stop ends them all (#2629 review S3, S4)", async () => {
    vi.useFakeTimers()
    try {
      const sent: string[] = []
      const stubborn: any = fakeChild()
      stubborn.kill = (sig: string) => { sent.push(sig); if (sig === "SIGKILL") stubborn.emit("exit", null, "SIGKILL"); return true }
      void startLogin("claude", "stuck", "/acc/stuck", { bin: () => "/bin/claude", spawn: () => stubborn, urlWaitMs: 10 })
      stopAllLogins()
      expect(sent).toEqual(["SIGTERM"])
      expect(loginView("claude", "stuck")).toBeNull()
      vi.advanceTimersByTime(KILL_GRACE_MS)
      expect(sent).toEqual(["SIGTERM", "SIGKILL"])
    } finally { vi.useRealTimers() }
  })
  it("allows one Codex sign-in at a time, it uses a fixed port (#2629 review S6)", async () => {
    const a = fakeChild()
    const p = startLogin("codex", "one", "/acc/one", { bin: () => "/bin/codex", spawn: () => a, urlWaitMs: 10 })
    a.stdout.write("https://auth.openai.com/oauth/authorize?c=1\n")
    await p
    expect(await startLogin("codex", "two", "/acc/two", { bin: () => "/bin/codex", spawn: () => fakeChild(), urlWaitMs: 10 }))
      .toMatchObject({ state: "failed", error: "a Codex sign-in for one is already running; finish or cancel it first" })
    stopLogin("codex", "one")
  })
})

describe("the picker's 3 s read does not wipe what the owner types (#2629 review B1)", () => {
  const input = (type: string, value = "") => ({ tagName: "INPUT", type, value })
  const pop = (inside: unknown[], typed: Array<{ value?: string }>) => ({ contains: (n: unknown) => inside.includes(n), querySelectorAll: () => typed })
  it("holds while focus is in the code box or a box has text, not on a radio or when empty", () => {
    const code = input("text")
    expect(hubAccountsTyping(pop([code], [code]), code)).toBe(true)
    expect(hubAccountsTyping(pop([], [input("text", "abc#def")]), null)).toBe(true)
    const radio = input("radio")
    expect(hubAccountsTyping(pop([radio], [input("text")]), radio)).toBe(false)
    expect(hubAccountsTyping(pop([], [input("text")]), input("text"))).toBe(false)
  })
})
