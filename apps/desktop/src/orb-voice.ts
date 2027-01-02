// The orb's talk loop, on the app side (#2265 PR 3). The orb page records
// and plays; this side talks to the dashboard, as the Hub chat does:
//
//   POST /api/assistant/voice/transcribe  a recording (rolling or final), written down
//   POST /api/assistant                   the words, as a spoken Hub chat message
//   GET  /api/assistant/thread            the answer, read until it is done
//   POST /api/assistant/voice/speak       the answer, said in the agent's voice
//
// These routes are the owner's alone. On this machine the dashboard gives its
// pages the owner's token (window.AX_LOCAL_TOKEN); the app reads it from the
// /hub page the same way its window does and keeps it in memory only. No
// audio, words or token are logged.

import { ipcMain, type IpcMainEvent } from "electron"
import { answerOf, askedOf, failureNote, FINAL_STT_LIMIT_MS, MIN_TALK_MS, ROLLING_STT_LIMIT_MS, SLOW_STT_MS, writingNote, newestPhrase, oneAtATime, pageTokenOf, pickAgent, readingMs, readingOf, type AgentLike, type OrbAsked, type OrbNote, type ThreadMessage } from "./orb-flow.js"
import type { OrbView } from "./orb-preload.js"
import { awayNote, errorCode, gaveUpNote, untilBack, type AwayWhile, type Failure } from "./orb-retry.js"

export interface OrbVoiceOptions {
  base: string
  /** The daemon's address: its /health names the node's default agent. */
  daemonUrl: string
  /** The chosen agent's id, "" for the node's first. */
  agent: () => string
  isOrb: (e: IpcMainEvent) => boolean
  show: (view: OrbView) => void
  /** Sends a message to the orb page. */
  send: (channel: string, ...args: unknown[]) => void
  log: (message: string, err?: unknown) => void
  /** Lumen, the answer window (lumen.ts), where there is one. */
  lumen?: { draws: () => boolean; turn: (text: string, live: () => boolean) => Promise<boolean>; started: (text: string, draw?: unknown) => void; drawing: (draw: unknown) => boolean; ended: () => void; hush: () => void; moment?: () => string }
  /** The wait between tries while AgentX restarts (#2731); tests swap it. */
  sleep?: (ms: number) => Promise<void>
}

const POLL_MS = 1_500
const ANSWER_LIMIT_MS = 10 * 60_000
/** How often the drawing of an answer already being said is looked for (#3967). */
const DRAW_POLL_MS = 500
/** After the last phrase of a note, the pill stays this long before it rests (#2597). */
const NOTE_LINGER_MS = 1_500

let o: OrbVoiceOptions
let token: string | null = null
let thread: { id: string; node?: string; agent: string } | null = null
// The engine the daemon wrote the last recording down with ("elevenlabs",
// "mlx-whisper"...), null until one answered: the pill says when it is this
// computer's slower one.
let lastEngine: string | null = null
// An agent call on the orb (#2523 item 0, orb-calls.ts): while one is on,
// the words go to the calling agent and the pill shows the call.
let hooks: CallHooks | null = null
// What the pill shows now, and whether the page records: a call rings only
// on a free orb (orb-calls.ts canRing).
let shownState: OrbView["state"] = "idle"
let recording = false
// C11: one speech-to-text pass at a time, rolling or final.
const stt = oneAtATime()
// Each turn has a number; a newer press (or a stop) makes older work drop its result.
let turn = 0
// When the pill goes back to rest: after a note or a spoken answer has been
// read in full (#2597). A new turn or a stop clears it.
let restTimer: NodeJS.Timeout | null = null
// The turn whose answer the page is playing; -1 when none. orb:played from
// any other turn is a late end of an older play and is ignored.
let playTurn = -1
/** The answer handed to the page, until its sound starts (for Lumen). */
let saying = ""
/** Its drawing, when that came before the sound (#3967). */
let sayingDraw: unknown = null

/** How orb-calls.ts joins the talk loop while a call is on. */
export interface CallHooks {
  /** True while a call is answered on the orb. */
  active: () => boolean
  /** Every view on its way to the pill: the call's flag and resting words. */
  decorate: (view: OrbView) => OrbView
  /** Words heard during the call: they go to the calling agent. */
  words: (words: string, live: () => boolean) => Promise<void>
  /** The agent finished speaking during the call. */
  played: () => void
}

export function setCallHooks(h: CallHooks | null): void {
  hooks = h
}

/** A view for the pill, as every view goes: with the call's flag when one is on. */
export function showView(view: OrbView): void {
  o.show(view)
}

/** True while the orb records or a turn runs (thinking, speaking). */
export function voiceBusy(): boolean {
  return recording || shownState === "thinking" || shownState === "speaking" || shownState === "listening"
}

/** The answer being said is dropped, in Lumen too. */
function dropSaid(): void {
  saying = ""
  sayingDraw = null
  o.lumen?.hush()
}

/** A new turn: older work drops its result. Returns this turn's live check. */
export function newTurn(): () => boolean {
  const mine = ++turn
  dropSaid()
  clearRest()
  return () => mine === turn
}

/**
 * The talk loop stops for good: a hang-up, or the orb closing (#2726). The
 * page may never send orb:final or orb:cancel then, so nothing else would
 * clear `recording`, and a busy orb makes every agent call wait and miss.
 */
export function stopVoice(): void {
  turn++
  recording = false
  playTurn = -1
  dropSaid()
  clearRest()
  shownState = "idle"
}

/** The page is about to play this turn's answer; its phrases follow the voice (#2708). */
export function markPlaying(): void {
  playTurn = turn
}

function clearRest(): void {
  if (restTimer) clearTimeout(restTimer)
  restTimer = null
}

/** The pill rests in `ms`, unless a newer turn or a stop comes first. */
function restIn(ms: number): void {
  if (restTimer) clearTimeout(restTimer)
  restTimer = setTimeout(() => {
    restTimer = null
    o.show({ state: "idle" })
  }, ms)
}

async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  if (token === null) {
    try {
      const r = await fetch(`${o.base}/hub`)
      token = r.ok ? pageTokenOf(await r.text()) : ""
    } catch (err) {
      o.log("orb: could not read the Hub page for its token; trying again next time", err)
      return extra // the dashboard is down; try again next time
    }
  }
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra
}

/** A request the dashboard did not take, with the plain words for the pill
 *  (#2598) and, when it may be a restart, why for the retry rules (#2731). */
class NotTaken extends Error {
  constructor(readonly note: OrbNote, readonly failure?: Failure) {
    super(`${note.title}: ${note.text}`)
  }
}

async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit; signal?: AbortSignal } = {}): Promise<Response> {
  // Logged with its status and time (#2731), never the words, audio or token.
  // Reads repeat every 1.5 s while the agent works: only a failed one is logged.
  const what = `${init.method || "GET"} ${path.split("?")[0]}`
  const quiet = !init.method || init.method === "GET"
  const t0 = Date.now()
  if (!quiet) o.log(`orb: ${what} sent`)
  const send = async (): Promise<Response> => {
    try {
      return await fetch(o.base + path, { ...init, headers: await authHeaders(init.headers) })
    } catch (err) {
      const code = errorCode(err)
      o.log(`orb: ${what} failed after ${Date.now() - t0} ms (${code})`)
      // The dashboard did not answer at all: say so, not "fetch failed".
      if (init.signal?.aborted) throw err
      throw new NotTaken(failureNote(0), { status: 0, code })
    }
  }
  let r = await send()
  if (r.status === 401 && token !== null) {
    token = null // rotated: read it again once
    r = await send()
  }
  if (!quiet || !r.ok) o.log(`orb: ${what} answered HTTP ${r.status} in ${Date.now() - t0} ms`)
  return r
}

async function errorOf(r: Response): Promise<NotTaken> {
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>
  return new NotTaken(failureNote(r.status, d), { status: r.status, body: d })
}

/**
 * `run`, sent again while AgentX restarts or upgrades (#2731): the pill says
 * the question is kept, calm, so the waiting sound stops; tapping the orb
 * still stops it. `idempotent`: sending it twice does no harm. `taken`:
 * looks whether an unsure send was taken after all. Null when the turn ended
 * or the send was taken; past the cap the pill says it was not sent.
 */
async function kept<T>(run: () => Promise<T>, live: () => boolean, opts: { idempotent: boolean; during?: AwayWhile; taken?: () => Promise<boolean>; onAway?: () => void; back?: () => void }): Promise<{ value: T } | null> {
  let shown = ""
  const r = await untilBack(run, {
    idempotent: opts.idempotent,
    taken: opts.taken,
    live,
    sleep: o.sleep,
    failureOf: (err) => (err instanceof NotTaken ? err.failure ?? null : null),
    onAway: (f, waited) => {
      opts.onAway?.()
      const n = awayNote(f, opts.during)
      if (n.text === shown) return
      shown = n.text
      o.log(`orb: AgentX is away (${f.status ? `HTTP ${f.status}` : f.code}); the request is kept and tried again (waited ${Math.round(waited / 1000)} s)`)
      o.show({ state: "thinking", title: n.title, text: n.text, tone: n.tone, phrases: readingOf(n.text) })
    },
  })
  if (r.kind === "ok") {
    if (shown) {
      o.log("orb: AgentX answers again; the request went through")
      if (live()) opts.back?.()
    }
    return { value: r.value }
  }
  if (r.kind === "gave-up") {
    o.log("orb: AgentX stayed away past the limit; the request was not sent", r.err)
    throw new NotTaken(gaveUpNote(opts.during))
  }
  if (r.kind === "taken") o.log("orb: the message was taken before the restart; reading its answer")
  return null
}

async function transcribe(bytes: ArrayBuffer, type: string, ms: number, limitMs: number): Promise<string> {
  const r = await call("/api/assistant/voice/transcribe", {
    method: "POST",
    headers: { "Content-Type": type.split(";")[0] || "audio/webm", "X-Audio-Duration-Ms": String(Math.round(ms)) },
    body: Buffer.from(bytes),
    // A stuck pass must not hold the final one back for ever (one at a time, C11).
    signal: AbortSignal.timeout(limitMs),
  })
  if (!r.ok) throw await errorOf(r)
  const d = (await r.json()) as { text?: string; engine?: unknown }
  if (typeof d.engine === "string") lastEngine = d.engine
  return String(d.text || "").trim()
}

/** A note on the pill, then back to rest. `text` is the whole message,
 *  never cut (#2598); `tone` tells a calm notice from an error. The pill
 *  reads it phrase by phrase and rests only once all of it was shown (#2597). */
export function note(title: string, text = "", tone: OrbNote["tone"] = "notice"): void {
  clearRest()
  const phrases = readingOf(text)
  o.show({ state: "idle", title, text, tone, phrases })
  restIn(readingMs(phrases) + NOTE_LINGER_MS)
}

async function agentNow(): Promise<{ id: string; name: string } | null> {
  const [r, fallback] = await Promise.all([call("/api/agents"), nodeDefault()])
  if (!r.ok) throw await errorOf(r)
  const d = (await r.json()) as AgentLike[] | { agents?: AgentLike[] }
  return pickAgent(Array.isArray(d) ? d : d.agents || [], o.agent(), fallback)
}

/** The daemon's node.defaultAgent, "" when it names none or does not answer. */
export async function nodeDefault(): Promise<string> {
  try {
    const r = await fetch(`${o.daemonUrl}/health`)
    const d = (await r.json()) as { node?: { defaultAgent?: unknown } }
    return typeof d.node?.defaultAgent === "string" ? d.node.defaultAgent : ""
  } catch (err) {
    o.log("orb: the daemon's /health did not answer; no node default agent", err)
    return ""
  }
}

/** The owner's token, as read from the Hub page; "" when there is none (#2796 live talk). */
export async function ownerToken(): Promise<string> {
  const h = await authHeaders()
  return (h.Authorization || "").replace(/^Bearer /, "")
}

/** The agent the orb talks to now, null when none answers (#2796 live talk; its name on the pill, #2721). */
export async function chosenAgent(): Promise<{ id: string; name: string } | null> {
  try {
    return await agentNow()
  } catch (err) {
    o.log("orb: no agent for the live talk; the daemon picks its default", err)
    return null
  }
}

/** The node's agents, for the tray's "Orb talks to"; empty when the dashboard does not answer. */
export async function orbAgents(): Promise<{ id: string; name: string }[]> {
  try {
    const r = await call("/api/agents")
    if (!r.ok) {
      o.log(`orb: the dashboard's agent list answered HTTP ${r.status}`)
      return []
    }
    const d = (await r.json()) as AgentLike[] | { agents?: AgentLike[] }
    return (Array.isArray(d) ? d : d.agents || [])
      .map((a) => ({ id: a.id || a.name || "", name: a.name || a.id || "" }))
      .filter((a) => a.id)
  } catch (err) {
    o.log("orb: could not read the dashboard's agent list", err)
    return []
  }
}

async function readThread(): Promise<ThreadMessage[]> {
  if (!thread) return []
  const at = thread.node ? `&node=${encodeURIComponent(thread.node)}` : ""
  const r = await call(`/api/assistant/thread?id=${encodeURIComponent(thread.id)}${at}`)
  if (r.status === 404) return []
  if (!r.ok) throw await errorOf(r)
  return ((await r.json()) as { messages?: ThreadMessage[] }).messages || []
}

async function finalTake(bytes: ArrayBuffer, type: string, ms: number): Promise<void> {
  const mine = ++turn
  const live = (): boolean => mine === turn
  clearRest()
  if (ms < MIN_TALK_MS) return note("Hold the orb while you speak, then let go.")
  o.show({ state: "thinking", ...writingNote(lastEngine, 0) })
  // A long wait never looks stuck: past SLOW_STT_MS the pill says why it may be slow.
  const slow = setTimeout(() => { if (live()) o.show({ state: "thinking", ...writingNote(lastEngine, SLOW_STT_MS) }) }, SLOW_STT_MS)
  try {
    // Waits for a rolling pass still running, so two never run at once (C11).
    // Writing a recording down twice does no harm: kept through a restart (#2731).
    const heard = await kept(() => stt.run(() => transcribe(bytes, type, ms, FINAL_STT_LIMIT_MS)), live, { idempotent: true, onAway: () => clearTimeout(slow) }).finally(() => clearTimeout(slow))
    if (!heard || !live()) return
    const words = heard.value
    if (!words) return note("Nothing was heard.", "Try again a little closer to the microphone.")
    // On a call, the calling agent hears it (#2523), not the Hub chat.
    if (hooks?.active()) return await hooks.words(words, live)
    await askAgent(words, live)
  } catch (err) {
    notSent(err, live)
  }
}

function notSent(err: unknown, live: () => boolean): void {
  if (!live()) return
  if (err instanceof NotTaken) return note(err.note.title, err.note.text, err.note.tone)
  o.log("orb: the message was not sent", err)
  note("Not sent", err instanceof Error ? err.message : String(err), "error")
}

/** "Why?" pressed beside a drawing in Lumen (#3980), or "Explain" beside a part of one (#3993): asked as if it was said.
 *  On a call, the calling agent hears it, as it hears words. */
export async function askWhy(part = false): Promise<void> {
  if (recording) return
  const words = part ? "Explain this." : "Why?"
  const live = newTurn()
  try {
    const moment = o.lumen?.moment?.() ?? ""
    if (hooks?.active()) return await hooks.words(moment ? `${words} [On their screen: ${moment}]` : words, live)
    await askAgent(words, live)
  } catch (err) {
    notSent(err, live)
  }
}

/** The words go to the orb's agent, and its answer is said. */
async function askAgent(words: string, live: () => boolean): Promise<void> {
  const picked = await kept(agentNow, live, { idempotent: true })
  if (!picked || !live()) return
  const agent = picked.value
  if (!agent) return note("No agent to talk to.", "Add an agent on this node first.")
  // The same conversation while the orb talks to the same agent.
  if (thread && thread.agent !== agent.id) thread = null
  const read = await kept(readThread, live, { idempotent: true })
  if (!read || !live()) return
  const before = read.value.length
  // Its newest phrase; all of it on hover or focus (#2723).
  o.show({ state: "thinking", title: agent.name, text: newestPhrase(words), full: words , agent: true })
  // What is on the screen as the question is asked, not when it is sent again.
  const moment = o.lumen?.moment?.() ?? ""
  const sendWords = async (): Promise<void> => {
    const r = await call("/api/assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId: thread?.id, agentId: agent.id, node: thread?.node, message: words, spoken: true, ...(o.lumen?.draws() ? { draws: true } : {}), ...(moment ? { context: { drawing: moment } } : {}) }),
    })
    if (!r.ok) throw await errorOf(r)
    const d = (await r.json()) as { threadId?: string; node?: string; error?: string }
    if (d.error || !d.threadId) throw new Error(d.error || "The node gave no conversation.")
    thread = { id: d.threadId, node: d.node || thread?.node, agent: agent.id }
  }
  // Sent again only when it cannot have been taken; an unsure send in a
  // known conversation is looked for there first, so it never goes twice.
  const taken = thread
    ? async (): Promise<boolean> => (await readThread()).slice(before).some((m) => m.role === "user" && String(m.content || "").trim() === words)
    : undefined
  const sent = await kept(sendWords, live, { idempotent: false, taken, back: () => o.show({ state: "thinking", title: agent.name, text: newestPhrase(words), full: words , agent: true }) })
  if (!live() || (!sent && !taken)) return
  await answer(agent.name, before, words, live)
}

async function answer(name: string, before: number, words: string, live: () => boolean): Promise<void> {
  const t0 = Date.now()
  // The waiting notice on the pill now: shown again only when it changes,
  // so a long one keeps reading across polls instead of restarting (#2597).
  let noticeShown = ""
  // The step the agent is on while it is silent (#2838), shown when it changes.
  let doingShown = ""
  while (live() && Date.now() - t0 < ANSWER_LIMIT_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS))
    if (!live()) return
    // A restart while the agent works: reads wait for AgentX, then go on (#2731).
    const read = await kept(readThread, live, { idempotent: true, during: "answer", back: () => {
      noticeShown = ""
      doingShown = ""
      o.show({ state: "thinking", title: name , agent: true })
    } })
    if (!read || !live()) return
    const a = answerOf(read.value, before + 1)
    // The server's plain line, whole (#2598): never the tail of it.
    if (a.kind === "failed") return note(`${name} could not answer`, a.why, "error")
    if (a.kind === "notice") return note(name, a.text, "notice")
    if (a.kind === "working") {
      // The agent's words as they come, while it works; before it starts,
      // why it waits (room on the machine, an upgrade).
      if (a.partial) {
        noticeShown = ""
        o.show({ state: "thinking", title: name, text: newestPhrase(a.partial) , agent: true })
      } else if (a.notice && a.notice !== noticeShown) {
        noticeShown = a.notice
        // heldLine and the upgrade-hold line run past PHRASE_MAX: read them whole.
        o.show({ state: "thinking", title: name, text: a.notice, tone: "notice", phrases: readingOf(a.notice) , agent: true })
      } else if (!a.notice && a.doing && a.doing !== doingShown) {
        doingShown = a.doing
        o.show({ state: "thinking", title: name, text: a.doing , agent: true })
      }
      continue
    }
    // "What I asked" (#2724): the recap the daemon kept with the question.
    const asked = askedOf(read.value, before, words)
    await speak(name, a.text, live, asked, a.draw)
    if (a.more && live()) await followDraw(name, a.text, before, live, asked)
    return
  }
  if (live()) note(`${name} is still working`, "The answer will be in the Hub.")
}

/** The answer is being said while its drawing is still written (#3967): the
 *  drawing goes to Lumen when it comes. The voice never waits for it. */
async function followDraw(name: string, said: string, before: number, live: () => boolean, asked: OrbAsked | null): Promise<void> {
  const t0 = Date.now()
  while (live() && Date.now() - t0 < ANSWER_LIMIT_MS) {
    await new Promise((r) => setTimeout(r, DRAW_POLL_MS))
    if (!live()) return
    let messages: ThreadMessage[]
    try {
      messages = await readThread()
    } catch (err) {
      o.log("orb: the answer's drawing could not be read; its words stay", err)
      return
    }
    const a = answerOf(messages, before + 1)
    if (a.kind === "done" && a.more) continue
    if (!live()) return
    if (a.kind !== "done") return o.log(`orb: no drawing came with the answer (${a.kind})`)
    // The agent went on after all: what it wrote last is the answer, said next.
    if (a.text.trim() !== said.trim()) {
      // Heard once: only what comes after the words already said (#3967).
      const goesOn = a.text.trim().startsWith(said.trim())
      if (goesOn && a.draw) giveDraw(a.draw)
      while (live() && playTurn === turn) await new Promise((r) => setTimeout(r, DRAW_POLL_MS))
      if (!live()) return
      if (goesOn) await speak(name, a.text.trim().slice(said.trim().length).trim(), live, asked)
      else await speak(name, a.text, live, asked, a.draw)
      return
    }
    if (a.draw) giveDraw(a.draw)
    return
  }
}

/** To Lumen now when the words are heard, else with their start. */
function giveDraw(draw: unknown): void {
  if (saying) sayingDraw = draw
  else if (!o.lumen?.drawing(draw)) o.log("orb: the drawing came after the answer was said")
}

async function speak(name: string, text: string, live: () => boolean, asked: OrbAsked | null = null, draw: unknown = null): Promise<void> {
  // Heard once: Lumen may have just said this very answer itself.
  if (o.lumen && !(await o.lumen.turn(text, live))) {
    if (live()) o.show({ state: "idle" })
    return
  }
  // All of the answer, phrase by phrase (#2597), in step with the voice
  // (#2708): the page holds the first phrase until the audio starts.
  o.show({ state: "speaking", title: name, text, phrases: readingOf(text), voiced: true, agent: true, ...(asked ? { asked } : {}) })
  let r: Response | null = null
  try {
    r = await call("/api/assistant/voice/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId: thread?.id, node: thread?.node, text: text.slice(0, 8000) }),
    })
  } catch (err) {
    // The dashboard went away after the answer came (#2731): the system's voice says it.
    if (!(err instanceof NotTaken)) throw err
  }
  if (!live()) return
  const type = r?.headers.get("content-type") || ""
  if (r?.ok && type.startsWith("audio/")) {
    const audio = await r.arrayBuffer()
    if (!live()) return
    playTurn = turn
    saying = text
    sayingDraw = draw
    o.send("orb:play", { audio, type, text })
    return
  }
  const d = ((await r?.json().catch(() => ({}))) ?? {}) as { fallback?: string; text?: string }
  if (!live()) return
  // No voice on the node: the system's own voice says it (orb page).
  playTurn = turn
  saying = text
  sayingDraw = draw
  o.send("orb:play", { text: d.text || text, system: true })
}

export function setupOrbVoice(opts: OrbVoiceOptions): void {
  o = {
    ...opts,
    show: (view) => {
      const v = hooks ? hooks.decorate(view) : view
      shownState = v.state
      opts.show(v)
    },
  }
  // A rolling pass (C11). Every ask gets one reply, with the page's pass id,
  // so the page is never left waiting: the words, or null when the pass was
  // dropped (another pass still runs), failed, or belongs to an older turn.
  ipcMain.on("orb:partial", (e, bytes: unknown, type: unknown, ms: unknown, id: unknown) => {
    if (!o.isOrb(e)) return
    if (!(bytes instanceof ArrayBuffer) || typeof type !== "string" || !Number.isFinite(ms)) return o.send("orb:partial", null, id)
    const mine = turn
    const pass = stt.tryRun(() => transcribe(bytes, type, ms as number, ROLLING_STT_LIMIT_MS))
    if (!pass) return o.send("orb:partial", null, id)
    pass.then(
      (text) => o.send("orb:partial", mine === turn ? newestPhrase(text) : null, id),
      (err) => {
        o.log("orb: a rolling pass failed", err)
        o.send("orb:partial", null, id) // the page keeps the meter
      },
    )
  })
  ipcMain.on("orb:final", (e, bytes: unknown, type: unknown, ms: unknown) => {
    if (!o.isOrb(e)) return
    recording = false
    if (!(bytes instanceof ArrayBuffer) || typeof type !== "string" || !Number.isFinite(ms)) return
    void finalTake(bytes, type, ms as number)
  })
  // The person pressed again, or tapped the orb to stop: older work drops its result.
  // `quiet`: the page shows its own words (the microphone failed, #2726), so
  // the pill is not put back to rest over them. The orb is still at rest:
  // an answer cut short must not keep voiceBusy() true.
  ipcMain.on("orb:cancel", (e, quiet: unknown) => {
    if (!o.isOrb(e)) return
    turn++
    dropSaid()
    recording = false
    clearRest()
    if (quiet === true) shownState = "idle"
    else o.show({ state: "idle" })
  })
  // A new recording: whatever the orb was doing for the last one stops.
  ipcMain.on("orb:begin", (e) => {
    if (!o.isOrb(e)) return
    turn++
    dropSaid()
    recording = true
    clearRest()
  })
  // The answer's sound started: Lumen runs its words from here. A call's
  // voice is not an answer, so `saying` is empty then.
  ipcMain.on("orb:playing", (e) => {
    if (!o.isOrb(e) || !saying || playTurn !== turn) return
    o.lumen?.started(saying, sayingDraw ?? undefined)
    saying = ""
    sayingDraw = null
  })
  // The voice ended. The pill followed it (#2708), so its last phrase is up:
  // the pill rests now.
  ipcMain.on("orb:played", (e) => {
    if (!o.isOrb(e)) return
    // Only the end of the turn now playing counts: a late end of an older
    // play must not rest a newer turn (#2597).
    if (playTurn !== turn) return
    playTurn = -1
    saying = ""
    sayingDraw = null
    o.lumen?.ended()
    // On a call the pill rests on the call and the orb listens again (#2523).
    if (hooks?.active()) {
      clearRest()
      o.show({ state: "idle" })
      return hooks.played()
    }
    clearRest()
    o.show({ state: "idle" })
  })
}
