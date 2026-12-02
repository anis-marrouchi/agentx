import { callAppPath, type CallRing, type RingState, type ChannelAdapter, type IncomingMessage, type OutgoingMessage } from "./types"
import type { PushStore, PushSubscriptionRow } from "./push-store"
import type { PushKeys } from "./push-keys"
import { splitTitle } from "./ntfy"
import type { FcmSend } from "./push-fcm"

// --- push channel — Web Push to the phone app ---
//
// Outbound only, like ntfy, and registered as a ChannelAdapter for the same
// reason: notifications.destination, POST /send, `agentx notify`, cron
// failure pings and Focus digests all reach it through router.sendOutbound().
//
// One node hosts the phone app (/app) and so holds the subscriptions; it
// runs PushAdapter. Every other node runs PushRelayAdapter under the same
// channel name, which forwards to the host over the mesh, so callers never
// need to know where the phone is paired.
//
// Addressing: `chatId` "default" (or empty) means every subscribed phone;
// anything else is one phone's device id (the tok_… id from
// `agentx app devices`).
//
// A phone paired with a relaying node subscribes on the host too, through
// that node (push-bridge.ts). Its rows carry a scoped device id,
// "<node>:<tok_…>", so two nodes' token ids never collide, and a push the
// relay addresses to one of its phones (chatId tok_…, origin <node>) is
// mapped to that id here (#711).

/** Device id on the host for a phone paired with relaying node `origin`. */
export function remoteDeviceId(origin: string, deviceId: string): string {
  return `${origin}:${deviceId}`
}

/** True for a scoped id (remoteDeviceId); local token ids have no colon. */
export function isRemoteDevice(deviceId: string): boolean {
  return deviceId.includes(":")
}

/** Start of the error PushAdapter.send throws when phones are subscribed
 *  but every one has the switch for this kind of message off (#2103). It
 *  crosses the mesh as the host's error text, so a relay can tell it too. */
export const PUSH_HELD_BY_SETTING = "push: held by phone setting"

/** True for the error above, here or relayed from the push host. The
 *  owner turned this kind off: held, not failed, and no other channel. */
export function isPushHeldBySetting(e: unknown): boolean {
  return String((e as any)?.message ?? e ?? "").includes(PUSH_HELD_BY_SETTING)
}

/** A pushKind read from a JSON body (a relay's /channel/send), or
 *  undefined for anything that is not a known kind. */
export function channelPushKind(v: unknown): OutgoingMessage["pushKind"] {
  return v === "decision" || v === "finish" || v === "announce" ? v : undefined
}

const RING_CALL_ID = /^[A-Za-z0-9_-]{4,64}$/

/** A call's ring read from a JSON body (a relay's /channel/send), or
 *  undefined for anything that is not a well-formed one. */
export function channelRing(v: unknown): CallRing | undefined {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>
  if (typeof r.callId !== "string" || !RING_CALL_ID.test(r.callId)) return undefined
  if (r.state !== "ringing" && r.state !== "waiting" && r.state !== "missed") return undefined
  return { callId: r.callId, state: r.state, urgent: r.urgent === true }
}

/** The service worker's action name for the "Reply by voice" button. */
export const VOICE_ACTION = "voice"
export const VOICE_LABEL = "Reply by voice"

/** Where a tap lands when the message has no button of its own. */
export const DEFAULT_OPEN_URL = "/app#alerts"
/** Push services refuse payloads over 4096 bytes after encryption (413,
 *  which is not retried). The JSON is kept well under that, in bytes. */
export const MAX_PAYLOAD_BYTES = 3000
/** Chrome shows at most two action buttons. */
const MAX_ACTIONS = 2
const MAX_LABEL = 40
const MAX_TITLE = 120
/** Longer links are dropped rather than cut, since a cut link is broken. */
const MAX_URL = 1000

export interface PushPayload {
  title: string
  body: string
  /** Opened when the notification itself is tapped. */
  url: string
  actions: Array<{ action: string; title: string; url: string }>
  /** A voice call (#1605): the service worker shows it as one
   *  notification per call, kept on screen while it rings, and a missed
   *  call replaces it. */
  call?: { id: string; state: RingState; urgent: boolean }
}

/** What web-push's sendNotification needs; injected so tests stay offline. */
export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  opts: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL: number; urgency?: "high" },
) => Promise<unknown>

export interface PushAdapterDeps {
  store: PushStore
  keys: () => PushKeys | null
  /** mailto: or https: contact the push services can reach you at. */
  subject: string
  ttlSeconds: number
  keepRecent: number
  /** False for a phone whose device token was revoked or expired. */
  deviceActive: (deviceId: string) => boolean
  sender: PushSender
  /** Set when channels.push.fcm is set up: a call also goes to each phone's
   *  own app as an FCM message, so it rings with Chrome stopped (#2713). */
  fcm?: { send: FcmSend; ringTtlSeconds: number }
  log?: (...args: unknown[]) => void
}

/** A path on this node the app can open, such as a request's Task page,
 *  /hub#page=task&id=r1 (hubPostPath, #2101 T3). */
function openPath(open: string | undefined): string | undefined {
  return open && open.startsWith("/") && !open.startsWith("//") && open.length <= MAX_URL ? open : undefined
}

export function buildPushPayload(msg: OutgoingMessage, defaultTitle = "AgentX"): PushPayload {
  const split = splitTitle(msg.text || "")
  const actions = (msg.buttons ?? [])
    .filter((b) => b.url && b.url.length <= MAX_URL)
    .slice(0, MAX_ACTIONS)
    .map((b, i) => ({ action: `b${i}`, title: clip(b.label, MAX_LABEL), url: b.url }))
  const payload: PushPayload = {
    title: clip(split.title || defaultTitle, MAX_TITLE),
    body: split.body,
    // A tap opens the push's own link, else its request on the Hub
    // (msg.open, a path on this node, #1655), else Alerts.
    url: msg.ring?.state === "ringing" ? callAppPath(msg.ring.callId) : actions[0]?.url ?? (openPath(msg.open) ?? DEFAULT_OPEN_URL),
    actions,
    ...(msg.ring ? { call: { id: msg.ring.callId, state: msg.ring.state, urgent: msg.ring.urgent } } : {}),
  }
  // "Reply by voice" (#2103): one more button, after the links, so a plain
  // tap still opens what it opened before. Its path opens the app with
  // the mic ready (voice=1); the person taps the mic, the app never
  // starts it alone.
  const voice = msg.ring ? undefined : openPath(msg.voiceReply)
  if (voice) {
    payload.actions = [...actions.slice(0, MAX_ACTIONS - 1), { action: VOICE_ACTION, title: VOICE_LABEL, url: voice }]
  }
  // Trim the body by bytes, not characters: Arabic, CJK and emoji take
  // several bytes each.
  const size = () => Buffer.byteLength(JSON.stringify(payload), "utf8")
  if (size() > MAX_PAYLOAD_BYTES) {
    let chars = [...payload.body]
    const over = size() - MAX_PAYLOAD_BYTES
    chars = chars.slice(0, Math.max(0, chars.length - over - 1))
    payload.body = chars.join("") + "…"
    while (size() > MAX_PAYLOAD_BYTES && chars.length > 0) {
      chars = chars.slice(0, Math.max(0, chars.length - 32))
      payload.body = chars.join("") + "…"
    }
  }
  return payload
}

function clip(s: string, max: number): string {
  const chars = [...s]
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : s
}

export class PushAdapter implements ChannelAdapter {
  readonly name = "push"
  private log: (...args: unknown[]) => void

  constructor(private deps: PushAdapterDeps) {
    this.log = deps.log ?? console.error.bind(console, "[push]")
  }

  async start(): Promise<void> {
    const n = this.deps.store.list().length
    this.log(`push: ready (${n} subscribed phone${n === 1 ? "" : "s"})${this.deps.keys() ? "" : " — no keys yet, run: agentx app push-keys"}`)
  }

  async stop(): Promise<void> {}

  onMessage(_handler: (msg: IncomingMessage) => Promise<void>): void {}

  async send(msg: OutgoingMessage & { origin?: string }): Promise<string | void> {
    const keys = this.deps.keys()
    // A waiting call is a notice, not a ring: it stays off FCM (#2713).
    const fcmRing = msg.ring?.state === "waiting" ? undefined : msg.ring
    // Without VAPID keys no Web Push can go, but a call still goes over FCM.
    if (!keys && !(fcmRing && this.deps.fcm)) throw new Error("push: no keys — run `agentx app push-keys` on this node")
    const requested = (msg.chatId || "").trim()
    let device = requested && requested !== "default" ? requested : undefined
    // A relay addressed one of its own phones: only the id it has here, so
    // a token id that happens to match a phone paired here never gets it.
    if (device && msg.origin && !isRemoteDevice(device)) device = remoteDeviceId(msg.origin, device)
    // A relay's call rings only the phones paired with that relay: they
    // answer it on that node, which holds the call.
    const onlyOrigin = msg.ring && msg.origin ? remoteDeviceId(msg.origin, "") : undefined

    const subs: PushSubscriptionRow[] = []
    let heldBySetting = 0
    for (const s of keys ? this.deps.store.list(device) : []) {
      if (onlyOrigin && !s.deviceId.startsWith(onlyOrigin)) continue
      // A revoked phone stops getting pushes even if its browser never
      // unsubscribed, and a row made with replaced keys can never be
      // delivered; either goes, so it isn't retried every time. The phone
      // re-subscribes with the new key when the app next opens.
      if (!this.deps.deviceActive(s.deviceId) || s.publicKey !== keys?.publicKey) {
        this.deps.store.unsubscribe(s.endpoint)
        continue
      }
      // The phone's own switch for this kind of message (#2103): the one
      // place it is read, so the owner notifier knows nothing of phones.
      if (msg.pushKind && !this.deps.store.prefs.on(s.deviceId, msg.pushKind)) { heldBySetting++; continue }
      subs.push(s)
    }
    // A call also goes to each phone's own app over FCM, with the same
    // checks as its Web Push rows (#2713).
    const fcmPhones: Array<{ deviceId: string; deviceName: string; token: string }> = []
    if (fcmRing && this.deps.fcm) {
      for (const t of this.deps.store.fcmTokens(device)) {
        if (onlyOrigin && !t.deviceId.startsWith(onlyOrigin)) continue
        if (!this.deps.deviceActive(t.deviceId)) { this.deps.store.dropFcmToken(t.deviceId); continue }
        if (msg.pushKind && !this.deps.store.prefs.on(t.deviceId, msg.pushKind)) continue
        fcmPhones.push(t)
      }
    }
    if (subs.length === 0 && fcmPhones.length === 0 && heldBySetting > 0) {
      throw new Error(`${PUSH_HELD_BY_SETTING}: every subscribed phone has "${msg.pushKind}" notifications off`)
    }
    if (subs.length === 0 && fcmPhones.length === 0) {
      throw new Error(device
        ? `push: phone ${device} has not turned on notifications`
        : "push: no phone has turned on notifications — open Alerts in the phone app")
    }

    const payload = buildPushPayload(msg)
    const body = JSON.stringify(payload)
    // `subs` is empty when there are no keys, so these are never sent blank.
    const opts = {
      vapidDetails: { subject: this.deps.subject, publicKey: keys?.publicKey ?? "", privateKey: keys?.privateKey ?? "" },
      TTL: this.deps.ttlSeconds,
      // A call goes out as Urgency: high (#2713). Without it the push
      // service sends it at normal priority, which a locked, dozing
      // Android phone holds back, so the call never rings there.
      ...(msg.ring ? { urgency: "high" as const } : {}),
    }
    let delivered = 0
    const errors: string[] = []
    await Promise.all(subs.map(async (s) => {
      try {
        await this.deps.sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, opts)
        delivered++
      } catch (e: any) {
        // 404/410: the browser dropped the subscription (app removed,
        // permission withdrawn). Anything else may be temporary; keep it.
        if (e?.statusCode === 404 || e?.statusCode === 410) {
          this.deps.store.unsubscribe(s.endpoint)
          this.log(`push: removed expired subscription for ${s.deviceName}`)
        } else {
          errors.push(`${s.deviceName}: ${e?.statusCode ? `HTTP ${e.statusCode} ` : ""}${e?.body || e?.message || e}`.slice(0, 200))
        }
      }
    }))
    let fcmDelivered = 0
    const fcm = this.deps.fcm
    if (fcm && fcmRing) {
      const ring = fcmRing
      await Promise.all(fcmPhones.map(async (t) => {
        try {
          await fcm.send(t.token, ring, fcm.ringTtlSeconds)
          fcmDelivered++
        } catch (e: any) {
          if (e?.unregistered) {
            this.deps.store.dropFcmToken(t.deviceId)
            this.log(`push: removed expired FCM token for ${t.deviceName}`)
          } else {
            errors.push(`${t.deviceName} (FCM): ${e?.message ?? e}`.slice(0, 200))
          }
        }
      }))
    }
    // A phone reached by both counts once in the log: Web Push first, as before.
    if (delivered === 0) delivered = fcmDelivered

    if (delivered === 0) throw new Error(`push: not delivered — ${errors.join("; ") || "every subscription had expired"}`)
    if (errors.length) this.log(`push: ${errors.length} phone(s) failed: ${errors.join("; ")}`)
    this.deps.store.log({ title: payload.title, body: payload.body, url: payload.url, delivered, deviceId: device ?? null }, this.deps.keepRecent)
    return String(delivered)
  }
}

/** Payload for the host's POST /channel/send. */
export interface PushRelayPayload {
  channel: "push"
  chatId: string
  text: string
  buttons?: OutgoingMessage["buttons"]
  /** What a tap opens when there is no button: a path on the host (#1655). */
  open?: string
  /** The kind, so the host filters by each phone's switch (#2103). */
  pushKind?: OutgoingMessage["pushKind"]
  /** The "Reply by voice" path, on the host (#2103). */
  voiceReply?: string
  /** An agent's call to the phones paired with the relay: the host sends
   *  it as a call, at Urgency high, so a locked phone rings. */
  ring?: CallRing
  relayed: true
  /** The relaying node's name, so the host can find its phones. */
  origin?: string
}

/** The `push` channel on a node that doesn't host the phone app: forwards
 *  each message to the host (channels.push.relayTo) over the mesh. */
export class PushRelayAdapter implements ChannelAdapter {
  readonly name = "push"

  constructor(
    private peer: string,
    private forward: (peer: string, payload: PushRelayPayload) => Promise<string | void>,
    private log: (...args: unknown[]) => void = console.error.bind(console, "[push]"),
    private origin?: string,
  ) {}

  async start(): Promise<void> {
    this.log(`push: relaying to ${this.peer}`)
  }

  async stop(): Promise<void> {}

  onMessage(_handler: (msg: IncomingMessage) => Promise<void>): void {}

  async send(msg: OutgoingMessage & { relayed?: boolean }): Promise<string | void> {
    // A call (msg.ring) goes with its ring: the host sends it only to the
    // phones paired here, which answer it on this node. Without the ring it
    // reached a locked phone as a plain notice at normal priority, held
    // back in Doze, and never rang (#2713).
    // Two nodes each set to relay to the other would bounce a message forever.
    if (msg.relayed) throw new Error(`push: this node relays too (channels.push.relayTo = ${this.peer}); set relayTo only on nodes that don't host the phone app`)
    return this.forward(this.peer, {
      channel: "push",
      chatId: msg.chatId || "default",
      text: msg.text,
      ...(msg.buttons?.length ? { buttons: msg.buttons } : {}),
      ...(msg.open ? { open: msg.open } : {}),
      ...(msg.pushKind ? { pushKind: msg.pushKind } : {}),
      ...(msg.voiceReply ? { voiceReply: msg.voiceReply } : {}),
      ...(msg.ring ? { ring: { callId: msg.ring.callId, state: msg.ring.state, urgent: msg.ring.urgent } } : {}),
      relayed: true,
      ...(this.origin ? { origin: this.origin } : {}),
    })
  }
}
