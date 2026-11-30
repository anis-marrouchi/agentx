// The orb rides out a restart (#2731). `agentx daemon upgrade` leaves the
// daemon (and the dashboard in front of it) away for one to three minutes.
// A question asked then is kept, not dropped: the orb says so on the pill
// and sends it again by itself once AgentX answers, waiting a little longer
// between tries, for up to BACK_CAP_MS.
//
// Never twice: a request is sent again only when it cannot have been taken
// (the connection was refused, or the server said it is restarting and took
// nothing), when sending it twice does no harm (writing a recording down,
// reading), or after a check that it was not taken. Plain rules here (no
// Electron), tested in test/orb-retry.test.mjs; orb-voice.ts and
// orb-calls.ts run them.

import type { OrbNote } from "./orb-flow.js"

/** The orb keeps a question at most this long while AgentX is away. */
export const BACK_CAP_MS = 5 * 60_000
/** The first wait before sending again; each next one doubles, up to BACK_MAX_GAP_MS. */
export const BACK_FIRST_MS = 2_000
export const BACK_MAX_GAP_MS = 15_000

/** The wait before try number `n` (1 = the first resend): 2, 4, 8, 15, 15… s. */
export function backoffMs(n: number): number {
  const k = Math.max(1, Math.floor(n))
  return Math.min(BACK_MAX_GAP_MS, BACK_FIRST_MS * 2 ** (k - 1))
}

/** Why a request failed. `status` 0: no HTTP answer at all (`code` says why). */
export interface Failure {
  status: number
  code?: string
  /** The server's reply. On a dashboard 502, `code` is why it could not reach its node. */
  body?: { error?: unknown; notice?: unknown; restarting?: unknown; message?: unknown; code?: unknown }
}

/** Network errors where the request cannot have reached the server. */
const NEVER_REACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "EHOSTDOWN", "EADDRNOTAVAIL"])

/**
 * The code of a failed fetch: Node's fetch throws "fetch failed" with the
 * socket error as its cause (ECONNREFUSED, ECONNRESET, UND_ERR_SOCKET…).
 * "TIMEOUT" for a request that ran out of time, "ABORT" for a stopped one.
 */
export function errorCode(err: unknown): string {
  let e: unknown = err
  for (let depth = 0; e && typeof e === "object" && depth < 5; depth++) {
    const x = e as { name?: unknown; code?: unknown; cause?: unknown }
    if (x.name === "TimeoutError") return "TIMEOUT"
    if (x.name === "AbortError") return "ABORT"
    if (typeof x.code === "string" && x.code) return x.code
    e = x.cause
  }
  return "UNKNOWN"
}

/**
 * Whether a failure means AgentX is away for a restart or an upgrade:
 *   "never-reached" — the request did not reach it (refused connection)
 *   "restarting"    — it answered that it restarts, and took nothing (503)
 *   "unsure"        — no answer, or the dashboard could not reach the node:
 *                     the request may have been taken just before
 *   null            — not a restart (a timeout, a refusal, a real error)
 */
export function awayKind(f: Failure): "never-reached" | "restarting" | "unsure" | null {
  if (f.status === 0) {
    const code = f.code || "UNKNOWN"
    if (code === "TIMEOUT" || code === "ABORT") return null
    return NEVER_REACHED.has(code) ? "never-reached" : "unsure"
  }
  const error = typeof f.body?.error === "string" ? f.body.error.trim() : ""
  if (f.status === 503) {
    // The same test as failureNote: only a real drain or restart, not any 503.
    const restarting = f.body?.restarting === true || f.body?.notice === true || /retry shortly|restarting/i.test(error) || !error
    return restarting ? "restarting" : null
  }
  // The dashboard is up but its node is not (board-dashboard.ts proxy). Its
  // `code` says whether the request reached the node; without one, unsure.
  if (f.status === 502 && (!error || /could not reach the node/i.test(error) || /^HTTP 502$/i.test(error))) {
    return typeof f.body?.code === "string" && NEVER_REACHED.has(f.body.code) ? "never-reached" : "unsure"
  }
  return null
}

export type RetryChoice = "resend" | "check" | "stop"

/**
 * What to do with a failure. `idempotent`: sending it twice does no harm
 * (a read, writing a recording down). `canCheck`: the caller can look
 * whether an unsure request was taken after all (the Hub conversation).
 */
export function retryChoice(f: Failure, opts: { idempotent: boolean; canCheck?: boolean }): RetryChoice {
  const kind = awayKind(f)
  if (!kind) return "stop"
  if (opts.idempotent || kind !== "unsure") return "resend"
  return opts.canCheck ? "check" : "stop"
}

/** What the orb was doing when AgentX went away: sending a question, a
 *  call's turn, or waiting for an answer to a question already sent. */
export type AwayWhile = "ask" | "call" | "answer"

const KEPT: Record<AwayWhile, string> = {
  ask: "Your question is kept. It is sent when AgentX is back.",
  call: "The call stays on. What you said is sent when AgentX is back.",
  answer: "Your question was sent. The answer comes once AgentX is back.",
}

/** The pill while AgentX is away (calm, so the waiting sound stops). */
export function awayNote(f: Failure, during: AwayWhile = "ask"): OrbNote {
  const kept = KEPT[during]
  const error = typeof f.body?.error === "string" ? f.body.error.trim() : ""
  // The daemon's own upgrade line has its time ("back in about 3 minutes").
  if (f.status === 503 && f.body?.notice === true && error) return { title: "AgentX is upgrading", text: `${error.replace(/\s*Your message is kept\.?$/i, "")} ${kept}`.trim(), tone: "notice" }
  return { title: "AgentX is restarting", text: kept, tone: "notice" }
}

/** The pill when AgentX stayed away past the cap. */
export function gaveUpNote(during: AwayWhile = "ask"): OrbNote {
  if (during === "call") return { title: "AgentX is still away", text: "What you said was not sent. The call is still on: say it again in a minute, or hang up.", tone: "error" }
  if (during === "answer") return { title: "AgentX is still away", text: "Your question was sent. The answer will be in the Hub once AgentX is back.", tone: "notice" }
  return { title: "AgentX is still away", text: "Your question was not sent. Ask again in a minute.", tone: "error" }
}

export type BackResult<T> = { kind: "ok"; value: T } | { kind: "taken" } | { kind: "dropped" } | { kind: "gave-up"; err: unknown }

/**
 * Runs `run` until it works, sending it again while AgentX is away
 * (retryChoice). `failureOf` reads a thrown error; one it does not know is
 * thrown on. An unsure failure is sent again only once `taken` (when given)
 * says the first one was not taken: "taken" then means it was. "dropped":
 * the turn ended (`live` false, the person tapped stop). "gave-up": still
 * away after `capMs`. `onAway` is told each time the orb waits.
 */
export async function untilBack<T>(
  run: () => Promise<T>,
  o: {
    failureOf: (err: unknown) => Failure | null
    idempotent: boolean
    taken?: () => Promise<boolean>
    live: () => boolean
    onAway: (f: Failure, waitedMs: number) => void
    sleep?: (ms: number) => Promise<void>
    now?: () => number
    capMs?: number
  },
): Promise<BackResult<T>> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = o.now ?? Date.now
  const cap = o.capMs ?? BACK_CAP_MS
  const t0 = now()
  let tries = 0
  let unsure = false
  for (;;) {
    let err: unknown
    try {
      // An unsure send is checked first, once AgentX answers the check.
      if (unsure && o.taken) {
        if (await o.taken()) return { kind: "taken" }
        unsure = false
      }
      return { kind: "ok", value: await run() }
    } catch (e) {
      err = e
    }
    const f = o.failureOf(err)
    if (!f) throw err
    const choice = retryChoice(f, { idempotent: o.idempotent, canCheck: !!o.taken })
    if (choice === "stop") throw err
    // A failed check stays unsure: it is checked again, never sent blind.
    if (choice === "check") unsure = true
    if (!o.live()) return { kind: "dropped" }
    const waited = now() - t0
    if (waited >= cap) return { kind: "gave-up", err }
    o.onAway(f, waited)
    await sleep(backoffMs(++tries))
    if (!o.live()) return { kind: "dropped" }
  }
}
