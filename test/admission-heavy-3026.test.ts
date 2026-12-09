import { describe, expect, it } from "vitest"
import { createServer, type Server } from "node:http"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AdmissionQueue, DEFAULT_ADMISSION_SETTINGS, type AdmissionSettings, type AdmissionTicket } from "../src/admission/queue"
import { ResourceSampler, type ResourceSample } from "../src/native/resources"
import { formatQueue } from "../src/admission/format"
import { roomReasons, parseReserve } from "../src/admission/heavy"
import { handleHeavy } from "../src/admission/heavy-route"
import { runHeavy, REFUSED_EXIT } from "../src/admission/heavy-run"
import { isControlPost } from "../src/daemon/mesh-auth"

// 8 GB node, 3000 MB available, 10 GB disk free. Gate floors: memory 819 MB
// (10 %), disk 2048 MB.
const sample: ResourceSample = {
  at: 0, memTotalMB: 8192, memAvailableMB: 3000, swapTotalMB: 2048, swapUsedMB: 100, swapGrows: true,
  diskFreeMB: 10_000, load1: 1, cpuCount: 8,
}

function setup(over: Partial<AdmissionSettings> = {}) {
  const res = { current: { ...sample } }
  const settings: AdmissionSettings = {
    ...DEFAULT_ADMISSION_SETTINGS, minStartGapSeconds: 0,
    boot: { windowSeconds: 0, startsPerInterval: 0, intervalSeconds: 30 }, sampleSeconds: 60, ...over,
  }
  const sampler = new ResourceSampler("/", 0, async () => ({ ...res.current }))
  const logs: string[] = []
  const q = new AdmissionQueue(() => settings, sampler, (m) => logs.push(m))
  return { q, res, logs }
}

const tick = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)) }

function ask(q: AdmissionQueue, agentId: string, extra: Record<string, unknown> = {}) {
  const box: { ticket?: AdmissionTicket | null; held: Array<{ position?: number; blockedBy: string[] }> } = { held: [] }
  void q.admit({ agentId, channel: "telegram", onHeld: (w) => box.held.push(w), ...extra } as any).then((o) => { box.ticket = o.ok ? o.ticket : null })
  return box
}

describe("heavy work takes turns (#3026)", () => {
  it("two heavy runs that do not both fit take turns", async () => {
    const { q } = setup()
    const a = ask(q, "coder", { channel: "heavy", reserve: { memMB: 1500, diskMB: 0 }, label: "pnpm build" })
    const b = ask(q, "devops", { channel: "heavy", reserve: { memMB: 1500, diskMB: 0 }, label: "ffmpeg" })
    await tick()
    expect(a.ticket).toBeTruthy()
    expect(b.ticket).toBeUndefined()
    const w = q.snapshot().waiting[0]
    expect(w.agentId).toBe("devops")
    expect(w.blockedBy.join()).toMatch(/room: needs 1500 MB memory, 1500 MB available after 1 heavy run\(s\) booked 1500 MB/)
    expect(b.held.at(-1)?.position).toBe(1)
    a.ticket!.release()
    await tick()
    expect(b.ticket).toBeTruthy()
  })

  it("books disk the same way", async () => {
    const { q } = setup()
    const a = ask(q, "a", { channel: "heavy", reserve: { memMB: 0, diskMB: 5000 } })
    const b = ask(q, "b", { channel: "heavy", reserve: { memMB: 0, diskMB: 5000 } })
    await tick()
    expect([!!a.ticket, b.ticket]).toEqual([true, undefined])
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/needs 5000 MB disk, 5000 MB free after 1 heavy run/)
  })

  it("two that fit both start, and the snapshot shows what is booked", async () => {
    const { q } = setup()
    const a = ask(q, "a", { channel: "heavy", reserve: { memMB: 500, diskMB: 100 } })
    const b = ask(q, "b", { channel: "heavy", reserve: { memMB: 500, diskMB: 100 } })
    await tick()
    expect([!!a.ticket, !!b.ticket]).toEqual([true, true])
    expect(q.snapshot().reserved).toEqual({ memMB: 1000, diskMB: 200, runs: 2 })
    expect(formatQueue(q.snapshot())).toMatch(/Booked by heavy work: 1000 MB memory, 200 MB disk \(2 run\(s\)\)/)
  })

  it("heavy work that does not fit never starts past the gate, even when idle", async () => {
    const { q } = setup()
    const a = ask(q, "a", { channel: "heavy", reserve: { memMB: 2500, diskMB: 0 } })
    await tick()
    expect(a.ticket).toBeUndefined()
  })

  it("takes no session seat and does not hold chat runs back", async () => {
    const { q } = setup({ maxSessions: 1, ownerExtraSessions: 0 })
    const h1 = ask(q, "a", { channel: "heavy", reserve: { memMB: 1500, diskMB: 0 } })
    const h2 = ask(q, "b", { channel: "heavy", reserve: { memMB: 1500, diskMB: 0 } })
    const chat = ask(q, "c")
    await tick()
    expect(!!h1.ticket).toBe(true)
    expect(h2.ticket).toBeUndefined()
    expect(chat.ticket).toBeTruthy()
    expect(q.snapshot().waiting[0].blockedBy.join()).not.toMatch(/session cap/)
    expect(q.startHold).toBeNull()
  })

  it("takes no class slot, so a class with max 1 is not held by heavy work", async () => {
    const { q } = setup({ classes: { coders: { max: 1, agents: ["coder"] } } })
    const heavy = ask(q, "coder", { channel: "heavy", reserve: { memMB: 100, diskMB: 0 } })
    await tick()
    const chat = ask(q, "coder")
    await tick()
    expect(heavy.ticket).toBeTruthy()
    expect(chat.ticket).toBeTruthy()
    expect(q.snapshot().caps.classes.coders.running).toBe(1)
  })

  it("with no classes configured (the live Mac), heavy work counts in no class", async () => {
    const { q } = setup({ classes: {} })
    const heavy = ask(q, "coder", { channel: "heavy", class: "builds", reserve: { memMB: 100, diskMB: 0 } })
    await tick()
    expect(heavy.ticket).toBeTruthy()
    const snap = q.snapshot()
    expect(snap.caps.classes).toEqual({})
    expect(snap.running.map((r) => r.class)).toEqual([null])
  })

  it("the room message names the floor it keeps", () => {
    const lim = { minAvailableMemoryMB: 819, maxSwapUsedMB: 6144, minDiskFreeMB: 2048, maxLoad1: 16 }
    expect(roomReasons(sample, lim, { memMB: 0, diskMB: 0, runs: 0 }, { memMB: 2500, diskMB: 0 }))
      .toEqual(["room: needs 2500 MB memory, 3000 MB available (keeps 819 MB free)"])
    expect(parseReserve({ memMB: "-1" })).toBeNull()
    expect(parseReserve({ memMB: "512", diskMB: undefined })).toEqual({ memMB: 512, diskMB: 0 })
  })

  it("booking room is a control POST: a mesh peer needs the token", () => {
    expect(isControlPost("/api/queue/heavy")).toBe(true)
  })
})

async function daemon(q: AdmissionQueue, local = true): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    let raw = ""
    for await (const c of req) raw += c
    await handleHeavy(q, JSON.parse(raw || "{}"), res, () => {}, { local, graceMs: 500 })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const port = (server.address() as any).port
  return { url: `http://127.0.0.1:${port}`, server }
}

const heavyTmps = () => new Set(readdirSync(tmpdir()).filter((n) => n.startsWith("agentx-heavy-")))

describe("agentx heavy end to end (#3026)", () => {
  it("waits with its reason and place, runs after the first, and leaves nothing behind", async () => {
    const { q } = setup({ sampleSeconds: 1 })
    const { url, server } = await daemon(q)
    const before = heavyTmps()
    const pidFile = join(tmpdir(), `heavy-3026-test-${process.pid}.pid`)
    const linesA: string[] = [], linesB: string[] = []
    // A leaves a background process and writes into its temp folder.
    const a = runHeavy({
      command: ["sh", "-c", `sleep 30 & echo $! > ${pidFile}; touch "$TMPDIR/x"; sleep 1`],
      memMB: 1500, diskMB: 0, agentId: "a", baseUrl: url, say: (l) => linesA.push(l), graceMs: 1000, signals: [],
    })
    await new Promise((r) => setTimeout(r, 300))
    const b = runHeavy({ command: ["sh", "-c", "exit 3"], memMB: 1500, diskMB: 0, agentId: "b", baseUrl: url, say: (l) => linesB.push(l), signals: [] })
    expect(await a).toBe(0)
    expect(await b).toBe(3)
    expect(linesB.join("\n")).toMatch(/waiting, place 1 of 1: room: needs 1500 MB memory/)
    expect(linesA.join("\n")).toMatch(/stopped processes the command left running/)
    const left = Number(readFileSync(pidFile, "utf8"))
    expect(() => process.kill(left, 0)).toThrow()
    expect([...heavyTmps()].filter((n) => !before.has(n))).toEqual([])
    await new Promise((r) => setTimeout(r, 100))
    expect(q.snapshot().reserved).toEqual({ memMB: 0, diskMB: 0, runs: 0 })
    server.close()
  }, 15_000)

  it("a wrapper that goes away frees its booking", async () => {
    const { q } = setup()
    const { url, server } = await daemon(q)
    const ctl = new AbortController()
    const res = await fetch(`${url}/api/queue/heavy`, { method: "POST", body: JSON.stringify({ agentId: "a", memMB: 1000 }), signal: ctl.signal })
    const reader = res.body!.getReader()
    await reader.read()
    expect(q.snapshot().reserved?.runs).toBe(1)
    ctl.abort()
    await new Promise((r) => setTimeout(r, 100))
    expect(q.snapshot().reserved?.runs).toBe(0)
    server.close()
  })

  // A runner killed with SIGKILL cannot clean up: the daemon does it from the
  // claim when the booking's connection closes.
  async function bookAndClaim(url: string) {
    const ctl = new AbortController()
    const res = await fetch(`${url}/api/queue/heavy`, { method: "POST", body: JSON.stringify({ agentId: "a", memMB: 100 }), signal: ctl.signal })
    const reader = res.body!.getReader()
    const started = JSON.parse(new TextDecoder().decode((await reader.read()).value).trim().split("\n").at(-1)!)
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" })
    const tmp = mkdtempSync(join(tmpdir(), "agentx-heavy-"))
    const claimed = await fetch(`${url}/api/queue/heavy`, { method: "POST", body: JSON.stringify({ claim: started.id, pgid: child.pid, tmp }) })
    return { ctl, child, tmp, claimed }
  }

  it("frees the process group and temp folder of a runner that was killed", async () => {
    const { q } = setup()
    const { url, server } = await daemon(q)
    const { ctl, child, tmp, claimed } = await bookAndClaim(url)
    expect(claimed.status).toBe(200)
    ctl.abort()
    await new Promise((r) => setTimeout(r, 400))
    expect(() => process.kill(child.pid!, 0)).toThrow()
    expect(existsSync(tmp)).toBe(false)
    expect(q.snapshot().reserved?.runs).toBe(0)
    server.close()
  })

  it("takes no claim from another machine, and deletes only its own temp folders", async () => {
    const { q } = setup()
    const remote = await daemon(q, false)
    const off = await bookAndClaim(remote.url)
    expect(off.claimed.status).toBe(403)
    off.ctl.abort()
    await new Promise((r) => setTimeout(r, 200))
    expect(() => process.kill(off.child.pid!, 0)).not.toThrow()
    expect(existsSync(off.tmp)).toBe(true)
    process.kill(-off.child.pid!, "SIGKILL")
    rmSync(off.tmp, { recursive: true, force: true })
    remote.server.close()

    const local = await daemon(q)
    const res = await fetch(`${local.url}/api/queue/heavy`, { method: "POST", body: JSON.stringify({ claim: "adm-none", pgid: 1 }) })
    expect(res.status).toBe(400)
    const keep = mkdtempSync(join(tmpdir(), "not-heavy-"))
    const ctl = new AbortController()
    const b = await fetch(`${local.url}/api/queue/heavy`, { method: "POST", body: JSON.stringify({ agentId: "a", memMB: 1 }), signal: ctl.signal })
    const started = JSON.parse(new TextDecoder().decode((await b.body!.getReader().read()).value).trim())
    const ok = await fetch(`${local.url}/api/queue/heavy`, { method: "POST", body: JSON.stringify({ claim: started.id, pgid: 999_999, tmp: keep }) })
    expect(ok.status).toBe(200)
    ctl.abort()
    await new Promise((r) => setTimeout(r, 200))
    expect(existsSync(keep)).toBe(true)
    rmSync(keep, { recursive: true, force: true })
    local.server.close()
  })

  it("a refused run exits with the refused code and never runs", async () => {
    const { q } = setup({ maxWaitMinutes: 0.01, sampleSeconds: 1 })
    const { url, server } = await daemon(q)
    const lines: string[] = []
    const code = await runHeavy({ command: ["sh", "-c", "exit 0"], memMB: 99_999, diskMB: 0, agentId: "a", baseUrl: url, say: (l) => lines.push(l), signals: [] })
    expect(code).toBe(REFUSED_EXIT)
    expect(lines.join("\n")).toMatch(/not started \(timeout\)/)
    server.close()
  }, 10_000)

  it("runs at once, with a warning, when no daemon answers", async () => {
    const lines: string[] = []
    const code = await runHeavy({ command: ["sh", "-c", "exit 0"], memMB: 1, diskMB: 0, agentId: "a", baseUrl: "http://127.0.0.1:9", say: (l) => lines.push(l), signals: [] })
    expect(code).toBe(0)
    expect(lines.join("\n")).toMatch(/running without a booking/)
  })
})
