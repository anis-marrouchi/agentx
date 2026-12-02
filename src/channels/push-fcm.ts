import { createSign } from "crypto"
import { readFileSync } from "fs"
import type { CallRing } from "./types"

// --- FCM: an agent's call wakes the phone app even when it is closed (#2713) ---
//
// Web Push reaches the phone through Chrome, and MIUI may have stopped
// Chrome. A high-priority FCM data message goes to our own app instead, and
// Android starts it even after a swipe. It is sent next to the Web Push, never
// in place of it; the phone rings one call per id whichever arrives first.
//
// Off unless channels.push.fcm.serviceAccountPath names a readable Google
// service-account file on the push host. The file never goes in agentx.json
// or the repo; only its path does.
//
// The data carries the call id, the kind and the urgency, nothing else (C1):
// a call's reason can name a client, and this goes through Google. The phone
// fetches the rest from the computer over its paired link.

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
/** An access token lasts an hour; one is minted again 5 min before that. */
const TOKEN_MARGIN_MS = 5 * 60_000

export interface FcmServiceAccount {
  projectId: string
  clientEmail: string
  privateKey: string
  tokenUri: string
}

/** The fields a Google service-account JSON file must have, or why not. */
export function parseServiceAccount(raw: unknown): FcmServiceAccount | { error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  if (r.type !== undefined && r.type !== "service_account") return { error: "not a service-account file (type must be service_account)" }
  const projectId = r.project_id, clientEmail = r.client_email, privateKey = r.private_key
  if (typeof projectId !== "string" || !/^[a-z0-9-]{4,40}$/.test(projectId)) return { error: "project_id is missing" }
  if (typeof clientEmail !== "string" || !clientEmail.includes("@")) return { error: "client_email is missing" }
  if (typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) return { error: "private_key is missing" }
  const tokenUri = typeof r.token_uri === "string" && r.token_uri.startsWith("https://") ? r.token_uri : DEFAULT_TOKEN_URI
  return { projectId, clientEmail, privateKey, tokenUri }
}

/** Reads and checks the service-account file. Throws with the reason. */
export function readServiceAccount(path: string): FcmServiceAccount {
  const parsed = parseServiceAccount(JSON.parse(readFileSync(path, "utf-8")))
  if ("error" in parsed) throw new Error(`fcm: ${path}: ${parsed.error}`)
  return parsed
}

/** The data an FCM call message carries: only these three keys (C1). */
export function fcmCallData(ring: Pick<CallRing, "callId" | "state" | "urgent">): Record<string, string> {
  return {
    type: ring.state === "ringing" ? "call" : "call-missed",
    id: ring.callId,
    urgency: ring.urgent ? "urgent" : "normal",
  }
}

/** The FCM HTTP v1 messages:send body for one phone. `ttlSeconds` is the
 *  ring time, so a message held back past it never rings a call that has
 *  already ended. */
export function fcmCallMessage(token: string, ring: Pick<CallRing, "callId" | "state" | "urgent">, ttlSeconds: number) {
  return {
    message: {
      token,
      data: fcmCallData(ring),
      android: { priority: "HIGH", ttl: `${Math.max(0, Math.round(ttlSeconds))}s` },
    },
  }
}

/** A signed RS256 JWT asking Google for an FCM access token. */
export function serviceAccountJwt(account: FcmServiceAccount, nowMs: number): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url")
  const iat = Math.floor(nowMs / 1000)
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: account.clientEmail, scope: SCOPE, aud: account.tokenUri, iat, exp: iat + 3600 })}`
  const sig = createSign("RSA-SHA256").update(unsigned).sign(account.privateKey).toString("base64url")
  return `${unsigned}.${sig}`
}

/** An FCM send that failed. `unregistered`: the phone's token is no
 *  longer valid (app removed or token replaced), so it should be dropped. */
export class FcmError extends Error {
  constructor(message: string, readonly status: number, readonly unregistered: boolean) {
    super(message)
  }
}

/** Sends one call message to one phone's FCM token. */
export type FcmSend = (token: string, ring: Pick<CallRing, "callId" | "state" | "urgent">, ttlSeconds: number) => Promise<void>

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

/** An FcmSend for the service account `account()` returns. The access token
 *  is kept until shortly before it expires. */
export function createFcmSender(deps: { account: () => FcmServiceAccount; fetch?: Fetch; now?: () => number }): FcmSend {
  const doFetch: Fetch = deps.fetch ?? ((url, init) => fetch(url, init))
  const now = deps.now ?? Date.now
  let cached: { token: string; until: number; email: string } | null = null
  // Phones rung at once share one token request.
  let pending: { email: string; promise: Promise<string> } | null = null

  function accessToken(account: FcmServiceAccount): Promise<string> {
    if (cached && cached.email === account.clientEmail && now() < cached.until) return Promise.resolve(cached.token)
    if (pending && pending.email === account.clientEmail) return pending.promise
    const promise = mintToken(account).finally(() => { if (pending?.promise === promise) pending = null })
    pending = { email: account.clientEmail, promise }
    return promise
  }

  async function mintToken(account: FcmServiceAccount): Promise<string> {
    const res = await doFetch(account.tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: serviceAccountJwt(account, now()) }).toString(),
    })
    const text = await res.text()
    if (!res.ok) throw new FcmError(`fcm: access token refused: HTTP ${res.status} ${text.slice(0, 200)}`, res.status, false)
    const body = JSON.parse(text) as { access_token?: string; expires_in?: number }
    if (!body.access_token) throw new FcmError("fcm: no access_token in Google's answer", res.status, false)
    cached = { token: body.access_token, until: now() + Math.max(60, body.expires_in ?? 3600) * 1000 - TOKEN_MARGIN_MS, email: account.clientEmail }
    return cached.token
  }

  return async (token, ring, ttlSeconds) => {
    const account = deps.account()
    const bearer = await accessToken(account)
    const res = await doFetch(`https://fcm.googleapis.com/v1/projects/${account.projectId}/messages:send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify(fcmCallMessage(token, ring, ttlSeconds)),
    })
    if (res.ok) return
    const text = await res.text()
    if (res.status === 401) cached = null
    // UNREGISTERED: the app was removed or its token replaced. A 400
    // naming the token is a token that was never valid. A bare 404 is not
    // enough: a wrong project_id answers 404 too, and would drop every phone.
    const unregistered = /UNREGISTERED/.test(text) || (res.status === 400 && /registration token/i.test(text))
    throw new FcmError(`fcm: HTTP ${res.status} ${text.slice(0, 200)}`, res.status, unregistered)
  }
}
