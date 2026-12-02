// Agent calls on the orb (#2523 item 0): the orb takes the old Swift
// widget's place. It talks to the daemon as the widget did:
//
//   GET  /calls/ringing?busy=1&showing=<id>  every 2 s while the orb is open:
//                                  the poll is how the daemon knows a widget
//                                  is there (widgetAlive, WIDGET_FRESH_MS 10 s)
//                                  and whether it can ring now
//   POST /calls/:id/answer         {call, opener}: the opener goes through /ask
//                                  so the agent speaks first
//   POST /calls/:id/decline | later | hangup
//   POST /ask                      each turn of the call, to the calling agent
//                                  (chat voice:<agent>, the one its summary reads)
//   POST /voice/speak              the agent's words, in its voice
//
// With the orb closed nothing polls, so the daemon falls back to the push
// notice as before. Closing the orb declines a ringing call and hangs up one
// in progress. The rules are in orb-call-flow.ts. Nothing said is logged.

import { spawn, type ChildProcess } from "child_process"
import { existsSync } from "fs"
import { ipcMain } from "electron"
import { CALL_POLL_MS, RING_EVERY_MS, callAction, isHangUp, parseRinging, pollQuery, ringFile, ringingTitle, type IncomingCall } from "./orb-call-flow.js"
import { newestPhrase, readingOf } from "./orb-flow.js"
import type { CallLive } from "./orb-live.js"
import type { OrbView } from "./orb-preload.js"
import { awayKind, awayNote, BACK_CAP_MS, backoffMs, errorCode, gaveUpNote, untilBack, type Failure } from "./orb-retry.js"
// The pill is shown through orb-voice, so every view gets the call's flag.
import { markPlaying, newTurn, note, setCallHooks, showView, stopVoice, voiceBusy } from "./orb-voice.js"

export interface OrbCallsOptions {
  daemonUrl: string
  /** True while the orb window is open: only an open orb polls and rings. */
  orbOpen: () => boolean
  /** An agent's name for the pill, "" when not known. */
  nameOf: (agentId: string) => string
  isOrb: (e: Electron.IpcMainEvent) => boolean
  /** True while the screen is locked (main.ts, from powerMonitor). */
  locked?: () => boolean
  /** Seconds since the last keyboard or mouse input (main.ts, from
   *  powerMonitor), for presence (#2854). */
  idleSeconds?: () => number | null
  send: (channel: string, ...args: unknown[]) => void
  log: (message: string, err?: unknown) => void
  /** The app's resources folder: the phone ring is `ring/phone.wav` in it (#2963). */
  resources?: string
  /** Tests swap these. */
  fetch?: typeof fetch
  exists?: (path: string) => boolean
  /** Plays a ring file once (afplay on the Mac). */
  playFile?: (file: string) => ChildProcess
  platform?: NodeJS.Platform
  /** The wait between tries while AgentX restarts (#2731). */
  sleep?: (ms: number) => Promise<void>
  /** The live talk (orb-live.ts): an answered call opens in it first, the
   *  same path as a talk the owner starts, so they can cut in. */
  live?: CallLive
}

/** An /ask turn may wait for room on the machine; the daemon always ends it itself. */
const ASK_LIMIT_MS = 10 * 60_000

let o: OrbCallsOptions
let timer: NodeJS.Timeout | null = null
let polling = false
/** The call ringing on the orb now. */
let ringing: IncomingCall | null = null
/** The call being answered, until the daemon has the answer: polls keep saying it shows. */
let answering: string | null = null
/** The call in progress: every turn goes to its agent until hang-up. */
let active: (IncomingCall & { name: string }) | null = null
let ringer: { stop: () => void } | null = null
/** The orb was open at the last poll: closing it is handled once. */
let wasOpen = false

const http = (): typeof fetch => o.fetch ?? fetch

/** A new call can ring: no call in progress, no turn, microphone closed. */
function canRing(): boolean {
  return !active && !answering && !voiceBusy()
}

/** One poll of /calls/ringing (the timer runs it every 2 s; tests call it). */
export async function poll(): Promise<void> {
  if (polling) return
  if (!o.orbOpen()) {
    if (wasOpen) orbClosed()
    return
  }
  wasOpen = true
  polling = true
  try {
    const showing = ringing?.id ?? answering
    const r = await http()(`${o.daemonUrl}/calls/ringing${pollQuery(showing, canRing(), o.locked?.() === true, o.idleSeconds?.())}`, { signal: AbortSignal.timeout(3_000) })
    if (!r.ok) return
    const state = parseRinging(await r.json())
    if (!state || !o.orbOpen()) return
    const next = callAction(ringing?.id ?? null, state.calls, canRing())
    if (next.kind === "stop") {
      o.log("orb call: stopped ringing")
      stopRinging()
      showView({ state: "idle" })
    } else if (next.kind === "ring") ring(next.call, state.ringSound, state.ringSeconds)
  } catch {
    // The daemon is down or restarting: the next poll tries again.
  } finally {
    polling = false
  }
}

/**
 * The orb was closed (the next poll, or the window's `closed` event): a
 * ringing call is declined, a call in progress ends, and a take or turn cut
 * off with the window no longer keeps the orb busy (#2726).
 */
export function orbClosed(): void {
  if (!o) return
  wasOpen = false
  if (ringing) void post(ringing.id, "decline")
  stopRinging()
  if (active) hangUp()
  stopVoice()
}

function ringView(call: IncomingCall): OrbView {
  return { state: "callback", title: ringingTitle(o.nameOf(call.agentId)), text: call.reason, phrases: readingOf(call.reason) }
}

function ring(call: IncomingCall, sound: string, seconds: number): void {
  o.log(`orb call: ${call.agentId} is calling (${call.id})`)
  ringing = call
  // A note still lingering from the last turn must not put the ringing pill away.
  newTurn()
  showView(ringView(call))
  ringer?.stop()
  ringer = startRinger(sound, seconds)
}

function stopRinging(): void {
  ringing = null
  ringer?.stop()
  ringer = null
}

/**
 * The ring: on macOS the bundled phone ring (#2963), looped back to back, or
 * the system sound named in calls.ringSound, played again every 2.5 s as the
 * widget did; elsewhere, or when the file is not there or will not play, a
 * ring tone the orb page makes. It stops after `seconds` even if no poll
 * said so, and at once on answer or decline (the player is killed).
 */
function startRinger(sound: string, seconds: number): { stop: () => void } {
  const platform = o.platform ?? process.platform
  const ring = platform === "darwin" ? ringFile(sound, o.resources ?? "", o.exists ?? existsSync) : null
  const playFile = o.playFile ?? ((file: string) => spawn("afplay", [file], { stdio: "ignore" }))
  let stopped = false
  let tone = false
  let child: ChildProcess | null = null
  let every: NodeJS.Timeout | null = null
  /** The page's own tone: no file here, or it would not play. */
  const pageTone = (): void => {
    if (stopped || tone) return
    tone = true
    if (every) clearInterval(every)
    o.send("orb:ring", true)
  }
  if (ring) {
    const play = (): void => {
      if (stopped || tone || child) return
      const c = playFile(ring.file)
      child = c
      c.on("error", (err) => {
        if (child !== c) return
        child = null
        o.log("orb call: the ring sound could not play", err)
        pageTone()
      })
      c.on("exit", (code) => {
        if (child !== c) return
        child = null
        if (stopped) return
        if (code !== 0) {
          o.log(`orb call: the ring sound stopped with code ${code}`)
          return pageTone()
        }
        if (ring.loop) play()
      })
    }
    play()
    if (!ring.loop) every = setInterval(play, RING_EVERY_MS)
  } else pageTone()
  const stop = (): void => {
    if (stopped) return
    stopped = true
    clearTimeout(cap)
    if (every) clearInterval(every)
    child?.kill()
    child = null
    if (tone) o.send("orb:ring", false)
  }
  const cap = setTimeout(stop, Math.max(5, seconds) * 1000)
  return { stop }
}

/** POST /calls/:id/<action>; the reply body on 200, else null. */
async function post(id: string, action: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown> | null> {
  try {
    const r = await http()(`${o.daemonUrl}/calls/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    })
    if (r.status !== 200) {
      o.log(`orb call: ${action} ${id} answered HTTP ${r.status}`)
      return null
    }
    return (await r.json()) as Record<string, unknown>
  } catch (err) {
    o.log(`orb call: ${action} ${id} did not reach the daemon`, err)
    return null
  }
}

/** Answer: the daemon gives the opener, and the agent speaks first. */
export async function answer(): Promise<void> {
  const call = ringing
  if (!call || active) return
  stopRinging()
  answering = call.id
  const name = o.nameOf(call.agentId) || call.agentId
  showView({ state: "thinking", title: name, text: "Connecting…" })
  const d = await post(call.id, "answer")
  answering = null
  const opener = typeof d?.opener === "string" ? d.opener : ""
  if (!opener) return note("The call ended", "It was answered somewhere else, or it stopped ringing.")
  o.log(`orb call: answered ${call.id}`)
  const mine = { ...call, name }
  active = mine
  // Live first, as when the owner calls (req-01M8R223P80M9HCC81BYYAEPJ1):
  // the daemon gives the opener to the live talk, and the agent speaks first.
  if (o.live && (await o.live.start({ id: call.id, agentId: call.agentId }, (fallback) => liveEnded(mine, fallback)))) {
    if (active !== mine) return o.live.stop() // hung up while it opened
    o.log(`orb call: ${call.id} is live`)
    return
  }
  if (active !== mine) return
  await turn(opener, newTurn())
}

/** The call's live talk ended: the owner ended it (hang up), or it failed
 *  and the call goes on turn by turn, listening for the owner. */
function liveEnded(call: IncomingCall & { name: string }, fallback: boolean): void {
  if (active !== call) return
  if (!fallback) return hangUp()
  o.log(`orb call: the live talk of ${call.id} ended; the call goes on turn by turn`)
  o.send("orb:listen")
}

/** Decline, or "call back later" (the daemon's default, 10 min). */
export function dismiss(action: "decline" | "later"): void {
  const call = ringing
  if (!call) return
  stopRinging()
  showView({ state: "idle" })
  void post(call.id, action)
}

/** Hang up: the button, "bye", or closing the orb during a call. */
export function hangUp(): void {
  const call = active
  if (!call) return
  o.log(`orb call: hung up ${call.id}`)
  active = null
  // A live talk on the call ends with it.
  o.live?.stop()
  // Whatever the call was doing drops its result. The page drops its take
  // on orb:hush without telling the app, so the recording ends here (#2726).
  stopVoice()
  o.send("orb:hush")
  showView({ state: "idle" })
  void sendHangUp(call.id)
}

/** One hang-up try waits this long: a daemon under load can take a while (#2878). */
const HANGUP_TRY_MS = 20_000

/**
 * Tell the daemon the call is over, until it has heard it (#2878). A busy
 * daemon once read a hang-up only after the orb had stopped waiting, so the
 * call stayed open for 30 min. Sending it twice does no harm: the daemon
 * ends an answered call once and answers 409 after. Any HTTP answer below
 * 500 is final; no answer or a 5xx is tried again, for up to BACK_CAP_MS.
 */
async function sendHangUp(id: string): Promise<void> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const t0 = Date.now()
  for (let n = 1; ; n++) {
    let why: string
    try {
      const r = await http()(`${o.daemonUrl}/calls/${encodeURIComponent(id)}/hangup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(HANGUP_TRY_MS),
      })
      if (r.status < 500) {
        if (r.status !== 200) o.log(`orb call: hangup ${id} answered HTTP ${r.status}`)
        return
      }
      why = `HTTP ${r.status}`
    } catch (err) {
      why = errorCode(err)
    }
    const wait = backoffMs(n)
    if (Date.now() - t0 + wait > BACK_CAP_MS) {
      o.log(`orb call: hangup ${id} did not reach the daemon in ${Math.round((Date.now() - t0) / 1000)} s (${why}); it ends the call itself after 30 min`)
      return
    }
    o.log(`orb call: hangup ${id} not taken (${why}); trying again in ${wait / 1000} s`)
    await sleep(wait)
  }
}

/** A turn the daemon did not take because it restarts (#2731). */
class Away extends Error {
  constructor(readonly failure: Failure) {
    super(`AgentX is away (${failure.status ? `HTTP ${failure.status}` : failure.code})`)
  }
}

/** One turn of the call: the words to the agent, its answer said back. */
async function turn(message: string, live: () => boolean): Promise<void> {
  const call = active
  if (!call) return
  const shown = (): OrbView => ({ state: "thinking", title: call.name, text: message.startsWith("[Call answered]") ? "Connecting…" : newestPhrase(message) })
  showView(shown())
  const still = (): boolean => live() && active === call
  // One /ask, logged with its status and time; nothing said is logged.
  const ask = async (): Promise<{ r: Response; d: { text?: unknown; full?: unknown; error?: unknown; dropped?: unknown } }> => {
    const t0 = Date.now()
    o.log(`orb call: POST /ask sent (${call.id})`)
    let r: Response
    try {
      r = await http()(`${o.daemonUrl}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, agent: call.agentId, session: `orb-call-${call.id}`, handsFree: true }),
        signal: AbortSignal.timeout(ASK_LIMIT_MS),
      })
    } catch (err) {
      const code = errorCode(err)
      o.log(`orb call: POST /ask failed after ${Date.now() - t0} ms (${code})`)
      throw Object.assign(new Away({ status: 0, code }), { cause: err })
    }
    o.log(`orb call: POST /ask answered HTTP ${r.status} in ${Date.now() - t0} ms`)
    const d = (await r.json().catch(() => ({}))) as { text?: unknown; full?: unknown; error?: unknown; dropped?: unknown }
    // The daemon drains for a restart and took nothing: the turn waits for it.
    if (r.status === 503 && awayKind({ status: 503, body: d }) === "restarting") throw new Away({ status: 503, body: d })
    return { r, d }
  }
  try {
    // Kept through a restart: sent again only when the daemon cannot have
    // taken it (refused connection, or its own "restarting"); an unsure
    // failure is not sent twice (#2731).
    let away = ""
    const res = await untilBack(ask, {
      idempotent: false,
      live: still,
      failureOf: (err) => (err instanceof Away ? err.failure : null),
      sleep: o.sleep,
      onAway: (f) => {
        const n = awayNote(f, "call")
        if (n.text === away) return
        away = n.text
        o.log(`orb call: AgentX is away; the turn of ${call.id} is kept and tried again`)
        showView({ state: "thinking", title: n.title, text: n.text, tone: n.tone, phrases: readingOf(n.text) })
      },
    })
    if (res.kind === "dropped" || res.kind === "taken") return
    if (res.kind === "gave-up") {
      if (!still()) return
      const n = gaveUpNote("call")
      return note(n.title, n.text, n.tone)
    }
    if (away && still()) showView(shown())
    const { r, d } = res.value
    if (!still()) return
    // The floor's sound was heard, not the owner (#924): rest on the call and listen again.
    if (d.dropped) {
      showView({ state: "idle" })
      return o.send("orb:listen")
    }
    const text = typeof d.text === "string" && d.text.trim() ? d.text.trim() : typeof d.full === "string" ? d.full.trim() : ""
    if (!r.ok || !text) return note(`${call.name} did not answer`, typeof d.error === "string" ? d.error : "Say it again, or hang up.", "error")
    await say(call, text, live)
  } catch (err) {
    if (!live() || active !== call) return
    o.log("orb call: the turn did not reach the daemon", err)
    // Cut off after the daemon may have taken it: not sent again (#2731).
    note("AgentX is not answering", "It may be restarting. The call is still on: say it again in a minute, or hang up.", "error")
  }
}

/** The agent's words in its voice (daemon /voice/speak), else the system's own voice. */
async function say(call: IncomingCall & { name: string }, text: string, live: () => boolean): Promise<void> {
  // The phrases follow the voice (#2708).
  showView({ state: "speaking", title: call.name, text, phrases: readingOf(text), voiced: true })
  let r: Response | null = null
  try {
    r = await http()(`${o.daemonUrl}/voice/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: call.agentId, text: text.slice(0, 8000) }),
      signal: AbortSignal.timeout(90_000),
    })
  } catch (err) {
    o.log("orb call: no voice from the daemon; the system voice says it", err)
  }
  if (!live() || active !== call) return
  const type = r?.headers.get("content-type") || ""
  markPlaying()
  if (r?.ok && type.startsWith("audio/")) {
    const audio = await r.arrayBuffer()
    if (!live() || active !== call) return
    return o.send("orb:play", { audio, type, text })
  }
  o.send("orb:play", { text, system: true })
}

export function setupOrbCalls(opts: OrbCallsOptions): void {
  o = opts
  setCallHooks({
    active: () => !!active,
    decorate: (view) => {
      if (!active) return view
      // At rest on a call: the pill says so, with Hang up.
      const rest = view.state === "idle" && !view.title && !view.text
      return rest ? { ...view, title: active.name, text: "On the call. Speak, or say bye to hang up.", call: true } : { ...view, call: true }
    },
    words: async (words, live) => {
      if (isHangUp(words)) return hangUp()
      await turn(words, live)
    },
    played: () => o.send("orb:listen"),
  })
  ipcMain.on("orb:call", (e, action: unknown) => {
    if (!o.isOrb(e)) return
    if (action === "answer") void answer()
    else if (action === "decline" || action === "later") dismiss(action)
    else if (action === "hangup") hangUp()
  })
  if (timer) clearInterval(timer)
  timer = setInterval(() => void poll(), CALL_POLL_MS)
  void poll()
}

/** Stops polling and ringing (tests; the app polls for its whole life). */
export function stopOrbCalls(): void {
  if (timer) clearInterval(timer)
  timer = null
  stopRinging()
  ringing = null
  answering = null
  active = null
  wasOpen = false
}
