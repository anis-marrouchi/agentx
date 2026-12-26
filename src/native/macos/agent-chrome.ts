// --- The agent Chrome on macOS: what it is doing, quit, open (#3855) ---
//
// When to close it and who waits on its port: src/daemon/idle-chrome.ts.

import { execFile } from "child_process"
import type { IdleChromeDeps } from "@/daemon/idle-chrome"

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

/** `recentMs`: how fresh the last key or mouse input must be to count as a person using it. */
export function macChromeDeps(port: number, profile: string, recentMs: number, log: (line: string) => void): IdleChromeDeps {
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
      return { ...p, pages, person: front === p.pid && idle * 1000 < recentMs }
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
