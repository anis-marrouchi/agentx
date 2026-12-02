import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createVerify, generateKeyPairSync } from "crypto"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { openDb, closeDb } from "../src/storage/sqlite"
import { PushStore } from "../src/channels/push-store"
import { PushAdapter, type PushSender } from "../src/channels/push"
import { createFcmSender, fcmCallMessage, parseServiceAccount, serviceAccountJwt, FcmError, type FcmSend, type FcmServiceAccount } from "../src/channels/push-fcm"
import { runAppPush, type AppPushDeps } from "../src/daemon/app-push"
import { handlePushBridge } from "../src/daemon/push-bridge"
import { daemonConfigSchema } from "../src/daemon/config"

// #2713 PR 2: an agent's call also goes to the Android app over FCM, so it
// rings with the app and Chrome closed. Off unless the host sets it up.

let dir: string
let store: PushStore
beforeEach(() => {
  closeDb()
  dir = mkdtempSync(join(tmpdir(), "agentx-fcm-"))
  store = new PushStore(openDb({ path: join(dir, "db.sqlite") })!)
})
afterEach(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })

const KEYS = { publicKey: "pub", privateKey: "priv", createdAt: "2026-01-01T00:00:00Z" }
const TOKEN_A = "fcm-token-a-" + "x".repeat(40)
const TOKEN_B = "fcm-token-b-" + "y".repeat(40)
const RING = { callId: "call-1", state: "ringing" as const, urgent: false }

function adapter(over: Partial<ConstructorParameters<typeof PushAdapter>[0]> = {}) {
  const web: PushSender = async () => {}
  return new PushAdapter({
    store, keys: () => KEYS, subject: "mailto:ops@example.com", ttlSeconds: 60, keepRecent: 3,
    deviceActive: () => true, sender: web, log: () => {}, ...over,
  })
}

function fcmSpy() {
  const sent: Array<{ token: string; ring: unknown; ttl: number }> = []
  const send: FcmSend = async (token, ring, ttl) => { sent.push({ token, ring, ttl }) }
  return { sent, fcm: { send, ringTtlSeconds: 45 } }
}

describe("FCM call message (C1)", () => {
  it("carries only type, id and urgency, at high priority with the ring time as ttl", () => {
    const m = fcmCallMessage(TOKEN_A, { ...RING, urgent: true, url: "https://x/app#call=call-1", reason: "Client X owes", name: "Hakim" } as any, 45)
    expect(m).toEqual({ message: { token: TOKEN_A, data: { type: "call", id: "call-1", urgency: "urgent" }, android: { priority: "HIGH", ttl: "45s" } } })
    expect(JSON.stringify(m)).not.toMatch(/reason|name|Client X|Hakim/)
    expect(fcmCallMessage(TOKEN_A, { callId: "call-1", state: "missed", urgent: false }, 45).message.data).toEqual({ type: "call-missed", id: "call-1", urgency: "normal" })
  })
})

describe("FCM sender", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const account: FcmServiceAccount = {
    projectId: "agentx-phone", clientEmail: "fcm@agentx-phone.iam.gserviceaccount.com",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), tokenUri: "https://oauth2.googleapis.com/token",
  }

  it("reads a service-account file's fields and refuses a wrong one", () => {
    expect(parseServiceAccount({ type: "service_account", project_id: "agentx-phone", client_email: account.clientEmail, private_key: account.privateKey }))
      .toMatchObject({ projectId: "agentx-phone", tokenUri: "https://oauth2.googleapis.com/token" })
    expect(parseServiceAccount({ type: "authorized_user" })).toHaveProperty("error")
    expect(parseServiceAccount({ type: "service_account", project_id: "agentx-phone" })).toHaveProperty("error")
  })

  it("signs a JWT Google can check", () => {
    const [h, p, s] = serviceAccountJwt(account, 1_700_000_000_000).split(".")
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url"))).toBe(true)
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toMatchObject({ iss: account.clientEmail, aud: account.tokenUri, iat: 1_700_000_000, exp: 1_700_003_600 })
  })

  it("mints one access token, keeps it, and posts the call to FCM v1", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    const send = createFcmSender({
      account: () => account,
      now: () => 1_700_000_000_000,
      fetch: async (url, init) => {
        calls.push({ url, headers: init.headers, body: init.body })
        const text = url.includes("oauth2") ? JSON.stringify({ access_token: "at-1", expires_in: 3599 }) : "{}"
        return { ok: true, status: 200, text: async () => text }
      },
    })
    await send(TOKEN_A, RING, 45)
    await send(TOKEN_B, RING, 45)
    expect(calls.map((c) => c.url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://fcm.googleapis.com/v1/projects/agentx-phone/messages:send",
      "https://fcm.googleapis.com/v1/projects/agentx-phone/messages:send",
    ])
    expect(calls[1].headers.Authorization).toBe("Bearer at-1")
    expect(JSON.parse(calls[2].body)).toEqual(fcmCallMessage(TOKEN_B, RING, 45))
  })

  it("marks a token FCM no longer knows as unregistered", async () => {
    const send = createFcmSender({
      account: () => account,
      fetch: async (url) => url.includes("oauth2")
        ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "at" }) }
        : { ok: false, status: 404, text: async () => JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }) },
    })
    await expect(send(TOKEN_A, RING, 45)).rejects.toMatchObject({ status: 404, unregistered: true })
  })

  it("keeps the token on a 404 without UNREGISTERED (a wrong project_id)", async () => {
    const send = createFcmSender({
      account: () => account,
      fetch: async (url) => url.includes("oauth2")
        ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "at" }) }
        : { ok: false, status: 404, text: async () => JSON.stringify({ error: { code: 404, status: "NOT_FOUND", message: "Requested entity was not found." } }) },
    })
    await expect(send(TOKEN_A, RING, 45)).rejects.toMatchObject({ status: 404, unregistered: false })
  })

  it("shares one access-token request between phones rung at once", async () => {
    let tokenCalls = 0
    const send = createFcmSender({
      account: () => account,
      fetch: async (url) => {
        if (url.includes("oauth2")) { tokenCalls++; await new Promise((r) => setTimeout(r, 5)); return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "at" }) } }
        return { ok: true, status: 200, text: async () => "{}" }
      },
    })
    await Promise.all([send(TOKEN_A, RING, 45), send(TOKEN_B, RING, 45)])
    expect(tokenCalls).toBe(1)
  })
})

describe("PushAdapter with FCM", () => {
  it("sends a call to each phone's FCM token next to its Web Push", async () => {
    store.subscribe({ endpoint: "https://push.example.com/1", p256dh: "k", auth: "a", deviceId: "tok_a", deviceName: "A", publicKey: "pub" })
    store.setFcmToken({ deviceId: "tok_a", deviceName: "A", token: TOKEN_A })
    const { sent, fcm } = fcmSpy()
    await adapter({ fcm }).send({ channel: "push", chatId: "default", text: "Hakim is calling", ring: RING })
    expect(sent).toEqual([{ token: TOKEN_A, ring: RING, ttl: 45 }])
  })

  it("rings a phone that only has FCM, and counts it delivered", async () => {
    store.setFcmToken({ deviceId: "tok_a", deviceName: "A", token: TOKEN_A })
    const { sent, fcm } = fcmSpy()
    expect(await adapter({ fcm }).send({ channel: "push", chatId: "default", text: "Hakim is calling", ring: RING })).toBe("1")
    expect(sent).toHaveLength(1)
  })

  it("rings over FCM on a host with no VAPID keys, and keeps its Web Push rows", async () => {
    store.subscribe({ endpoint: "https://push.example.com/1", p256dh: "k", auth: "a", deviceId: "tok_a", deviceName: "A", publicKey: "pub" })
    store.setFcmToken({ deviceId: "tok_a", deviceName: "A", token: TOKEN_A })
    const { sent, fcm } = fcmSpy()
    expect(await adapter({ fcm, keys: () => null }).send({ channel: "push", chatId: "default", text: "Hakim is calling", ring: RING })).toBe("1")
    expect(sent).toHaveLength(1)
    expect(store.list()).toHaveLength(1)
    await expect(adapter({ fcm, keys: () => null }).send({ channel: "push", chatId: "default", text: "Build failed" })).rejects.toThrow(/no keys/)
  })

  it("sends nothing over FCM when it is not set up, or for a plain notice", async () => {
    store.subscribe({ endpoint: "https://push.example.com/1", p256dh: "k", auth: "a", deviceId: "tok_a", deviceName: "A", publicKey: "pub" })
    store.setFcmToken({ deviceId: "tok_a", deviceName: "A", token: TOKEN_A })
    const { sent, fcm } = fcmSpy()
    await adapter().send({ channel: "push", chatId: "default", text: "Hakim is calling", ring: RING })
    await adapter({ fcm }).send({ channel: "push", chatId: "default", text: "Build failed" })
    expect(sent).toEqual([])
  })

  it("keeps a call waiting for the busy widget off FCM: it is a notice, not a ring", async () => {
    store.subscribe({ endpoint: "https://push.example.com/1", p256dh: "k", auth: "a", deviceId: "tok_a", deviceName: "A", publicKey: "pub" })
    store.setFcmToken({ deviceId: "tok_a", deviceName: "A", token: TOKEN_A })
    const { sent, fcm } = fcmSpy()
    await adapter({ fcm }).send({ channel: "push", chatId: "default", text: "Call waiting: Hakim", ring: { ...RING, state: "waiting" } })
    expect(sent).toEqual([])
  })

  it("rings only the relay's phones, and drops revoked and unregistered tokens", async () => {
    store.setFcmToken({ deviceId: "laptop:tok_a", deviceName: "A (laptop)", token: TOKEN_A })
    store.setFcmToken({ deviceId: "mac:tok_b", deviceName: "B (mac)", token: TOKEN_B })
    store.setFcmToken({ deviceId: "tok_gone", deviceName: "Gone", token: "fcm-token-gone-" + "z".repeat(40) })
    const sent: string[] = []
    const send: FcmSend = async (token) => {
      sent.push(token)
      if (token === TOKEN_A) throw new FcmError("gone", 404, true)
    }
    const a = adapter({ fcm: { send, ringTtlSeconds: 45 }, deviceActive: (id) => id !== "tok_gone" })
    await expect(a.send({ channel: "push", chatId: "default", text: "Hakim is calling", origin: "laptop", ring: RING } as any)).rejects.toThrow(/not delivered/)
    expect(sent).toEqual([TOKEN_A])
    expect(store.fcmTokens().map((t) => t.deviceId)).toEqual(["mac:tok_b", "tok_gone"])
    await a.send({ channel: "push", chatId: "default", text: "Hakim is calling", ring: RING })
    expect(store.fcmTokens().map((t) => t.deviceId)).toEqual(["mac:tok_b"])
  })
})

describe("/api/app/push/fcm", () => {
  const deps = (): AppPushDeps => ({ store: () => store, publicKey: () => null, keepRecent: 10, allowedHosts: [] })
  const call = (body: Record<string, unknown>, id = "tok_a") => runAppPush({ path: "/api/app/push/fcm", method: "POST", body, device: { id, name: `Phone ${id}` } }, deps())

  it("stores, moves and removes a phone's token, without VAPID keys", () => {
    expect(call({ token: TOKEN_A })).toEqual({ status: 200, body: { ok: true } })
    expect(store.fcmTokens("tok_a")).toEqual([{ deviceId: "tok_a", deviceName: "Phone tok_a", token: TOKEN_A }])
    // The same app re-paired under a new id takes its token with it.
    call({ token: TOKEN_A }, "tok_b")
    expect(store.fcmTokens().map((t) => t.deviceId)).toEqual(["tok_b"])
    expect(call({ token: null }, "tok_b")).toEqual({ status: 200, body: { ok: true, removed: true } })
    expect(store.fcmTokens()).toEqual([])
  })

  it("refuses a token that isn't one", () => {
    expect(call({ token: "short" }).status).toBe(400)
    expect(call({ token: "x".repeat(40) + " ; drop" }).status).toBe(400)
    expect(call({}).status).toBe(400)
  })

  it("scopes a relay's phone, and prunes it when it leaves that relay's roster", () => {
    const d = { ...deps(), store: () => store }
    expect(handlePushBridge({ op: "app", call: { path: "/api/app/push/fcm", method: "POST", body: { token: TOKEN_A }, device: { id: "tok_1", name: "P" } } }, { origin: "laptop" }, d).status).toBe(200)
    expect(store.fcmTokens().map((t) => t.deviceId)).toEqual(["laptop:tok_1"])
    expect(handlePushBridge({ op: "roster", active: [] }, { origin: "laptop" }, d).body).toEqual({ ok: true, removed: 1 })
    expect(store.fcmTokens()).toEqual([])
  })

  it("is forgotten with the device", () => {
    call({ token: TOKEN_A })
    expect(store.forgetDevice("tok_a")).toBe(1)
  })
})

describe("config", () => {
  it("leaves FCM off by default", () => {
    const cfg = daemonConfigSchema.parse({ node: { id: "n1", name: "Node" } })
    expect(cfg.channels.push.fcm).toEqual({ ringTtlSeconds: 60 })
  })
})
