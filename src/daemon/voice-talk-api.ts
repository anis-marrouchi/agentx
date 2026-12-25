// Talk mode, live lessons and task narration on the daemon (see
// src/voice/talk.ts, live-teach.ts, narrator.ts). One voice session at a
// time — a talk or a lesson — since they share the host's speakers; the
// /talk/hush and /talk/door routes (Option-Space) reach whichever runs.
//
//   POST /talk        {agents: [a, b], topic, context?, maxTurns?}  start one;
//                     either agent may live on a mesh peer
//   GET  /talk        the active talk (or {active: false})
//   POST /voice/hush  the door (Option-Space): whatever is speaking stops —
//                     a talk, a lesson, narration, a spoken answer — and the
//                     speaking queue holds: its cut line plays again after
//                     the listener's turn. A talk or lesson is held, not
//                     ended: it waits for the words. Returns what was speaking:
//                     {active, kind, agentId}; kind "queue" for a queued line.
//   POST /voice/stop  the same silence, for a hotkey, menu, Siri or a
//                     Shortcut; the queue is emptied, nothing waits, and
//                     the floor is taken back from whoever holds it.
//   POST /voice/door  {text}  the listener spoke and the queue resumes: a
//                     talk or lesson answers it first; "stop" ends it,
//                     silences the narrated task, and empties the queue.
//                     409 when nothing takes the words (ask instead).
//   /talk/hush and /talk/door are the same routes, kept for older clients.
//   POST /talk/stop
//   POST /teach/live  {agent, goal, mode?: teach | watch | act, app?}  a live
//                     lesson on `app`, or on the app in front as it starts
//   GET  /narration   runtime switches
//   POST /narration   {agentId? | taskId?, on: true | false | null}
//
// Same gate as /ask: each of these makes the host speak.

import { appendActionClocks } from "@/voice/action-clocks"
import type { DaemonConfig } from "@/daemon/config"
import { Talk, isStop, type TalkSpeaker } from "@/voice/talk"
import { Narrator } from "@/voice/narrator"
import { stopAllSpeakers, type Utterance } from "@/voice/speaker"
import { SpeechOut, type QueueView } from "@/voice/speaking-queue"
import { createLineModel, talkKey, type LineModel } from "@/voice/talk-model"
import { resolveAgentVoice, talkSpeaker, voiceRef, type VoiceIntroTracker, type VoiceSettings } from "@/voice/agent-voice"
import { LiveTeach, type TeachDeps, type TeachMode } from "@/voice/live-teach"
import { CharacterPresence, GuideFeed } from "@/voice/guide"
import { Floor, type FloorDeps, type FloorView } from "@/voice/floor"
import { PresenceHost, type PresenceHostDeps } from "@/daemon/voice-presence"

export { talkSpeaker }
import { NARRATOR_SYSTEM } from "@/voice/narrator"
import { judgeFigures, recordUnsourcedFigure, refsIn } from "@/gates/unsourced-figure"

type Agents = DaemonConfig["agents"]
export type Reply = { status: number; body: unknown }

/** Swapped in tests: no real model process, no real audio or screen. */
export interface VoiceTalkDeps {
  speech?: SpeechOut
  model?: (system: string) => LineModel
  presence?: PresenceHostDeps
  /** A talk participant from a mesh peer, when the id is not local. */
  remote?: (agentId: string, introduce: boolean) => TalkSpeaker | undefined
  /** The global voice settings (agentx.json `voice`), read per line so a
   *  change applies to the next one. */
  voiceSettings?: () => VoiceSettings
  /** Where each lesson action's six clocks are kept (#3382); none without it. */
  actionLog?: string
  /** Silence every speaker on the host, not only this daemon's. */
  stopSpeakers?: () => void
  /** The listener stopped things: by voice, a stop button or Esc twice (#3718). */
  onStop?: (how: string) => void
  /** Called when a live lesson ends with the ms timestamp when it started (#3776). */
  onLessonEnd?: (startedAt: number) => void
  /** Told of every change to the speaking queue. */
  onQueue?: (view: QueueView) => void
  /** Told of every change to the floor. */
  onFloor?: (view: FloorView) => void
  floor?: Pick<FloorDeps, "now" | "alive">
}

type VoiceSession = Talk | LiveTeach
/** How long a planner started ahead of a lesson waits for one. */
const WARM_MS = 30_000

export class VoiceTalkService {
  readonly speech: SpeechOut
  readonly narrator: Narrator
  readonly presence: PresenceHost
  /** Where an agent sends the character to show something (#482). */
  readonly guide = new GuideFeed()
  /** Who may speak and show a bubble (#924): the queue is reserved for
   *  its holder, and a talk or lesson does not start while it is held. */
  readonly floor: Floor
  private floorId: string | null = null
  private session: VoiceSession | null = null
  /** The narrated task the last hush silenced, until the listener speaks. */
  private hushed: { taskId: string; agentId: string } | null = null
  /** The last hush held queued lines: a bare "stop" then drops them. */
  private heldQueue = false
  /** Bumped by every hush and stop: the listener spoke over what was
   *  running. A turn's early line (turnLine) from before it is not said. */
  private cutCount = 0
  /** Early lines queued for a turn still running: the next cut drops them. */
  private turnLines = new Set<string>()
  private model: (system: string) => LineModel
  /** A lesson planner started while the presence seat decides (#3382). */
  private warm: { system: string; key: string; model: LineModel; timer: NodeJS.Timeout } | null = null
  private remote: NonNullable<VoiceTalkDeps["remote"]>
  private settings: () => VoiceSettings
  private stopSpeakers: () => void
  private onStop: (how: string) => void
  private onLessonEnd?: (startedAt: number) => void

  private actionLog?: string

  constructor(
    private agents: () => Agents,
    private intros: VoiceIntroTracker,
    private log: (msg: string) => void = () => {},
    deps: VoiceTalkDeps = {},
  ) {
    this.speech = deps.speech ?? new SpeechOut()
    this.actionLog = deps.actionLog
    if (deps.onQueue) this.speech.events.onChange = deps.onQueue
    // Every end of a spoken line, with its reason: a line that stops early
    // is otherwise indistinguishable from one that was short (#357).
    this.speech.events.onStopped = (u, reason, ms) =>
      this.log(`[voice] ${u.kind ?? "line"}${u.agentId ? ` (${u.agentId})` : ""} ${reason} after ${(ms / 1000).toFixed(1)}s, ${u.text.length} chars`)
    this.model = deps.model ?? ((system) => createLineModel({ system, ...this.settings().talk, log: this.log }))
    this.remote = deps.remote ?? (() => undefined)
    this.stopSpeakers = deps.stopSpeakers ?? (() => stopAllSpeakers())
    this.onStop = deps.onStop ?? (() => {})
    this.onLessonEnd = deps.onLessonEnd
    const settings: () => VoiceSettings = deps.voiceSettings ?? (() => ({}))
    this.settings = settings
    this.floor = new Floor({
      ...deps.floor,
      settings: () => settings().floor,
      // A talk or lesson already has the speakers and the screen.
      busy: () => (this.live ? `a ${this.kind(this.live)}` : null),
      onChange: (view, id) => {
        // A renewal changes the time only.
        const renewed = !!id && id === this.floorId
        this.floorId = id
        if (id) this.speech.reserve(id)
        // Taken back or timed out: the holder has no more to say here.
        else this.speech.release(view.ended === "owner" || view.ended === "expired")
        if (renewed) { /* nothing new to say */ } else if (view.held) {
          this.log(`[floor] held by ${view.holder} until ${new Date(view.expiresAt!).toISOString()}${view.sound ? ", plays sound" : ""}${view.hide ? ", character and bubbles hidden" : ""}`)
          // The character goes home: only the holder sends it from here.
          this.guide.home()
        } else this.log(`[floor] free (${view.ended})`)
        deps.onFloor?.(view)
      },
    })
    this.presence = new PresenceHost(agents, log, {
      voiceSettings: settings,
      character: (id) => settings().look === "character" && this.guide.listening ? new CharacterPresence(this.guide, id) : null,
      ...deps.presence,
    })
    this.narrator = new Narrator({
      speech: this.speech,
      model: () => this.model(NARRATOR_SYSTEM),
      modelKey: () => talkKey(settings().talk),
      voiceOf: (id) => {
        const agent = this.agents()[id]
        if (!agent) return null
        const v = resolveAgentVoice(id, this.agents(), this.settings())
        return { name: v.name, voice: voiceRef(v), style: v.style, narrate: agent.voice?.narrate ?? "off" }
      },
    })
  }

  handle(method: string, path: string, body: Record<string, unknown>): Reply {
    const talk = this.live
    switch (`${method} ${path}`) {
      case "GET /talk":
        return { status: 200, body: talk ? this.view(talk) : { active: false } }
      case "POST /talk":
        return this.start(body)
      case "POST /teach/live": {
        const agentId = String(body.agent ?? body.agentId ?? "")
        const goal = String(body.goal ?? "").trim()
        const mode = String(body.mode ?? "teach") as TeachMode
        if (!goal || !["teach", "watch", "act"].includes(mode)) return { status: 400, body: { error: "Required: agent, goal, and mode teach | watch | act" } }
        if (!this.agents()[agentId]) return { status: 404, body: { error: `Unknown agent: ${agentId}` } }
        return this.startLesson(agentId, goal, mode, String(body.app ?? "").trim() || undefined)
      }
      case "POST /talk/hush":
      case "POST /voice/hush":
        return this.hush()
      case "POST /voice/stop": {
        this.onStop("the voice stop")
        // A talk hushed by the door waits for the words; a stop ends it too.
        const talk = this.live
        const reply = this.hush()
        talk?.stop("stopped")
        this.speech.stop()
        this.hushed = null
        this.heldQueue = false
        // The owner's stop is above any holder: the floor is theirs again.
        const revoked = this.floor.revoke()
        return { status: reply.status, body: { ...(reply.body as object), active: false, ...(revoked ? { floorRevoked: true } : {}) } }
      }
      case "POST /talk/door":
      case "POST /voice/door": {
        const text = String(body.text ?? "").trim()
        if (!text) return { status: 400, body: { error: "Required: text" } }
        return this.door(text)
      }
      case "POST /talk/stop":
        this.onStop("the voice stop")
        talk?.stop("stopped")
        return { status: 200, body: { active: false } }
      case "GET /narration":
        return { status: 200, body: this.narrator.status() }
      case "POST /narration": {
        const on = body.on === null ? null : body.on === true ? true : body.on === false ? false : undefined
        const agentId = body.agentId ? String(body.agentId) : undefined
        const taskId = body.taskId ? String(body.taskId) : undefined
        if (on === undefined || (!agentId && !taskId)) return { status: 400, body: { error: "Required: agentId or taskId, and on: true | false | null" } }
        if (agentId && !this.agents()[agentId]) return { status: 404, body: { error: `Unknown agent: ${agentId}` } }
        this.narrator.set({ agentId, taskId }, on)
        return { status: 200, body: this.narrator.status() }
      }
      default:
        return { status: 404, body: { error: "Not found" } }
    }
  }

  /** The door opens: everything this daemon is saying stops at once. A
   *  talk or lesson only pauses, and so does the speaking queue: the words
   *  that follow are for it, and only "stop" or /voice/stop ends it. The
   *  queued line that was cut is dropped; the ones behind it wait. A
   *  lesson no words follow ends by itself (see LiveTeach.waitOutHush). */
  hush(): Reply {
    this.cut()
    const live = this.live
    live?.hush()
    const queued = this.speech.view()
    const line = queued.playing ?? queued.waiting[0] ?? null
    this.speech.pause()
    // The listener talked over this line: it is not said again (#3369).
    if (queued.playing) this.speech.skip(queued.playing.id)
    this.heldQueue = !!line
    this.stopSpeakers()
    const narrated = this.narrator.hush()
    this.hushed = live ? null : narrated
    const kind = live ? this.kind(live) : narrated ? "narration" : line ? "queue" : null
    const agentId = live ? this.agentOf(live) : narrated?.agentId ?? line?.agentId ?? null
    this.log(`[door] hush → ${kind ? `${kind}${agentId ? ` (${agentId})` : ""}` : "nothing was speaking"}`)
    return { status: 200, body: { active: !!live && live.state !== "ended", kind, agentId } }
  }

  /** The mark of a turn starting now, for turnLine. */
  get cuts(): number { return this.cutCount }

  /** Queue a line a running turn says before its answer (a voice turn's
   *  first line, src/voice/first-line.ts). Not said when the listener has
   *  hushed or stopped since `since` (this.cuts when the turn began): the
   *  app then drops the turn's answer, so its first line goes too. A line
   *  already queued is dropped by the next cut. False when not queued. */
  turnLine(u: Utterance, since: number): boolean {
    if (since !== this.cutCount) return false
    const { item, done } = this.speech.enqueue(u)
    this.turnLines.add(item.id)
    void done.finally(() => this.turnLines.delete(item.id))
    return true
  }

  /** The pointer's line in talk mode (#3397): only while a talk or lesson
   *  is live and nothing else is being said or waiting to be. */
  sayPointed(agentId: string, text: string): boolean {
    if (!this.live || this.speech.busy || this.speech.paused || !this.agents()[agentId]) return false
    void this.speech.say({ agentId, text, voice: voiceRef(resolveAgentVoice(agentId, this.agents(), this.settings())), kind: "line" })
    return true
  }

  private cut(): void {
    this.cutCount++
    for (const id of this.turnLines) this.speech.skip(id)
    this.turnLines.clear()
  }

  /** What the listener said through the door. */
  door(text: string): Reply {
    const live = this.live
    const narrated = this.hushed
    const heldQueue = this.heldQueue
    this.hushed = null
    this.heldQueue = false
    this.narrator.release()
    const stop = isStop(text)
    if (stop) this.onStop("stop said")
    if (stop) this.speech.stop()
    else this.speech.resume()
    const quote = `"${text.slice(0, 80)}"`
    if (live) {
      live.door(text)
      this.log(`[door] ${quote} → ${this.kind(live)}${live.state === "ended" ? " (ended)" : ""}`)
      return { status: 200, body: { active: live.state !== "ended", kind: this.kind(live), handled: true } }
    }
    if (narrated && stop) {
      this.narrator.set({ taskId: narrated.taskId }, false)
      this.log(`[door] ${quote} → narration of ${narrated.taskId} off`)
      return { status: 200, body: { active: false, kind: "narration", handled: true } }
    }
    if (heldQueue && stop) {
      this.log(`[door] ${quote} → speaking queue emptied`)
      return { status: 200, body: { active: false, kind: "queue", handled: true } }
    }
    this.log(`[door] ${quote} → nothing to take it; the client asks the agent`)
    return { status: 409, body: { active: false, handled: false, error: "No talk or lesson is running" } }
  }

  close(): void {
    this.dropWarm()
    this.session?.stop("daemon stopping")
    this.floor.close()
    this.narrator.close()
    this.presence.close()
  }

  /** The running talk or lesson, if any. */
  get live(): VoiceSession | null {
    return this.session && this.session.state !== "ended" ? this.session : null
  }

  /**
   * Start the planner a lesson for this agent would use, while the
   * presence seat decides whether the turn is one (#3382): a cold planner
   * took seconds before its first word, and the seat's wait hides them. An
   * unused one is closed after WARM_MS; it costs a process, not a model call.
   */
  warmLesson(agentId: string): void {
    if (this.live) return
    const system = this.presence.lessonSystem(agentId)
    const key = talkKey(this.settings().talk)
    if (this.warm?.system === system && this.warm.key === key) return
    this.dropWarm()
    const timer = setTimeout(() => this.dropWarm(), WARM_MS)
    timer.unref?.()
    this.warm = { system, key, model: this.model(system), timer }
  }

  private dropWarm(): void {
    if (!this.warm) return
    clearTimeout(this.warm.timer)
    this.warm.model.close()
    this.warm = null
  }

  /** The warm planner when it was started for this prompt, on the model and
   *  effort set now (#3833), else a new one. */
  private takeModel(system: string): LineModel {
    const w = this.warm
    if (w && w.key !== talkKey(this.settings().talk)) this.dropWarm()
    if (!this.warm || w?.system !== system) return this.model(system)
    clearTimeout(w.timer)
    this.warm = null
    return w.model
  }

  /** Start a live lesson; used by POST /teach/live and by voice turns the
   *  presence-mode seat routes to teach, watch or act (with the turn's app). */
  startLesson(agentId: string, goal: string, mode: TeachMode, app?: string): Reply {
    if (this.live) return { status: 409, body: { error: "A talk or lesson is already running", ...this.view(this.live) } }
    const held = this.floorHeld()
    if (held) return held
    const lesson = this.presence.lesson(agentId, goal, mode, this.speech, (system) => this.takeModel(system), app)
    const log = this.logLesson(lesson)
    this.session = lesson
    void lesson.run()
    log(`${agentId} (${mode}): ${goal.slice(0, 100)}`)
    return { status: 201, body: this.view(lesson) }
  }

  /** A caption talk's act loop (#3668): nothing goes to the speaking queue,
   *  its lines go to the panel, and its bubble stays empty (#3765). The
   *  talk runs it; the floor stays free. */
  captionLesson(agentId: string, goal: string, speech: TeachDeps["speech"]): LiveTeach {
    const lesson = this.presence.lesson(agentId, goal, "act", speech, (system) => this.takeModel(system), undefined, true)
    this.logLesson(lesson)(`${agentId} (caption): ${goal.slice(0, 100)}`)
    return lesson
  }

  /** The daemon log has no times of its own, and a lesson that shows
   *  nothing for 40 s needs them: each line is stamped, and a step says
   *  how long its screen read and its plan took. */
  private logLesson(lesson: LiveTeach): (msg: string) => void {
    const startedAt = Date.now()
    const log = (msg: string) => this.log(`[teach] ${new Date().toISOString()} ${msg}`)
    lesson.on((e) => {
      if (e.type === "step") {
        const took = e.planMs === undefined ? "" : ` (screen ${e.readMs} ms, plan ${e.planMs} ms)`
        log(`${e.n}. ${e.action}${e.target ? ` "${e.target.slice(0, 60)}"` : ""}: ${e.say}${took}`)
      } else if (e.type === "timing") {
        if (this.actionLog) appendActionClocks(e.row, this.actionLog, log)
      } else if (e.type === "acted" && e.error) log(`action refused: ${e.error}`)
      // One per step of the agent's own (#3612); never what the screen says.
      else if (e.type === "effect") log(`${e.n}. effect: ${e.effect}`)
      else if (e.type === "replanned") log(`replanning: ${e.reason}`)
      else if (e.type === "error") log(`error: ${e.error}`)
      else if (e.type === "end") {
        log(`ended (${e.reason})`)
        this.onLessonEnd?.(startedAt)
      }
    })
    return log
  }

  private start(body: Record<string, unknown>): Reply {
    if (this.live) return { status: 409, body: { error: "A talk or lesson is already running", ...this.view(this.live) } }
    const held = this.floorHeld()
    if (held) return held
    const ids =Array.isArray(body.agents) ? body.agents.map(String) : []
    const topic = String(body.topic ?? "").trim()
    const agents = this.agents()
    if (ids.length !== 2 || ids[0] === ids[1] || !topic) return { status: 400, body: { error: "Required: agents (two different ids) and topic" } }
    // Either side may be a mesh agent: its persona comes from its agent
    // card and its voice is spoken here.
    const session = "talk"
    const speakerOf = (id: string) => {
      const introduce = this.intros.needsIntro(session, id)
      return agents[id] ? talkSpeaker(id, agents, introduce, this.settings()) : this.remote(id, introduce)
    }
    const found = ids.map(speakerOf)
    const unknown = ids.filter((_, i) => !found[i])
    if (unknown.length) return { status: 404, body: { error: `Unknown agent: ${unknown.join(", ")}` } }
    const speakers = found as [TalkSpeaker, TalkSpeaker]
    const talk = new Talk({
      topic, speakers, speech: this.speech,
      context: body.context ? String(body.context) : undefined,
      maxTurns: Math.max(2, Math.min(40, Number(body.maxTurns) || 10)),
      listener: this.settings().listener,
      model: (_s, system) => this.model(system),
    })
    // #2646: numbers named as an issue or PR anywhere in the talk are refs.
    const refs = new Set(refsIn(`${topic} ${body.context ?? ""}`))
    talk.on((e) => {
      if (e.type === "line") {
        this.intros.spoke(session, e.agentId)
        this.log(`[talk] ${e.name}: ${e.text}`)
        // #2646: talk agents have no tools, so every figure needs a named source or a guess label.
        const figures = judgeFigures(e.text, 0, refs)
        for (const r of refsIn(e.text)) refs.add(r)
        if (figures.flag) recordUnsourcedFigure({ agentId: e.agentId, surface: "talk", where: talk.id, figures: figures.figures })
      }
      else if (e.type === "door") for (const r of refsIn(e.text)) refs.add(r)
      else if (e.type === "gap") this.log(`[talk] gap ${e.ms} ms`)
      else if (e.type === "error") this.log(`[talk] error: ${e.error}`)
      else if (e.type === "end") this.log(`[talk] ended (${e.reason})`)
    })
    this.session = talk
    void talk.run()
    this.log(`[talk] ${speakers[0].name} and ${speakers[1].name} on "${topic.slice(0, 80)}"`)
    return { status: 201, body: this.view(talk) }
  }

  /** A talk or lesson would speak for minutes over the holder: refused. */
  private floorHeld(): Reply | null {
    const floor = this.floor.view()
    return floor.held ? { status: 409, body: { error: `The floor is held by ${floor.holder}`, floor } } : null
  }

  private kind(t: VoiceSession): "talk" | "lesson" { return t instanceof LiveTeach ? "lesson" : "talk" }
  private agentOf(t: VoiceSession): string | null { return t instanceof LiveTeach ? t.agentId : null }

  private view(t: VoiceSession) {
    if (t instanceof LiveTeach) {
      return {
        active: t.state !== "ended", kind: "lesson", id: t.id, state: t.state, step: t.step, saying: t.lastSay,
        agentId: t.agentId, mode: t.mode, goal: t.goal.slice(0, 160), startedAt: t.startedAt,
      }
    }
    const talk = t as { topic?: string; speakerIds?: string[] }
    return {
      active: t.state !== "ended", kind: "talk", id: t.id, state: t.state, startedAt: t.startedAt, transcript: t.transcript, gaps: t.gaps,
      topic: String(talk.topic ?? "").slice(0, 200), agents: talk.speakerIds ?? [],
    }
  }
}
