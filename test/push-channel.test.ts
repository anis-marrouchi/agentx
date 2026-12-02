import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync, statSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { openDb, closeDb } from "../src/storage/sqlite"
import { PushStore } from "../src/channels/push-store"
import { PushAdapter, PushRelayAdapter, buildPushPayload, channelRing, isRemoteDevice, remoteDeviceId, DEFAULT_OPEN_URL, MAX_PAYLOAD_BYTES, type PushSender } from "../src/channels/push"
import { readPushKeys, writePushKeys } from "../src/channels/push-keys"
import { patchPush, defaultNotifyChannel } from "../src/notify/push-settings"
import { daemonConfigSchema } from "../src/daemon/config"

let dir: string
let store: PushStore
beforeEach(() => {
  closeDb()
  dir = mkdtempSync(join(tmpdir(), "agentx-push-"))
  store = new PushStore(openDb({ path: join(dir, "db.sqlite") })!)
})
afterEach(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })

const MINIMAL = { node: { id: "n1", name: "Node" } }
const KEYS = { publicKey: "pub", privateKey: "priv", createdAt: "2026-01-01T00:00:00Z" }
const sub = (n: number, deviceId = "tok_a") => ({ endpoint: `https://push.example.com/${n}`, p256dh: "p256dh-key", auth: "auth-key", deviceId, deviceName: `Phone ${deviceId}`, publicKey: "pub" })

function adapter(sender: PushSender, over: Partial<ConstructorParameters<typeof PushAdapter>[0]> = {}) {
  return new PushAdapter({
    store, keys: () => KEYS, subject: "mailto:ops@example.com", ttlSeconds: 60, keepRecent: 3,
    deviceActive: () => true, sender, log: () => {}, ...over,
  })
}

describe("buildPushPayload", () => {
  it("takes the title from the first line and buttons as actions", () => {
    const p = buildPushPayload({
      channel: "push", chatId: "default", text: "Build failed\nThe nightly job stopped.",
      buttons: [{ label: "Open run", url: "https://ci.example.com/1" }, { label: "B", url: "https://b" }, { label: "C", url: "https://c" }],
    })
    expect(p.title).toBe("Build failed")
    expect(p.body).toBe("The nightly job stopped.")
    expect(p.url).toBe("https://ci.example.com/1")
    expect(p.actions.map((a) => a.action)).toEqual(["b0", "b1"])
  })

  it("opens the Alerts tab when there is no button, and caps the body", () => {
    const p = buildPushPayload({ channel: "push", chatId: "default", text: "x".repeat(5000) })
    expect(p.title).toBe("AgentX")
    expect(p.url).toBe(DEFAULT_OPEN_URL)
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES)
  })

  it("stays under the byte limit with multi-byte text, long labels and long links", () => {
    const p = buildPushPayload({
      channel: "push", chatId: "default", text: "تنبيه\n" + "🚀漢字مرحبا".repeat(800),
      buttons: [{ label: "L".repeat(300), url: "https://x.example.com/" + "a".repeat(2000) }, { label: "Ok", url: "https://ok.example.com" }],
    })
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES)
    expect(p.title).toBe("تنبيه")
    expect(p.actions).toEqual([{ action: "b0", title: "Ok", url: "https://ok.example.com" }])
    expect(p.body.endsWith("…")).toBe(true)
  })
})

describe("PushAdapter", () => {
  it("sends to every subscription, encrypted with the VAPID details, and logs it", async () => {
    store.subscribe(sub(1)); store.subscribe(sub(2, "tok_b"))
    const calls: any[] = []
    const n = await adapter(async (s, payload, opts) => { calls.push({ s, payload: JSON.parse(payload), opts }) })
      .send({ channel: "push", chatId: "default", text: "Hello\nWorld" })
    expect(n).toBe("2")
    expect(calls).toHaveLength(2)
    expect(calls[0].opts).toEqual({ vapidDetails: { subject: "mailto:ops@example.com", publicKey: "pub", privateKey: "priv" }, TTL: 60 })
    expect(calls[0].s.keys).toEqual({ p256dh: "p256dh-key", auth: "auth-key" })
    expect(calls[0].payload.title).toBe("Hello")
    expect(store.recent(10)).toMatchObject([{ title: "Hello", body: "World", delivered: 2, deviceId: null }])
  })

  it("sends a call at Urgency high so a locked phone wakes, and other pushes at the default", async () => {
    store.subscribe(sub(1))
    const opts: any[] = []
    const a = adapter(async (_s, _p, o) => { opts.push(o) })
    await a.send({ channel: "push", chatId: "default", text: "DevOps is calling", ring: { callId: "call-1", state: "ringing", urgent: false } })
    await a.send({ channel: "push", chatId: "default", text: "Missed call", ring: { callId: "call-1", state: "missed", urgent: false } })
    await a.send({ channel: "push", chatId: "default", text: "Plan finished" })
    expect(opts.map((o) => o.urgency)).toEqual(["high", "high", undefined])
  })

  it("addresses one phone by its device id", async () => {
    store.subscribe(sub(1)); store.subscribe(sub(2, "tok_b"))
    const hit: string[] = []
    await adapter(async (s) => { hit.push(s.endpoint) }).send({ channel: "push", chatId: "tok_b", text: "hi" })
    expect(hit).toEqual(["https://push.example.com/2"])
    // Logged for that phone only.
    expect(store.recent(10, "tok_b")).toHaveLength(1)
    expect(store.recent(10, "tok_a")).toHaveLength(0)
  })

  it("drops subscriptions made with replaced keys", async () => {
    store.subscribe({ ...sub(1), publicKey: "old" }); store.subscribe(sub(2))
    const hit: string[] = []
    await adapter(async (s) => { hit.push(s.endpoint) }).send({ channel: "push", chatId: "default", text: "x" })
    expect(hit).toEqual(["https://push.example.com/2"])
    expect(store.list().map((s) => s.endpoint)).toEqual(["https://push.example.com/2"])
  })

  it("drops subscriptions the push service reports gone (404/410), keeps others", async () => {
    store.subscribe(sub(1)); store.subscribe(sub(2)); store.subscribe(sub(3))
    const send: PushSender = async (s) => {
      if (s.endpoint.endsWith("/1")) throw Object.assign(new Error("gone"), { statusCode: 410 })
      if (s.endpoint.endsWith("/2")) throw Object.assign(new Error("slow"), { statusCode: 503 })
    }
    expect(await adapter(send).send({ channel: "push", chatId: "default", text: "x" })).toBe("1")
    expect(store.list().map((s) => s.endpoint)).toEqual(["https://push.example.com/2", "https://push.example.com/3"])
  })

  it("skips and removes subscriptions of a revoked phone", async () => {
    store.subscribe(sub(1, "tok_gone")); store.subscribe(sub(2))
    const hit: string[] = []
    await adapter(async (s) => { hit.push(s.endpoint) }, { deviceActive: (id) => id !== "tok_gone" })
      .send({ channel: "push", chatId: "default", text: "x" })
    expect(hit).toEqual(["https://push.example.com/2"])
    expect(store.list().map((s) => s.deviceId)).toEqual(["tok_a"])
  })

  it("fails loudly with no subscriber, no keys, or nothing delivered", async () => {
    await expect(adapter(async () => {}).send({ channel: "push", chatId: "default", text: "x" })).rejects.toThrow(/no phone/)
    store.subscribe(sub(1))
    await expect(adapter(async () => {}, { keys: () => null }).send({ channel: "push", chatId: "default", text: "x" })).rejects.toThrow(/push-keys/)
    await expect(adapter(async () => { throw Object.assign(new Error("x"), { statusCode: 500, body: "boom" }) })
      .send({ channel: "push", chatId: "default", text: "x" })).rejects.toThrow(/HTTP 500 boom/)
    expect(store.recent(10)).toEqual([])
  })

  it("keeps only the newest keepRecent entries", async () => {
    store.subscribe(sub(1))
    const a = adapter(async () => {})
    for (const t of ["a", "b", "c", "d"]) await a.send({ channel: "push", chatId: "default", text: t })
    expect(store.recent(10).map((r) => r.body)).toEqual(["d", "c", "b"])
  })
})

describe("PushStore", () => {
  it("replaces a re-subscribed endpoint and only removes a device's own", () => {
    store.subscribe(sub(1)); store.subscribe({ ...sub(1), p256dh: "new-key" })
    expect(store.list()).toHaveLength(1)
    expect(store.list()[0].p256dh).toBe("new-key")
    expect(store.unsubscribe(sub(1).endpoint, "tok_other")).toBe(false)
    expect(store.unsubscribe(sub(1).endpoint, "tok_a")).toBe(true)
  })
})

describe("PushAdapter, phones paired with a relaying node (#711)", () => {
  it("maps a relay's device id to the scoped id it has here", async () => {
    store.subscribe(sub(1, "tok_a")); store.subscribe(sub(2, remoteDeviceId("laptop", "tok_a")))
    const hit: string[] = []
    await adapter(async (s) => { hit.push(s.endpoint) }).send({ channel: "push", chatId: "tok_a", text: "hi", origin: "laptop" } as any)
    expect(hit).toEqual(["https://push.example.com/2"])
    expect(store.recent(10, "laptop:tok_a")).toMatchObject([{ deviceId: "laptop:tok_a" }])
  })

  it("never falls back to a phone paired here with the same token id", async () => {
    store.subscribe(sub(1, "tok_a"))
    const hit: string[] = []
    await expect(adapter(async (s) => { hit.push(s.endpoint) }).send({ channel: "push", chatId: "tok_a", text: "hi", origin: "laptop" } as any))
      .rejects.toThrow("laptop:tok_a has not turned on notifications")
    expect(hit).toEqual([])
  })

  it("rings a relay's call at Urgency high on that relay's phones only (#2713)", async () => {
    store.subscribe(sub(1, "tok_a")); store.subscribe(sub(2, remoteDeviceId("laptop", "tok_b"))); store.subscribe(sub(3, remoteDeviceId("desk", "tok_c")))
    const hit: Array<{ endpoint: string; call: any; urgency?: string }> = []
    const a = adapter(async (s, p, o) => { hit.push({ endpoint: s.endpoint, call: JSON.parse(p).call, urgency: o.urgency }) })
    await a.send({ channel: "push", chatId: "default", text: "Hakim is calling", origin: "laptop", ring: { callId: "call-1", state: "ringing", urgent: false } } as any)
    expect(hit).toEqual([{ endpoint: "https://push.example.com/2", call: { id: "call-1", state: "ringing", urgent: false }, urgency: "high" }])
  })

  it("sends to every phone, wherever it is paired", async () => {
    store.subscribe(sub(1, "tok_a")); store.subscribe(sub(2, remoteDeviceId("laptop", "tok_b")))
    expect(await adapter(async () => {}).send({ channel: "push", chatId: "default", text: "hi" })).toBe("2")
  })

  it("prunes a relay's phones that left its roster, and no one else's", () => {
    store.subscribe(sub(1, "tok_a"))
    store.subscribe(sub(2, "laptop:tok_a")); store.subscribe(sub(3, "laptop:tok_b")); store.subscribe(sub(4, "desk:tok_c"))
    expect(store.pruneOrigin("laptop", ["tok_b"])).toBe(1)
    expect(store.list().map((s) => s.deviceId)).toEqual(["tok_a", "laptop:tok_b", "desk:tok_c"])
    expect(isRemoteDevice("laptop:tok_b")).toBe(true)
    expect(isRemoteDevice("tok_a")).toBe(false)
  })
})

describe("PushRelayAdapter", () => {
  it("forwards to the host with buttons, marked relayed", async () => {
    const sent: any[] = []
    const relay = new PushRelayAdapter("host-node", async (peer, p) => { sent.push({ peer, p }); return "1" }, () => {})
    await relay.send({ channel: "push", chatId: "", text: "hi", buttons: [{ label: "Open", url: "https://x" }] })
    expect(sent).toEqual([{ peer: "host-node", p: { channel: "push", chatId: "default", text: "hi", buttons: [{ label: "Open", url: "https://x" }], relayed: true } }])
  })

  it("names itself as the origin, so the host can address its phones (#711)", async () => {
    const sent: any[] = []
    const relay = new PushRelayAdapter("host-node", async (_peer, p) => { sent.push(p); return "1" }, () => {}, "laptop")
    await relay.send({ channel: "push", chatId: "tok_a", text: "done" })
    expect(sent[0]).toMatchObject({ chatId: "tok_a", relayed: true, origin: "laptop" })
  })

  it("forwards a call's ring, so the host rings it (#2713)", async () => {
    const sent: any[] = []
    const relay = new PushRelayAdapter("host-node", async (_peer, p) => { sent.push(p); return "1" }, () => {}, "laptop")
    await relay.send({ channel: "push", chatId: "default", text: "Hakim is calling", ring: { callId: "call-1", state: "ringing", urgent: true, url: "https://x/app#call=call-1" } })
    expect(sent[0]).toMatchObject({ ring: { callId: "call-1", state: "ringing", urgent: true }, origin: "laptop" })
    expect(sent[0].ring.url).toBeUndefined()
  })

  it("reads a relayed ring only when well formed", () => {
    expect(channelRing({ callId: "call-1", state: "missed", urgent: 1 })).toEqual({ callId: "call-1", state: "missed", urgent: false })
    expect(channelRing({ callId: "call-1", state: "waiting", urgent: true })).toEqual({ callId: "call-1", state: "waiting", urgent: true })
    expect(channelRing({ callId: "x/../y", state: "ringing" })).toBeUndefined()
    expect(channelRing({ callId: "call-1", state: "answered" })).toBeUndefined()
    expect(channelRing("call-1")).toBeUndefined()
  })

  it("refuses a message another relay already forwarded", async () => {
    const relay = new PushRelayAdapter("b", async () => "1", () => {})
    await expect(relay.send({ channel: "push", chatId: "default", text: "x", relayed: true })).rejects.toThrow(/relays too/)
  })
})

describe("push keys and settings", () => {
  it("writes keys readable by the owner only", () => {
    const path = join(dir, "keys", "push-keys.json")
    expect(readPushKeys(path)).toBeNull()
    writePushKeys(path, { publicKey: "p", privateKey: "s" })
    expect(readPushKeys(path)).toMatchObject({ publicKey: "p", privateKey: "s" })
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it("needs a subject (or a relay) before enabling", () => {
    expect(() => patchPush({}, { enabled: true })).toThrow(/subject/)
    expect(() => patchPush({}, { subject: "ops@example.com" })).toThrow(/mailto/)
    expect(patchPush({}, { subject: "mailto:ops@example.com", enabled: true })).toEqual({ subject: "mailto:ops@example.com", enabled: true })
    expect(patchPush({}, { relayTo: "host", enabled: true })).toEqual({ relayTo: "host", enabled: true })
    expect(patchPush({ relayTo: "host", subject: "mailto:a@b.c" }, { relayTo: "" })).toEqual({ subject: "mailto:a@b.c" })
  })

  it("notify uses push only when it is on, unless a channel is set", () => {
    const cfg = daemonConfigSchema.parse(MINIMAL)
    expect(cfg.channels.push).toMatchObject({ enabled: false, keysFile: ".agentx/push-keys.json", ttlSeconds: 86400, keepRecent: 50 })
    expect(cfg.channels.push.allowedHosts).toContain("fcm.googleapis.com")
    expect(cfg.notifications.channel).toBeUndefined()
    expect(defaultNotifyChannel(cfg)).toBe("ntfy")
    expect(defaultNotifyChannel(daemonConfigSchema.parse({ ...MINIMAL, channels: { push: { enabled: true, subject: "mailto:a@b.c" } } }))).toBe("push")
    expect(defaultNotifyChannel(daemonConfigSchema.parse({ ...MINIMAL, notifications: { channel: "telegram" }, channels: { push: { enabled: true } } }))).toBe("telegram")
    expect(defaultNotifyChannel(undefined)).toBe("ntfy")
    expect(() => daemonConfigSchema.parse({ ...MINIMAL, channels: { push: { subject: "ops@example.com" } } })).toThrow()
  })
})
