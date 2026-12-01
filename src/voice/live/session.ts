// --- One live talk: the orb on one side, Qwen Live on the other (#2796 PR 2) ---
//
// The orb (Electron main, PR 3) holds a local WebSocket to /voice/live:
//
//   orb → daemon   binary: 16 kHz mono PCM16LE from the microphone
//                  text:   {"type":"stop"}
//   daemon → orb   binary: 24 kHz mono PCM16LE to play
//                  text:   {"type":"ready"}            the voice is listening
//                          {"type":"flush"}            the person cut in: drop queued audio
//                          {"type":"working","tasks":n} agent runs under way
//                          (Claude voice adds "doing": the step line, #2838)
//                          {"type":"note","text":…}    something went wrong, to say aloud
//                          {"type":"end","reason":…,"fallback":bool}
//
// A task Qwen hands over (client mode) runs as an agent run through `ask`,
// the same path as the orb's calls (/ask), and its answer goes back for the
// voice to tell. Every failure is said: a run that fails or times out is
// told by the voice itself; a lost connection or a refused open is sent as
// a note the orb speaks with the classic voice, and "fallback" tells the
// orb to carry on turn by turn.

import { randomUUID } from "crypto"
import { QwenLive, QwenLiveError, type QwenLiveConfig, type WsFactory } from "./qwen-live"
import type { LiveUsageStore } from "./usage-store"

export interface OrbSocket {
  send(data: string | Buffer): void
  close(code?: number, reason?: string): void
  on(event: "message", fn: (data: Buffer, isBinary: boolean) => void): void
  on(event: "close", fn: () => void): void
}

export interface LiveSessionDeps {
  qwen: QwenLiveConfig
  /** The agent tasks go to: the orb's chosen one. */
  agent: string
  /** Where the talk came from, for the usage count (#2823). */
  via?: "orb" | "phone"
  /** Runs one task as an agent run and gives its answer. */
  ask: (agent: string, message: string, signal: AbortSignal) => Promise<string>
  usage: LiveUsageStore
  log: (line: string) => void
  ws?: WsFactory
  /** Keeps one exchange (the person's words, the voice's answer) in the
   *  agent's chat, so the Hub and the next talk know what was said. */
  record?: (said: string, answer: string) => void
  /** Longest a task may run before the voice says it gave up. */
  taskLimitMs?: number
  now?: () => number
}

/** Longest task answer handed to the voice; the rest is on the Hub. */
export const RESULT_MAX_CHARS = 2000
const TASK_LIMIT_MS = 10 * 60_000
/** Audio sent this recently means the voice is still talking. */
const TALKING_MS = 700

const CLOSED_NOTES: Record<string, string> = {
  connection_lost: "Qwen Live dropped the connection. I'll carry on turn by turn.",
  rate_limited: "Qwen Live is at its request limit, so I'll carry on turn by turn. Try live again in a minute.",
  expired: "The live session reached its time limit. I'll carry on turn by turn.",
  server_error: "Qwen Live failed on its side. I'll carry on turn by turn.",
  remote_hangup: "Qwen Live ended the session. I'll carry on turn by turn.",
}

export class LiveSession {
  readonly id = `live-${randomUUID().slice(0, 8)}`
  private q: QwenLive
  private startedAt: number
  private seconds = 0
  private lastAudioAt = 0
  private flushed = false
  private tasks = new Map<string, AbortController>()
  private ended = false
  /** The exchange being heard and said, until the person speaks again. */
  private heard = ""
  private said = ""

  constructor(private orb: OrbSocket, private d: LiveSessionDeps) {
    const now = d.now ?? Date.now
    this.startedAt = now()
    this.q = new QwenLive(d.qwen, {
      audio: (pcm) => { this.lastAudioAt = now(); this.flushed = false; this.orb.send(pcm) },
      userSpeech: (words) => {
        // The person spoke over the voice: the orb drops what it has queued.
        if (!this.flushed && now() - this.lastAudioAt < TALKING_MS) { this.flushed = true; this.text({ type: "flush" }) }
        // The person speaks again after an answer: that exchange is over.
        if (this.said.trim()) this.keepExchange()
        this.heard += words
      },
      voiceSpeech: (words) => { this.said += words },
      delegation: (t) => void this.runTask(t.id, [t.summary, t.context].filter(Boolean).join("\n\n")),
      usage: (s) => { this.seconds = s },
      closed: (reason) => this.end(reason, true),
    }, d.ws)
    orb.on("message", (data, isBinary) => {
      if (isBinary) { this.q.sendAudio(data); return }
      try { if (JSON.parse(data.toString("utf8"))?.type === "stop") this.stop("close_requested") } catch { /* not ours */ }
    })
    orb.on("close", () => this.stop("close_requested"))
  }

  async start(): Promise<boolean> {
    try {
      await this.q.open()
      this.text({ type: "ready" })
      this.d.log(`[voice-live] ${this.id} open (agent ${this.d.agent}, ${this.d.qwen.region})`)
      return true
    } catch (e) {
      const msg = e instanceof QwenLiveError ? e.message : "Qwen Live could not start."
      this.d.log(`[voice-live] ${this.id} open failed: ${msg}`)
      this.text({ type: "note", text: `${msg} I'll carry on turn by turn.` })
      this.end("open_failed", true)
      return false
    }
  }

  /** Ends the talk from our side: the person stopped, or the settings changed (C5). */
  stop(reason: string): void {
    if (this.ended) return
    this.q.close()
    this.end(reason, false)
  }

  get open(): boolean { return !this.ended }

  private async runTask(id: string, message: string): Promise<void> {
    const ac = new AbortController()
    this.tasks.set(id, ac)
    this.text({ type: "working", tasks: this.tasks.size })
    const limit = setTimeout(() => ac.abort(), this.d.taskLimitMs ?? TASK_LIMIT_MS)
    const clock = this.d.now ?? Date.now
    const askedAt = clock()
    let result: string
    try {
      const answer = (await this.d.ask(this.d.agent, message, ac.signal)).trim()
      // How long the person waited for the task: the number #2796 cuts.
      this.d.log(`[voice-live] ${this.id} task ${id} answered in ${clock() - askedAt}ms (${answer.length} chars)`)
      result = answer.length > RESULT_MAX_CHARS ? answer.slice(0, RESULT_MAX_CHARS) + " … (the rest is on the Hub)" : answer || "The agent finished but gave no answer."
    } catch (e: any) {
      result = ac.signal.aborted
        ? "The agent did not finish in time, so this task was stopped. Tell the user it did not work and that they can ask again."
        : `The agent's run failed (${String(e?.message ?? e).slice(0, 200)}). Tell the user it did not work.`
      this.d.log(`[voice-live] ${this.id} task ${id} ${ac.signal.aborted ? "timed out" : "failed"} after ${clock() - askedAt}ms`)
    } finally {
      clearTimeout(limit)
      this.tasks.delete(id)
    }
    if (this.ended) return
    this.q.sendResult(id, result)
    this.text({ type: "working", tasks: this.tasks.size })
  }

  /** Writes the finished exchange to the chat. A failure is logged, never
   *  said: the talk goes on without the record. */
  private keepExchange(): void {
    const said = this.heard.trim(), answer = this.said.trim()
    this.heard = ""
    this.said = ""
    if (!this.d.record || (!said && !answer)) return
    try {
      this.d.record(said, answer)
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} exchange not kept in the chat: ${e?.message ?? e}`)
    }
  }

  private end(reason: string, fromUpstream: boolean): void {
    if (this.ended) return
    this.ended = true
    this.keepExchange()
    for (const ac of this.tasks.values()) ac.abort()
    const note = fromUpstream ? CLOSED_NOTES[reason] : undefined
    if (note) this.text({ type: "note", text: note })
    this.text({ type: "end", reason, fallback: fromUpstream && reason !== "close_requested" })
    try { this.orb.close(1000) } catch { /* already gone */ }
    const now = (this.d.now ?? Date.now)()
    try {
      this.d.usage.record({
        id: this.id, startedAt: new Date(this.startedAt).toISOString(), endedAt: new Date(now).toISOString(),
        seconds: this.seconds, model: this.d.qwen.model, agent: this.d.agent, reason,
        via: this.d.via ?? "orb",
      })
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} usage not saved: ${e?.message ?? e}`)
    }
    this.d.log(`[voice-live] ${this.id} ended: ${reason}, ${this.seconds} s of audio`)
  }

  private text(ev: Record<string, unknown>): void {
    try { this.orb.send(JSON.stringify(ev)) } catch { /* the orb is gone */ }
  }
}
