import type { IncomingMessage, ServerResponse } from "http"
import { readFileSync } from "fs"
import { createRequire } from "module"
import { TokenStore, recordHasScope, type TokenRecord } from "./token-store"
import { appIconPng } from "./app-icon"
import { handleAppFleet, readJson, type AppFleetDeps } from "./app-fleet"
import { handleAppDesk, type AppDeskDeps } from "./app-desk"
import { handleAppChanges, type AppChangesDeps } from "./app-changes"
import { handleAppAgents, type AppAgentsDeps } from "./hub-agents-api"
import { APP_AGENTS_SCOPE, handleAppAgentsManage, type AppAgentsManageDeps } from "./app-agents-manage"
import { handleAppRequests, type AppRequestsDeps } from "./app-requests"
import { APP_IDEAS_SCOPE, handleAppIdeas, type IdeasDeps } from "./hub-ideas-routes"
import type { AppReachDeps } from "./app-reach"
import { handleAppPush, type AppPushDeps } from "./app-push"
import { handleAppAnnounce, type AppAnnounceDeps } from "./app-announce"
import { handleAppChat, type AppChatDeps } from "./app-chat"
import { handleAppFiles } from "./app-files"
import { handleAppVoice, type AppVoiceDeps } from "./app-voice"
import { handleAppVoiceSettings } from "./app-voice-settings"
import { handleAppCalls } from "./app-calls"
import { handleAppCamera, type AppCameraDeps } from "./app-camera"
import { handleAppPlaces, type PlacesDeps } from "./app-places"
import { handleAppPins, type PinsDeps } from "./app-pins"
import { PairAttemptLimiter, redeemPairCode } from "./app-pair-code"
import { PairCodeStore } from "./pair-codes"
import { RejectLog, credentialState, rejectFields } from "./app-auth-log"
import {
  APP_SERVICE_WORKER,
  renderAppLockedPage,
  renderAppManifest,
  renderAppPage,
  renderAppPairPage,
} from "./ui/pages/app"

// --- Phone app routes: /app and /api/app/* ---
//
// Unlike the rest of the dashboard there is NO loopback exemption here.
// `tailscale serve` terminates HTTPS and proxies from 127.0.0.1, so every
// phone request looks local; the only thing that says "this is a paired
// phone" is its device token. Each phone gets its own token with the single
// scope `app` (minted by `agentx app pair`), so revoking one phone never
// touches another, and an app token opens nothing outside these routes —
// the dashboard gates require `dashboard:*` scopes it doesn't carry.
//
// The browser holds the token in an HttpOnly cookie set by
// POST /api/app/session; scripts and non-browser clients can send it as a
// Bearer header instead. Deliberately no `?token=` fallback: URLs end up in
// history and proxy logs.
//
// Manifest, icons, service worker, the QR decoder and the pair page stay public. They hold
// no data, and browsers fetch manifests and icons without cookies. So does
// POST /api/app/pair-code: it trades a one-time code from `agentx app pair`
// for the same cookie, for the installed app that can't see Safari's cookie
// (see app-pair-code.ts for its guessing limits).

export const APP_COOKIE = "agentx_app"
const COOKIE_MAX_AGE = 400 * 86400 // the longest browsers honour
/** What POST /api/app/device takes as appVersion: a release version. */
const APP_VERSION_RE = /^\d{1,3}\.\d{1,5}\.\d{1,3}$/

export interface AppRouteCtx {
  nodeName?: string
  tokens?: TokenStore
  fleet?: AppFleetDeps
  desk?: AppDeskDeps
  push?: AppPushDeps
  announce?: AppAnnounceDeps
  chat?: AppChatDeps
  voice?: AppVoiceDeps
  camera?: AppCameraDeps
  places?: PlacesDeps
  pins?: PinsDeps
  /** The Changes screen (#2101 C1b): the Hub's Diff view for the phone. */
  changes?: AppChangesDeps
  /** The Agents tab (#2101 C1a): the Hub's agent rows for the phone. */
  agents?: AppAgentsDeps
  /** Create, edit, pause and remove agents (#2144 PR 2), with the scope `app:agents`. */
  manage?: AppAgentsManageDeps
  /** Chat's Plan and Proofs tabs (#2101 phone C1): the agent's open requests. */
  requests?: AppRequestsDeps
  /** The Ideas inbox (#2156), with the scope `app:ideas`. */
  ideas?: IdeasDeps
  /** Presence and read marks (#1138 step B). */
  reach?: AppReachDeps
  /** The statement served at /.well-known/assetlinks.json, or null for 404. */
  assetLinks?: () => unknown[] | null
  pairCodes?: PairCodeStore
  pairLimiter?: PairAttemptLimiter
  /** Minimum duration of a pair-code attempt (tests shorten it). */
  pairMinMs?: number
  /** Where refused requests are traced (tests pass their own). */
  rejectLog?: RejectLog
}

/** One limiter per dashboard process: the global cap must span requests. */
const defaultPairLimiter = new PairAttemptLimiter()
/** Likewise one rate limit for the "unauthenticated" trace lines. */
const defaultRejectLog = new RejectLog()

/** The phone's key record, or null after one line in the reject log. The
 *  HTTP routes below and the live talk's WebSocket upgrade
 *  (app-voice-live.ts, #2823 C3) both check through it, so a refused phone
 *  socket shows in the same trace as a refused request. */
export function appAuth(req: IncomingMessage, path: string, tokens: TokenStore, rejectLog: RejectLog = defaultRejectLog): TokenRecord | null {
  const rec = verifyAppToken(appToken(req), tokens)
  if (rec) return rec
  const sent = bearer(req)
  rejectLog.record(
    path.slice(0, 120),
    rejectFields(req, credentialState(cookie(req, APP_COOKIE), tokens), sent ? credentialState(sent, tokens) : null),
  )
  return null
}

/** Handles the request and returns true if `path` belongs to the phone app. */
export async function handleAppRequest(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  method: string,
  ctx: AppRouteCtx = {},
): Promise<boolean> {
  // Public like the manifest: it names the Android app (apps/android) and
  // its signing key, so Chrome opens it without an address bar. No data.
  if (path === "/.well-known/assetlinks.json" && method === "GET") {
    const links = ctx.assetLinks?.() ?? null
    return links ? send(res, 200, "application/json", JSON.stringify(links), "public, max-age=300") : sendJson(res, 404, { error: "not found" })
  }
  if (path !== "/app" && !path.startsWith("/app/") && !path.startsWith("/api/app/")) return false
  const tokens = ctx.tokens ?? new TokenStore()

  if (method === "GET") {
    if (path === "/app/manifest.webmanifest") return send(res, 200, "application/manifest+json", renderAppManifest())
    if (path === "/app/sw.js") {
      res.setHeader("Service-Worker-Allowed", "/app")
      return send(res, 200, "text/javascript; charset=utf-8", APP_SERVICE_WORKER)
    }
    if (path === "/app/icon-192.png") return send(res, 200, "image/png", appIconPng(192), "public, max-age=86400")
    if (path === "/app/icon-512.png") return send(res, 200, "image/png", appIconPng(512), "public, max-age=86400")
    if (path === "/app/pair") return send(res, 200, "text/html; charset=utf-8", renderAppPairPage())
    if (path === "/app/qr.js") {
      const js = qrDecoderJs()
      return js ? send(res, 200, "text/javascript; charset=utf-8", js, "public, max-age=2592000") : sendJson(res, 404, { error: "not found" })
    }
  }

  // Trade a device token for the session cookie. The token arrives in the
  // Authorization header (never the URL); it must carry the `app` scope.
  if (method === "POST" && path === "/api/app/session") {
    const rec = verifyAppToken(bearer(req), tokens)
    if (!rec) return sendJson(res, 401, { error: "invalid or revoked device token" })
    // Path=/ because one cookie must cover both /app and /api/app. Over the
    // path-scoped `tailscale serve` setup in the guide, no other dashboard
    // route is reachable from the phone anyway.
    res.setHeader("Set-Cookie", sessionCookie(bearer(req)!))
    return sendJson(res, 200, { device: rec.name })
  }

  // Trade a one-time pairing code for the same cookie.
  if (method === "POST" && path === "/api/app/pair-code") {
    const result = await redeemPairCode(req, {
      codes: ctx.pairCodes ?? new PairCodeStore(),
      limiter: ctx.pairLimiter ?? defaultPairLimiter,
      verify: (token) => verifyAppToken(token, tokens)?.name ?? null,
      minMs: ctx.pairMinMs,
    })
    if (result.status === 200) res.setHeader("Set-Cookie", sessionCookie(result.token))
    if (result.status === 429) res.setHeader("Retry-After", String(result.retryAfter))
    return sendJson(res, result.status, result.body)
  }

  const rec = appAuth(req, path, tokens, ctx.rejectLog ?? defaultRejectLog)
  if (!rec) {
    if (path === "/app") return send(res, 401, "text/html; charset=utf-8", renderAppLockedPage())
    return sendJson(res, 401, { error: "this device is not paired", hint: "run: agentx app pair" })
  }

  if (method === "GET" && path === "/app") {
    // Set the cookie again on each app load, so phones paired while it was
    // SameSite=Strict move to Lax without pairing again.
    const c = cookie(req, APP_COOKIE)
    if (c && !bearer(req)) res.setHeader("Set-Cookie", sessionCookie(c))
    return send(res, 200, "text/html; charset=utf-8", renderAppPage())
  }
  if (method === "GET" && path === "/api/app/me") {
    return sendJson(res, 200, { id: rec.id, device: rec.name, node: ctx.nodeName ?? null, live: rec.scopes.includes("app:live"), agents: rec.scopes.includes(APP_AGENTS_SCOPE), ideas: rec.scopes.includes(APP_IDEAS_SCOPE) })
  }
  // The Android app says which version it runs (#2906), for `agentx app devices`.
  if (method === "POST" && path === "/api/app/device") {
    let body: Record<string, unknown>
    try { body = await readJson(req, 1024) } catch { return sendJson(res, 400, { error: "expected a small JSON object" }) }
    const version = typeof body.appVersion === "string" ? body.appVersion.trim() : ""
    if (!APP_VERSION_RE.test(version)) return sendJson(res, 400, { error: "appVersion must look like 0.367.0" })
    tokens.setAppVersion(rec.id, version)
    return sendJson(res, 200, { ok: true })
  }
  // A paired call is the owner on the phone app (#1138 step B).
  ctx.reach?.touch("phone")
  // `app:live` is matched exactly: only phones the owner allowed follow,
  // Stop or send to a running task (#2103).
  // `app:agents` is matched exactly too: only phones the owner allowed
  // create, edit, pause or remove an agent (#2144 PR 2); others get 403.
  if (ctx.manage && await handleAppAgentsManage(req, res, path, method, rec, ctx.manage)) return true
  // `app:ideas` is matched exactly: only phones the owner allowed read or
  // write the Ideas inbox (#2156 C2); others get 403.
  if (ctx.ideas && await handleAppIdeas(req, res, path, method, rec, ctx.ideas)) return true
  if (ctx.fleet && await handleAppFleet(req, res, path, method, rec.name, ctx.fleet, rec.scopes.includes("app:live"))) return true
  if (ctx.desk && await handleAppDesk(req, res, path, method, ctx.reach ? deskWithReach(ctx.desk, ctx.reach) : ctx.desk)) return true
  if (ctx.push && await handleAppPush(req, res, path, method, rec, ctx.push)) return true
  if (ctx.announce && await handleAppAnnounce(req, res, path, method, rec, ctx.announce)) return true
  if (ctx.chat && await handleAppChat(req, res, path, method, rec, ctx.chat)) return true
  if (ctx.chat && await handleAppFiles(req, res, path, method, rec, ctx.chat)) return true
  if (ctx.voice && await handleAppVoice(req, res, path, method, rec, ctx.voice)) return true
  if (ctx.voice && await handleAppVoiceSettings(req, res, path, method, ctx.voice.daemon)) return true
  if (ctx.voice && await handleAppCalls(req, res, path, method, rec, ctx.voice)) return true
  if (ctx.camera && await handleAppCamera(req, res, path, method, ctx.camera)) return true
  if (ctx.places && await handleAppPlaces(req, res, path, method, rec, ctx.places)) return true
  if (ctx.pins && await handleAppPins(req, res, path, method, ctx.pins)) return true
  if (ctx.changes && await handleAppChanges(req, res, path, method, ctx.changes)) return true
  if (ctx.agents && await handleAppAgents(req, res, path, method, ctx.agents)) return true
  if (ctx.requests && await handleAppRequests(req, res, path, method, ctx.requests)) return true
  return sendJson(res, 404, { error: "not found" })
}

/** The Desk, marking what it showed as seen and a written answer as the
 *  answer to its request (#1138 step B). Done cards are not news. */
function deskWithReach(desk: AppDeskDeps, reach: AppReachDeps): AppDeskDeps {
  return {
    async board() {
      const b = await desk.board()
      reach.deskSeen(b.cards.filter((c) => c.column !== "done").map((c) => c.key))
      return b
    },
    async reply(id, text) {
      const r = await desk.reply(id, text)
      if (r.status >= 200 && r.status < 300) reach.deskAnswered(id)
      return r
    },
  }
}

/** The QR decoder the locked page loads when the owner taps Scan and the
 *  browser has no BarcodeDetector (iOS Safari). It is jsQR
 *  (https://github.com/cozmo/jsQR, by Cosmo Wolfe and contributors), the
 *  `jsqr` dependency's dist file served unmodified under the Apache
 *  License 2.0 (node_modules/jsqr/LICENSE); a notice naming it and its
 *  licence is prepended. Public like the icons: it is a library, holds no
 *  data, and the unpaired page needs it. Read once from the installed
 *  package, so it is not bundled into dist/. */
let qrJs: Buffer | null | undefined
export function qrDecoderJs(): Buffer | null {
  if (qrJs !== undefined) return qrJs
  try {
    const req = createRequire(import.meta.url)
    const { version } = req("jsqr/package.json") as { version: string }
    const notice = `/*! jsQR ${version} | Apache-2.0 | https://github.com/cozmo/jsQR */\n`
    qrJs = Buffer.concat([Buffer.from(notice), readFileSync(req.resolve("jsqr"))])
  } catch (e: any) {
    console.error(`[app] QR decoder unavailable (install the jsqr package): ${e.message}`)
    qrJs = null
  }
  return qrJs
}

/** Returns the record for an active token carrying the `app` scope, else null. */
export function verifyAppToken(token: string | null, tokens: TokenStore): TokenRecord | null {
  if (!token) return null
  const rec = tokens.verify(token)
  return rec && recordHasScope(rec, "app") ? rec : null
}

/** The one place the session cookie is built, for both the Bearer route
 *  and the pair-code route.
 *
 *  SameSite=Lax, not Strict (#234). An app on the iOS home screen opens and
 *  resumes /app with a top-level navigation that WebKit may treat as coming
 *  from outside the site, and a Strict cookie is then left off: the phone
 *  looked unpaired after every update or restart and the owner paired again.
 *  Lax sends the cookie on top-level GET navigations, which is all that
 *  changes.
 *
 *  POSTs stay protected. Lax still leaves the cookie off cross-site POSTs
 *  and subresource requests, and the dashboard rejects any state-changing
 *  request whose Origin is another site with a 403 before it reaches these
 *  routes (classifyBrowserRequest in board-dashboard.ts). A cross-site GET
 *  can at most open the app page; every GET under /api/app only reads. */
export function sessionCookie(token: string): string {
  return `${APP_COOKIE}=${token}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`
}

function appToken(req: IncomingMessage): string | null {
  return bearer(req) ?? cookie(req, APP_COOKIE)
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization || ""
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() || null : null
}

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=")
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null
  }
  return null
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, cache = "no-store"): true {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": cache })
  res.end(body)
  return true
}

function sendJson(res: ServerResponse, status: number, body: unknown): true {
  return send(res, status, "application/json", JSON.stringify(body))
}
