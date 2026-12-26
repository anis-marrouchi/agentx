import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { connect, createServer, type AddressInfo, type Server } from "net"
import { tmpdir } from "os"
import { join } from "path"
import { IdleChrome, type ChromeUse, type IdleChromeDeps } from "../src/daemon/idle-chrome"
import { isAgentChrome, parseFrontPid, parseInputIdle, parsePortUse } from "../src/native/macos/agent-chrome"

const MIN = 60_000
const DEAD = 999_999

/** A stand-in Chrome: listens on the port and answers every message. */
function fakeChrome(port: number): Promise<Server> {
  return new Promise((done) => {
    const s = createServer((c) => { c.on("error", () => c.destroy()); c.on("data", (d) => c.write(`chrome:${d}`)) })
    s.listen(port, "127.0.0.1", () => done(s))
  })
}

async function freePort(): Promise<number> {
  const s = await fakeChrome(0)
  const { port } = s.address() as AddressInfo
  await new Promise((r) => s.close(r))
  return port
}

function ask(port: number, text: string): Promise<string> {
  return new Promise((done, fail) => {
    const c = connect(port, "127.0.0.1", () => c.write(text))
    c.once("data", (d) => { done(String(d)); c.destroy() })
    c.once("error", fail)
    c.once("close", () => fail(new Error("closed")))
  })
}

describe("idle agent Chrome (#3855)", () => {
  let dir: string, marker: string, port: number, now: number, minutes: number
  let use: ChromeUse | null
  let running: boolean, quits: number, launches: number, quitWorks: boolean, launchWorks: boolean
  let server: Server | null
  let chrome: IdleChrome
  let logs: string[]
  let deps: IdleChromeDeps

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "idle-chrome-"))
    marker = join(dir, "chrome-idle.pid")
    port = await freePort()
    now = 0; minutes = 30; quits = 0; launches = 0
    running = true; quitWorks = true; launchWorks = true; server = null; logs = []
    use = { pid: 42, clients: 0, pages: "a https://x.com", person: false }
    deps = {
      use: async () => use,
      quit: async () => { quits++; if (quitWorks) running = false },
      alive: (pid) => pid === 42 ? running : pid !== DEAD,
      launch: async () => { launches++; if (launchWorks) server = await fakeChrome(port) },
      sleep: () => new Promise((r) => setTimeout(r, 5)),
      now: () => now,
      log: (l) => { logs.push(l) },
    }
    chrome = new IdleChrome({ port, marker, idleMinutes: () => minutes }, deps)
  })
  afterEach(() => { chrome.stop(); server?.close(); rmSync(dir, { recursive: true, force: true }) })

  const after = async (min: number) => { now += min * MIN; await chrome.tick() }
  const closeIt = async () => { await after(0); await after(30) }

  it("closes after the set minutes without use, not before", async () => {
    await after(0)
    await after(29)
    expect(quits).toBe(0)
    await after(1)
    expect(quits).toBe(1)
    expect(chrome.closed).toBe(true)
    expect(Number(readFileSync(marker, "utf-8"))).toBe(process.pid)
  })

  it.each<[string, () => void]>([
    ["a connected program", () => { use!.clients = 1 }],
    ["a person in its window", () => { use!.person = true }],
    ["a page that changed", () => { use!.pages = "a https://x.com/home" }],
    ["a restarted Chrome", () => { use!.pid = 43 }],
    ["a reading that failed", () => { use = null }],
  ])("%s starts the wait again", async (_name, change) => {
    await after(0)
    const before = { ...use! }
    change()
    await after(30)
    expect(quits).toBe(0)
    use = { ...before, clients: 0, person: false }
    await after(1)
    expect(quits).toBe(0)
  })

  it("0 never closes it", async () => {
    minutes = 0
    await after(0); await after(1000)
    expect(quits).toBe(0)
  })

  it("the next connection opens it and gets Chrome's answer", async () => {
    await closeIt()
    expect(await ask(port, "hello")).toBe("chrome:hello")
    expect(launches).toBe(1)
    expect(existsSync(marker)).toBe(false)
    expect(chrome.closed).toBe(false)
    expect(await ask(port, "again")).toBe("chrome:again")
    expect(launches).toBe(1)
  })

  it("two callers at once open it once", async () => {
    await closeIt()
    expect(await Promise.all([ask(port, "1"), ask(port, "2")])).toEqual(["chrome:1", "chrome:2"])
    expect(launches).toBe(1)
  })

  it("a Chrome that does not quit is left running", async () => {
    quitWorks = false
    await closeIt()
    expect(chrome.closed).toBe(false)
    expect(existsSync(marker)).toBe(false)
    expect(logs.join()).toContain("did not quit")
  })

  it("a Chrome that does not start frees the port and the marker", async () => {
    launchWorks = false
    await closeIt()
    await expect(ask(port, "hello")).rejects.toThrow()
    expect(existsSync(marker)).toBe(false)
    expect(logs.join()).toContain("scripts/agent-chrome.sh")
  }, 20_000)

  it("takes the port again after a daemon restart", async () => {
    writeFileSync(marker, `${DEAD}\n`)
    await chrome.tick()
    expect(chrome.closed).toBe(true)
    expect(Number(readFileSync(marker, "utf-8"))).toBe(process.pid)
  })

  it("leaves another running daemon's marker alone", async () => {
    writeFileSync(marker, "77\n")
    await chrome.tick()
    expect(chrome.closed).toBe(false)
    expect(readFileSync(marker, "utf-8")).toBe("77\n")
  })

  it("drops an old marker when Chrome is already back", async () => {
    writeFileSync(marker, `${DEAD}\n`)
    server = await fakeChrome(port)
    await chrome.tick()
    expect(chrome.closed).toBe(false)
    expect(existsSync(marker)).toBe(false)
  })
})

describe("readings", () => {
  it("reads the listener and its clients", () => {
    const lsof = "p10\nf5\nn127.0.0.1:9222\nf6\nn127.0.0.1:9222->127.0.0.1:50000\np11\nf3\nn127.0.0.1:50000->127.0.0.1:9222\n"
    expect(parsePortUse(lsof, 9222)).toEqual({ pid: 10, clients: 2 })
    expect(parsePortUse("p10\nf5\nn127.0.0.1:9222\n", 9222)).toEqual({ pid: 10, clients: 0 })
    expect(parsePortUse("", 9222)).toBeNull()
  })

  it("knows the agent Chrome from the everyday one", () => {
    const app = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    expect(isAgentChrome(`${app} --user-data-dir=/u/p --remote-debugging-port=9222 about:blank\n`, "/u/p", 9222)).toBe(true)
    expect(isAgentChrome(`${app} --remote-debugging-port=9222 --user-data-dir=/u/p\n`, "/u/p", 9222)).toBe(true)
    expect(isAgentChrome(app, "/u/p", 9222)).toBe(false)
    expect(isAgentChrome(`${app} --user-data-dir=/u/p2 --remote-debugging-port=9222`, "/u/p", 9222)).toBe(false)
    expect(isAgentChrome("node x --user-data-dir=/u/p --remote-debugging-port=9222", "/u/p", 9222)).toBe(false)
  })

  it("reads the front app", () => {
    expect(parseFrontPid('"pid"=1234\n')).toBe(1234)
    expect(parseFrontPid("    pid = 469 !cgsConnection")).toBe(469)
    expect(parseFrontPid("")).toBeNull()
  })

  it("reads how long ago a person typed or moved the mouse", () => {
    expect(parseInputIdle('      "HIDIdleTime" = 90000000000\n')).toBe(90)
    expect(parseInputIdle("")).toBeNull()
  })
})
