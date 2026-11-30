import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { agyAccountEnv } from "../src/agents/antigravity-cli"
import { accountSignIn, startLogin, loginView, stopLogin } from "../src/agents/cli-account-login"
import { changeCliAccounts, cliAccountsView, readCliAccounts, withCliAccountEnv } from "../src/agents/cli-accounts"
import { hubAccountsHtml } from "../src/daemon/ui/pages/hub-status"

// #2348 box 1: Google accounts for agy in the #2113 picker, each with its own default.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

function scratch() {
  const home = mkdtempSync(join(tmpdir(), "agy-acct-"))
  return { home, file: join(home, ".agentx", "cli-accounts.json") }
}

describe("Antigravity accounts in the picker", () => {
  it("lists Antigravity with its default (the real HOME) and keeps its own active pick", () => {
    const { home, file } = scratch()
    changeCliAccounts({ provider: "antigravity", action: "add", name: "work" }, file, home)
    changeCliAccounts({ provider: "claude", action: "add", name: "alt" }, file, home)
    changeCliAccounts({ provider: "antigravity", action: "use", name: "work" }, file, home)
    const state = readCliAccounts(file)
    expect(state.antigravity?.active).toBe("work")
    expect(state.claude?.active).toBe("default")
    const p = cliAccountsView(state, home).find((x) => x.provider === "antigravity")!
    expect(p.label).toBe("Antigravity")
    // agy signs in from the Hub in a pseudo-terminal (#2113 D5).
    expect(p.inAppSignIn).toBe(true)
    expect(p.profiles.map((x) => [x.name, x.dir])).toEqual([["default", home], ["work", join(home, ".agentx", "accounts", "antigravity-work")]])
  })

  it("passes the picked folder as AGENTX_AGY_HOME, never as HOME, to every CLI process", () => {
    const { home, file } = scratch()
    changeCliAccounts({ provider: "antigravity", action: "add", name: "work", dir: "/acc/agy-work" }, file, home)
    changeCliAccounts({ provider: "antigravity", action: "use", name: "work" }, file, home)
    const env = withCliAccountEnv({ HOME: "/Users/me" }, [], readCliAccounts(file))
    expect(env.AGENTX_AGY_HOME).toBe("/acc/agy-work")
    expect(env.HOME).toBe("/Users/me")
  })
})

describe("agy's env for the picked account", () => {
  it("makes the folder HOME on agy's process and keeps git and ~/.config on the real home", () => {
    const env = agyAccountEnv({ HOME: "/Users/me", AGENTX_AGY_HOME: "/acc/agy-work", PATH: "/bin" })
    expect(env.HOME).toBe("/acc/agy-work")
    expect(env.GIT_CONFIG_GLOBAL).toBe("/Users/me/.gitconfig")
    expect(env.XDG_CONFIG_HOME).toBe("/Users/me/.config")
    expect(env.AGENTX_AGY_HOME).toBeUndefined()
    expect(env.PATH).toBe("/bin")
  })

  it("leaves the env as it is for the default account", () => {
    expect(agyAccountEnv({ HOME: "/Users/me" })).toEqual({ HOME: "/Users/me" })
    expect(agyAccountEnv({ HOME: "/Users/me", AGENTX_AGY_HOME: "/Users/me" })).toEqual({ HOME: "/Users/me" })
  })

  it("keeps a git or config folder the agent set itself", () => {
    const env = agyAccountEnv({ HOME: "/Users/me", AGENTX_AGY_HOME: "/acc/w", GIT_CONFIG_GLOBAL: "/own/gc", XDG_CONFIG_HOME: "/own/cfg" })
    expect(env.GIT_CONFIG_GLOBAL).toBe("/own/gc")
    expect(env.XDG_CONFIG_HOME).toBe("/own/cfg")
  })
})

describe("signed in or not, and how to sign in", () => {
  it("is signed in when agy's token file is there, without opening it", async () => {
    const { home } = scratch()
    const dir = join(home, "acct-in")
    mkdirSync(join(dir, ".gemini", "antigravity-cli"), { recursive: true })
    // Not a token: the check must not read it, so its content does not matter.
    writeFileSync(join(dir, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "x", { mode: 0o600 })
    expect(await accountSignIn("antigravity", "in", dir)).toBe("signed-in")
    expect(await accountSignIn("antigravity", "out", join(home, "acct-out"))).toBe("signed-out")
    // The default HOME keeps its sign-in in the keychain: no file says nothing.
    expect(await accountSignIn("antigravity", "default", join(home, "acct-default"), { agyKeychain: async () => false })).toBe("unknown")
    // …unless its keychain entry is there (#2113 D5): attributes only.
    expect(await accountSignIn("antigravity", "default", join(home, "acct-default2"), { agyKeychain: async () => true })).toBe("signed-in")
  })

  it("signs agy in under a pseudo-terminal: picks Google, joins the wrapped link, ends when the sign-in file appears (#2113 D5)", async () => {
    const c: any = new EventEmitter()
    c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough()
    c.written = ""; c.stdin.on("data", (d: Buffer) => { c.written += d.toString() })
    c.exitCode = null; c.signalCode = null
    c.kill = () => { c.signalCode = "SIGTERM"; c.emit("exit", null); return true }
    let ran: { cmd: string; args: string[]; env: NodeJS.ProcessEnv } | null = null, there = false
    const p = startLogin("antigravity", "work", "/acc/agy-work", { bin: () => "/bin/agy", spawn: (cmd, args, env) => { ran = { cmd, args, env }; return c }, exists: () => there, pollMs: 5, urlWaitMs: 500 })
    c.stdout.write("\x1b[2J Welcome. You are currently not signed in.\r\n Signing in... Select login method:\r\n > 1. Google OAuth\r\n")
    expect(c.written).toBe("\r")
    c.stdout.write(" Your browser should open automatically. If not:\r\n https://accounts.google.com/o/oauth2/auth?a=1&b\r\n =2&scope=x+y\r\n Zg\r\n  (1–20 of 24 lines)\r\n")
    const v = await p
    expect(ran!.cmd).toBe("/usr/bin/script")
    expect(ran!.args).toEqual(["-q", "/dev/null", "/bin/agy"])
    expect(ran!.env.HOME).toBe("/acc/agy-work")
    expect(v.url).toBe("https://accounts.google.com/o/oauth2/auth?a=1&b=2&scope=x+yZg")
    there = true
    await new Promise((r) => setTimeout(r, 30))
    expect(loginView("antigravity", "work")).toMatchObject({ state: "done" })
    expect(c.signalCode).toBe("SIGTERM")
    stopLogin("antigravity", "work")
  })

  it("agy that ends before the sign-in file appears has failed", async () => {
    const c: any = new EventEmitter()
    c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough()
    c.exitCode = null; c.signalCode = null; c.kill = () => true
    const p = startLogin("antigravity", "w2", "/acc/agy-w2", { bin: () => "/bin/agy", spawn: () => c, exists: () => false, pollMs: 1000, urlWaitMs: 50 })
    c.emit("exit", 0)
    expect(await p).toMatchObject({ state: "failed", error: "the sign-in ended before it finished" })
    stopLogin("antigravity", "w2")
  })

  it("shows the terminal line, not a Sign in button, on a signed-out Antigravity row", () => {
    const html = hubAccountsHtml([{
      provider: "antigravity", label: "Antigravity", envVar: "AGENTX_AGY_HOME", signIn: "HOME=<dir> agy, then sign in with Google",
      active: "default", inAppSignIn: false,
      profiles: [{ name: "default", dir: "/Users/me", exists: true, signIn: "unknown" }, { name: "work", dir: "/acc/w", exists: true, signIn: "signed-out" }],
    }], esc)
    expect(html).not.toContain("data-hsa-login")
    expect(html).toContain("Sign in from a terminal: <code>HOME=/acc/w agy")
  })
})
