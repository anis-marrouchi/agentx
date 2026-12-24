import { spawnSync } from "node:child_process"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { agyAccountEnv } from "../src/agents/antigravity-cli"
import { accountSignIn, startLogin, loginView, stopLogin } from "../src/agents/cli-account-login"
import { changeCliAccounts, cliAccountsView, readCliAccounts, withCliAccountEnv } from "../src/agents/cli-accounts"
import { hubAccountsHtml } from "../src/daemon/ui/pages/hub-status"
import { PTY_HELPER, ptyCommand } from "../src/native/pty"
import { findBinary } from "../src/voice/transcribe"

async function waitFor(ok: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 50))
  }
}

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
    const p = startLogin("antigravity", "work", "/acc/agy-work", { bin: () => "/bin/agy", ptyCommand: (b) => ptyCommand(b, [], () => "/py/python3"), spawn: (cmd, args, env) => { ran = { cmd, args, env }; return c }, exists: () => there, pollMs: 5, urlWaitMs: 500 })
    c.stdout.write("\x1b[2J Welcome. You are currently not signed in.\r\n Signing in... Select login method:\r\n > 1. Google OAuth\r\n")
    expect(c.written).toBe("\r")
    c.stdout.write(" Your browser should open automatically. If not:\r\n https://accounts.google.com/o/oauth2/auth?a=1&b\r\n =2&scope=x+y\r\n Zg\r\n  (1–20 of 24 lines)\r\n")
    const v = await p
    expect(ran!.cmd).toBe("/py/python3")
    expect(ran!.args).toEqual(["-c", PTY_HELPER, "/bin/agy"])
    expect(ran!.env.HOME).toBe("/acc/agy-work")
    expect(v.url).toBe("https://accounts.google.com/o/oauth2/auth?a=1&b=2&scope=x+yZg")
    there = true
    await new Promise((r) => setTimeout(r, 30))
    expect(loginView("antigravity", "work")).toMatchObject({ state: "done" })
    expect(c.signalCode).toBe("SIGTERM")
    stopLogin("antigravity", "work")
  })

  // #2749 review B1: a real spawn with Node's pipes, as the daemon does. The
  // stand-in agy refuses to run without a terminal, prints the menu, reads
  // Enter, prints the link and then waits like agy, with a child of its own.
  const hasPy = process.platform !== "win32" && !!findBinary("python3")
  it.skipIf(!hasPy)("really runs agy on a pseudo-terminal from pipes, and stopping it ends agy and its children", async () => {
    const { home } = scratch()
    const fake = join(home, "agy")
    writeFileSync(fake, [
      "#!/bin/sh",
      '[ -t 0 ] || { echo "not a terminal" >&2; exit 3; }',
      'echo $$ > "$HOME/agy.pid"',
      'echo "Signing in... Select login method:"',
      'echo " > 1. Google OAuth"',
      "read x",
      'echo "https://accounts.google.com/o/oauth2/auth?a=1"',
      'sleep 600 & echo $! > "$HOME/sleep.pid"',
      "wait",
    ].join("\n"), { mode: 0o755 })
    // An ended process stays a zombie until process 1 reaps it, and kill(pid, 0) finds zombies too.
    const alive = (pid: number) => /^[^Z]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim())
    const pidIn = (f: string) => Number(readFileSync(join(home, "a1", f), "utf8").trim())
    mkdirSync(join(home, "a1"))
    const v = await startLogin("antigravity", "real", join(home, "a1"), { bin: () => fake, urlWaitMs: 8_000, pollMs: 50 })
    expect(v).toMatchObject({ state: "running", url: "https://accounts.google.com/o/oauth2/auth?a=1" })
    const agy = pidIn("agy.pid")
    // The shell makes the file empty, then writes it: read in between, the pid is 0,
    // and kill(0, 0) always succeeds, so the wait below could never end.
    await waitFor(() => existsSync(join(home, "a1", "sleep.pid")) && pidIn("sleep.pid") > 0)
    const sleeper = pidIn("sleep.pid")
    expect(alive(agy) && alive(sleeper)).toBe(true)
    stopLogin("antigravity", "real")
    await waitFor(() => !alive(agy) && !alive(sleeper))
    expect(loginView("antigravity", "real")).toBeNull()
  }, 15_000)

  it.skipIf(!hasPy)("really ends agy once its sign-in file appears", async () => {
    const { home } = scratch()
    const fake = join(home, "agy")
    writeFileSync(fake, ["#!/bin/sh", 'echo $$ > "$HOME/agy.pid"', 'echo "Select login method:"', "read x", 'echo "https://accounts.google.com/x"', "sleep 600"].join("\n"), { mode: 0o755 })
    const dir = join(home, "a2")
    mkdirSync(dir)
    await startLogin("antigravity", "real2", dir, { bin: () => fake, urlWaitMs: 8_000, pollMs: 50 })
    const agy = Number(readFileSync(join(dir, "agy.pid"), "utf8").trim())
    mkdirSync(join(dir, ".gemini", "antigravity-cli"), { recursive: true })
    writeFileSync(join(dir, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "x")
    await waitFor(() => loginView("antigravity", "real2")?.state === "done")
    await waitFor(() => { try { process.kill(agy, 0); return false } catch { return true } })
    stopLogin("antigravity", "real2")
  }, 15_000)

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
