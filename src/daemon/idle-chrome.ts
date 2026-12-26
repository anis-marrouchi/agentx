// --- The agent Chrome, closed while nobody uses it (#3855) ---
//
// The agents' own Chrome (scripts/agent-chrome.sh: its own profile, CDP on
// AGENTX_CHROME_PORT) holds about 1 GB for tabs that mostly sit there. After
// `agentChrome.idleCloseMinutes` without use it is asked to quit, the way
// Cmd+Q does, so logins and tabs are saved.
//
// Its users (page-dom.ts, agent-browser, skills, scripts) all connect to the
// port and expect it up. So while Chrome is closed the daemon listens on the
// port; the first connection starts Chrome with its last tabs and is handed
// over to it. The caller only waits a few seconds.
//
// The marker file holds the daemon's pid while Chrome is closed on purpose,
// so a keepalive job can tell that from a crash. It outlives a daemon
// restart: the next daemon takes the port again.
//
// Never the everyday Chrome: the process on the port must carry the agent
// profile AND the port in its command line. Any reading that fails counts
// as "in use".

import { execFile } from "child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs"
import { connect, createServer, type Server, type Socket } from "net"
import { homedir } from "os"
import { dirname, join } from "path"
import { chromePort } from "@/computer-use/page-dom"

export interface ChromeUse {
  pid: number
  /** Programs connected to the port. */
  clients: number
  /** The open pages, by id and address. A change is use. */
  pages: string
  /** Its window is in front and the keyboard or mouse was just used. */
  person: boolean
}

export interface IdleChromeDeps {
  /** What the agent Chrome is doing; null when it is not up or a reading failed. */
  use: () => Promise<ChromeUse | null>
  quit: () => Promise<void>
  alive: (pid: number) => boolean
  launch: () => Promise<void>
  sleep: (ms: number) => Promise<void>
  now: () => number
  log: (line: string) => void
}

export interface IdleChromeOptions {
  port: number
  marker: string
  /** Minutes without use before it closes; 0: never. Read on every tick. */
  idleMinutes: () => number
}

const TICK_MS = 60_000
const QUIT_WAIT_MS = 20_000
const START_WAIT_MS = 30_000
const POLL_MS = 250
/** Callers that connect together are all accepted before the port is freed. */
const GATHER_MS = 100

export class IdleChrome {
  private seen: { pid: number; pages: string; since: number } | null = null
  private server: Server | null = null
  private closedAt = 0
  private busy = false

  constructor(private readonly o: IdleChromeOptions, private readonly d: IdleChromeDeps) {}

  /** Chrome is closed and the daemon waits on its port. */
  get closed(): boolean { return this.server !== null }

  /** Chrome was closed on purpose by a daemon that is gone (a restart): wait
   *  on the port again. If something else has the port, Chrome is back. */
  async resume(): Promise<void> {
    let owner: number
    try { owner = Number(readFileSync(this.o.marker, "utf-8")) } catch { return /* no marker: not closed by a daemon */ }
    if (this.closed || (owner !== process.pid && this.d.alive(owner))) return
    if (!await this.hold()) rmSync(this.o.marker, { force: true })
  }

  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await this.resume()
      const minutes = this.o.idleMinutes()
      if (this.closed || minutes <= 0) { this.seen = null; return }
      const use = await this.d.use()
      const now = this.d.now()
      const inUse = !use || use.clients > 0 || use.person
        || this.seen?.pid !== use.pid || this.seen.pages !== use.pages
      if (inUse) {
        this.seen = use && { pid: use.pid, pages: use.pages, since: now }
        return
      }
      if (now - this.seen!.since < minutes * 60_000) return
      this.seen = null
      await this.close(use.pid, minutes)
    } catch (e) {
      this.d.log(`[agent-chrome] idle check failed: ${(e as Error).message}`)
    } finally {
      this.busy = false
    }
  }

  private async close(pid: number, minutes: number): Promise<void> {
    // Before it quits, so a keepalive job does not start it in between.
    this.mark()
    try {
      await this.d.quit()
      if (!await this.until(() => !this.d.alive(pid), QUIT_WAIT_MS)) throw new Error("it did not quit; left running")
      if (!await this.hold()) throw new Error(`port ${this.o.port} was taken after it quit`)
    } catch (e) {
      rmSync(this.o.marker, { force: true })
      throw e
    }
    this.d.log(`[agent-chrome] closed after ${minutes} min without use; the next connection to port ${this.o.port} opens it again`)
  }

  private mark(): void {
    mkdirSync(dirname(this.o.marker), { recursive: true })
    writeFileSync(this.o.marker, `${process.pid}\n`)
  }

  /** Listen on Chrome's port. False when it is taken. */
  private hold(): Promise<boolean> {
    return new Promise((done) => {
      // The caller's bytes stay unread until Chrome can take them.
      const server = createServer({ pauseOnConnect: true }, (s) => { void this.wake(s) })
      server.once("error", () => done(false))
      server.listen(this.o.port, "127.0.0.1", () => {
        this.server = server
        this.closedAt = this.d.now()
        this.mark()
        done(true)
      })
    })
  }

  private waiting: Socket[] = []

  private async wake(first: Socket): Promise<void> {
    first.on("error", () => first.destroy())
    this.waiting.push(first)
    const server = this.server
    if (!server) return // already opening: handed over with the others
    this.server = null
    this.busy = true
    await this.d.sleep(GATHER_MS)
    // Stops listening; the connections already made stay open.
    server.close()
    let up = false
    try {
      await this.d.launch()
      up = await this.until(() => this.answers(), START_WAIT_MS)
    } catch (e) {
      this.d.log(`[agent-chrome] could not open it: ${(e as Error).message}`)
    }
    rmSync(this.o.marker, { force: true })
    this.busy = false
    const sockets = this.waiting.splice(0)
    if (!up) {
      this.d.log(`[agent-chrome] port ${this.o.port} did not answer; start it with scripts/agent-chrome.sh`)
      for (const s of sockets) s.destroy()
      return
    }
    this.d.log(`[agent-chrome] opened again on use, closed for ${Math.round((this.d.now() - this.closedAt) / 60_000)} min`)
    for (const s of sockets) this.handOver(s)
  }

  private handOver(s: Socket): void {
    const to = connect(this.o.port, "127.0.0.1")
    to.on("error", () => s.destroy())
    s.on("close", () => to.destroy())
    to.on("close", () => s.destroy())
    s.pipe(to)
    to.pipe(s)
  }

  private answers(): Promise<boolean> {
    return new Promise((done) => {
      const s = connect(this.o.port, "127.0.0.1")
      s.once("connect", () => { s.destroy(); done(true) })
      s.once("error", () => done(false))
    })
  }

  private async until(ok: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
    for (let waited = 0; waited < ms; waited += POLL_MS) {
      if (await ok()) return true
      await this.d.sleep(POLL_MS)
    }
    return ok()
  }

  /** Daemon stop: let the port go. The marker stays for the next daemon. */
  stop(): void {
    this.server?.close()
    this.server = null
  }
}

// --- macOS readings ---

const CHROME_APP = "/Applications/Google Chrome.app"

function out(cmd: string, args: string[]): Promise<string> {
  return new Promise((done) => {
    // lsof and ps exit 1 when nothing matches; an empty answer says so too.
    execFile(cmd, args, { timeout: 10_000 }, (_err, stdout) => done(String(stdout ?? "")))
  })
}

/** Who listens on the port and how many are connected, from `lsof -Fpn -iTCP:<port>`. */
export function parsePortUse(lsof: string, port: number): { pid: number; clients: number } | null {
  let pid = 0
  let listener = 0
  let clients = 0
  for (const line of lsof.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    else if (line.startsWith("n")) {
      if (line.includes("->")) clients++
      else if (line.endsWith(`:${port}`)) listener = pid
    }
  }
  return listener ? { pid: listener, clients } : null
}

/** The command line of the agents' own Chrome, not the everyday one. */
export function isAgentChrome(command: string, profile: string, port: number): boolean {
  const args = `${command.trim()} `
  return args.startsWith(CHROME_APP) && args.includes(` --user-data-dir=${profile} `) && args.includes(` --remote-debugging-port=${port} `)
}

export function parseFrontPid(info: string): number | null {
  const m = /"?pid"?\s*=\s*(\d+)/.exec(info)
  return m ? Number(m[1]) : null
}

/** Seconds since the last key or mouse input, from `ioreg -rd1 -c IOHIDSystem`. */
export function parseInputIdle(ioreg: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioreg)
  return m ? Number(m[1]) / 1e9 : null
}

export function macChromeDeps(port: number, profile: string, log: (line: string) => void): IdleChromeDeps {
  const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) })).json()
  return {
    use: async () => {
      const p = parsePortUse(await out("/usr/sbin/lsof", ["-nP", "-Fpn", `-iTCP:${port}`, "-sTCP:LISTEN,ESTABLISHED"]), port)
      if (!p || !isAgentChrome(await out("/bin/ps", ["-ww", "-o", "command=", "-p", String(p.pid)]), profile, port)) return null
      const front = parseFrontPid(await out("/usr/bin/lsappinfo", ["info", "-only", "pid", (await out("/usr/bin/lsappinfo", ["front"])).trim()]))
      const idle = parseInputIdle(await out("/usr/sbin/ioreg", ["-rd1", "-c", "IOHIDSystem"]))
      if (front === null || idle === null) return null
      const tabs = await get("/json/list") as { type: string; id: string; url: string }[]
      const pages = tabs.filter((t) => t.type === "page").map((t) => `${t.id} ${t.url}`).sort().join("\n")
      return { ...p, pages, person: front === p.pid && idle * 1000 < 2 * TICK_MS }
    },
    quit: async () => {
      const { webSocketDebuggerUrl } = await get("/json/version") as { webSocketDebuggerUrl: string }
      // However the socket ends, the caller checks that the process is gone.
      await new Promise<void>((done) => {
        const ws = new WebSocket(webSocketDebuggerUrl)
        const timer = setTimeout(() => { ws.close(); done() }, 5000)
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" }))
        ws.onmessage = ws.onclose = ws.onerror = () => { clearTimeout(timer); done() }
      })
    },
    alive: (pid) => { try { process.kill(pid, 0); return true } catch { return false } },
    // Through `open`, so Chrome is its own app and not a child that ends
    // with the daemon; -g keeps it behind the window in use.
    launch: () => new Promise((done, fail) => {
      execFile("/usr/bin/open", ["-g", "-n", "-a", CHROME_APP, "--args",
        `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
        "--force-renderer-accessibility", "--no-first-run", "--no-default-browser-check", "--restore-last-session",
      ], { timeout: 20_000 }, (err) => err ? fail(err) : done())
    }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
    log,
  }
}

/** Watch the agent Chrome once a minute. macOS only, like scripts/agent-chrome.sh. */
export function startIdleChrome(idleMinutes: () => number, log: (line: string) => void): { stop(): void } | undefined {
  if (process.platform !== "darwin") return undefined
  const port = chromePort()
  const profile = process.env.AGENTX_CHROME_PROFILE || join(homedir(), ".agentx", "chrome-profile")
  const chrome = new IdleChrome({ port, marker: join(homedir(), ".agentx", "chrome-idle.pid"), idleMinutes }, macChromeDeps(port, profile, log))
  void chrome.tick()
  const timer = setInterval(() => { void chrome.tick() }, TICK_MS)
  timer.unref?.()
  return { stop() { clearInterval(timer); chrome.stop() } }
}
