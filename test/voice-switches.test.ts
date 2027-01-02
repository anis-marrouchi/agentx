import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createServer, get, type Server } from "http"
import type { AddressInfo } from "net"
import { configureDecisions, resetDecisionsRuntime } from "../src/decisions/seat"
import { ORB_SIDE_SEAT } from "../src/decisions/seats/orb-side"
import { isControlPost } from "../src/daemon/mesh-auth"
import { APP_CLOSED, LUMEN_CLOSED, VoiceSwitches } from "../src/daemon/voice-switches"

// #3962: Settings › Voice, Orb and Lumen. The values stay Lumen's and the app's.

const open: Server[] = []
const listen = async (handler: Parameters<typeof createServer>[1]): Promise<string> => {
  const s = createServer(handler)
  open.push(s)
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(ok()).toBe(true)
}

beforeEach(() => resetDecisionsRuntime())
afterEach(() => {
  resetDecisionsRuntime()
  for (const s of open.splice(0)) { s.closeAllConnections(); s.close() }
})

/** A Lumen that keeps its settings as the real one does. */
async function lumen(keeps = true) {
  const settings: Record<string, unknown> = { on: true, opens: false }
  const url = await listen(async (req, res) => {
    let raw = ""
    for await (const c of req) raw += c
    if (req.url === "/settings" && keeps) Object.assign(settings, JSON.parse(raw))
    res.end(JSON.stringify(req.url === "/state" ? { ...settings, list: [], windows: 0 } : settings))
  })
  return { url, settings }
}

/** The app's line to `v`, over HTTP as in the daemon. */
async function app(v: VoiceSwitches, side: boolean, answer = true, line = "a") {
  const got: string[] = []
  const url = await listen((req, res) => {
    const r = v.join(req, res)
    if (r) { res.statusCode = r.status; res.end(JSON.stringify(r.body)) }
  })
  const req = get(`${url}/voice/switches/app?line=${line}&orbSide=${side}`, (res) => res.setEncoding("utf8").on("data", (d: string) => {
    got.push(d)
    const m = /"orbSide":(true|false)/.exec(d)
    if (m && answer) v.report({ line, orbSide: m[1] === "true" })
  }))
  req.on("error", () => {}) // the test closes it
  await until(() => got.length > 0)
  return { got, url, close: () => req.destroy() }
}

const closed = { mac: true, lumenUrl: "http://127.0.0.1:1", lumenInstalled: () => false, replyMs: 200 }

describe("the Orb and Lumen switches", () => {
  it("say that nobody is running, and refuse a change with the reason", async () => {
    const v = new VoiceSwitches(closed)
    expect(await v.view()).toEqual({ mac: true, lumen: { installed: false, running: false, on: false, opens: false }, orb: { running: false, side: false, decision: false } })
    expect(await v.change({ on: true })).toEqual({ status: 409, body: { error: LUMEN_CLOSED } })
    expect(await v.change({ orbSide: false })).toEqual({ status: 409, body: { error: APP_CLOSED } })
    expect(v.report({ line: "a", orbSide: false }).status).toBe(409)
  })

  it("read and change Lumen's own settings, also with its window closed", async () => {
    const l = await lumen()
    const v = new VoiceSwitches({ ...closed, lumenUrl: l.url })
    expect((await v.view()).lumen).toEqual({ installed: true, running: true, on: true, opens: false })
    expect((await v.change({ opens: true })).body).toMatchObject({ ok: true, switches: { lumen: { on: true, opens: true } } })
    expect(l.settings).toEqual({ on: true, opens: true })
  })

  it("say so when Lumen did not keep the change", async () => {
    const l = await lumen(false)
    expect((await new VoiceSwitches({ ...closed, lumenUrl: l.url }).change({ on: false })).status).toBe(409)
  })

  it("pass the orb's switch to the app, and show what the app kept", async () => {
    const v = new VoiceSwitches(closed)
    const a = await app(v, true)
    expect((await v.view()).orb).toMatchObject({ running: true, side: true })
    expect((await v.change({ orbSide: false })).body).toMatchObject({ ok: true, switches: { orb: { side: false } } })
    v.report({ line: "a", orbSide: true }) // a click in the menu
    expect((await v.view()).orb.side).toBe(true)
    a.close()
    for (let i = 0; i < 100 && (await v.view()).orb.running; i++) await new Promise((r) => setTimeout(r, 10))
    expect((await v.view()).orb.running).toBe(false)
  })

  it("keep the first app when a second one starts and quits, each with its own value", async () => {
    const v = new VoiceSwitches(closed)
    await app(v, true)
    const second = await app(v, true, true, "b")
    v.report({ line: "a", orbSide: false })
    expect((await v.view()).orb.side).toBe(true) // the newest app's
    second.close()
    await until(() => v.report({ line: "b", orbSide: true }).status === 409)
    expect((await v.view()).orb).toMatchObject({ running: true, side: false })
    expect((await v.change({ orbSide: true })).status).toBe(200)
  })

  it("do not say saved when the app gives no answer", async () => {
    const v = new VoiceSwitches(closed)
    await app(v, true, false)
    expect((await v.change({ orbSide: false })).status).toBe(409)
    expect((await v.view()).orb.side).toBe(true)
  })

  it("keep a web page off the app's line", async () => {
    const v = new VoiceSwitches(closed)
    const { url } = await app(v, true)
    for (const headers of [{ Origin: "http://evil.example" }, { "Sec-Fetch-Site": "cross-site" }] as Record<string, string>[]) {
      const status = await new Promise((r) => get(`${url}/voice/switches/app?line=web&orbSide=false`, { headers }, (res) => { res.resume(); r(res.statusCode) }))
      expect(status).toBe(403)
    }
    expect((await v.view()).orb.side).toBe(true)
  })

  it("say whether the decision behind the orb's switch is on", async () => {
    configureDecisions({ enabled: true, seats: { [ORB_SIDE_SEAT]: { mode: "active", backend: "jev" } } } as never)
    expect((await new VoiceSwitches(closed).view()).orb.decision).toBe(true)
  })

  it("take one known switch at a time", async () => {
    const v = new VoiceSwitches(closed)
    for (const bad of [null, {}, { on: "yes" }, { on: true, opens: true }, { other: true }]) expect((await v.change(bad)).status).toBe(400)
  })

  it("are not for a computer that is not a Mac, and need the token from elsewhere", async () => {
    expect((await new VoiceSwitches({ ...closed, mac: false, lumenInstalled: () => true }).view())).toMatchObject({ mac: false, lumen: { installed: false } })
    expect(isControlPost("/voice/switches")).toBe(true)
    expect(isControlPost("/voice/switches/app")).toBe(true)
  })
})
