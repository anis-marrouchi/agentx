// --- What /voice/live needs from the daemon: settings, the agent, /ask (#2796 PR 2) ---
//
// Kept apart from index.ts so the rules are tested without a daemon:
// which engine and key a talk opens with, which agent its tasks go to,
// and the Settings › Voice test (open a session, then close it).

import type { ClaudeEffort } from "../agents/process-registry"
import { gateTranscriber } from "@/voice/silence"
import { InstantQueue, DROPPED } from "@/voice/instant-queue"
import { instantCommand } from "@/voice/instant"
import { AppleModel } from "@/voice/apple-model"
import type { IncomingMessage } from "http"
import type { DaemonConfig } from "./config"
import { LiveSession, type LiveSessionDeps, type OrbSocket } from "@/voice/live/session"
import { QwenLive, QwenLiveError, type QwenLiveConfig, type WsFactory } from "@/voice/live/qwen-live"
import { GeminiLive, GeminiLiveError, type GeminiLiveConfig } from "@/voice/live/gemini-live"
import type { LiveUsageStore } from "@/voice/live/usage-store"
import type { TalkRecordStore } from "@/voice/live/talk-records"
import { callInstructions, geminiInstructions, liveInstructions, personaOf, LIVE_HISTORY_TURNS, NO_ANSWER, type LiveTurn } from "@/voice/live/context"
import type { AssistantStore } from "./assistant-store"
import { ClaudeVoiceSession, TALK_MODEL_RULE, type ClaudeVoiceDeps } from "@/voice/live/claude-voice"
import { earlyAnswers } from "@/voice/live/early-answer"
import { parakeetWorker } from "@/voice/parakeet-worker"
import { CaptionSession, type CaptionDeps } from "@/voice/live/caption"
import type { VoiceGuest } from "@/voice/live/guests"
import { AGENT_MODEL } from "@/voice/providers/claude"
import { VOICE_PROVIDERS, voiceProvider } from "@/voice/providers"
import type { Transcriber } from "@/voice/providers/types"
import { liveJob, liveSttJob, liveTtsJob, type JobChoice } from "@/voice/providers/jobs"
import { providerKey } from "@/voice/providers/keys"
import { startsComputerCall, startsToolCall } from "@/voice/first-line"
import { onWheelTurned } from "@/computer-use/wheel"
import { stepLabelOf } from "@/voice/step-label"
import type { HeldVoice } from "@/daemon/held-input"
import { ProgressFeed, WAITING_STEP_MS, type WorkProgress } from "@/voice/live/work-progress"
import { runLines, type AgentRuns } from "@/voice/live/running"
import { plainWaitReason } from "@/admission/wait-notice"
import { redactSecrets } from "@/agents/memory-trust"
import { withoutPaths } from "@/voice/sentences"
import { DEFAULT_VOICE_ID, resolveAgentVoice } from "@/voice/agent-voice"
import { SPOKEN_VISUAL_PROMPT } from "@/agents/visual-answers"
import { hearingRules, unhear } from "@/voice/pronounce"

/** A talk on /voice/live, whichever engine runs it. */
export type LiveTalk = LiveSession | ClaudeVoiceSession | CaptionSession

/** What caption mode needs from the daemon (#3668): the act loop, its warm
 *  planner, and the text panel. */
export type CaptionRuns = Pick<CaptionDeps, "lesson" | "warm" | "show">

/** What the Claude voice engine needs from the daemon: the agent run, and its stop. */
export type ClaudeVoiceRuns = Pick<ClaudeVoiceDeps, "ask" | "warm" | "cancel" | "work"> & {
  /** The same runs for a talk on the phone: their steps stay off this computer's screens (#3930). */
  onPhone?: ClaudeVoiceRuns
  /** The same runs, never asked for a drawing (#3967): for a voice that says
   *  the answer in its own words, so no drawing could follow it. */
  wordsOnly?: ClaudeVoiceRuns
}

/** A Gemini talk's hand-over as the agent's work run (#3524): its own chat,
 *  every step streamed, stopped with the talk. The whole answer comes back
 *  at the end, as Gemini takes it. */
export function workAsStream(work: NonNullable<ClaudeVoiceRuns["work"]>): NonNullable<LiveSessionDeps["askStream"]> {
  // Gemini hears what each step acted on and found (#3565).
  return (agent, message, on, signal, opts) => work(agent, message, () => on.onTool(), undefined, on.onProgress, signal, true, opts?.rule, on.onChat)
}

/** A Qwen talk's hand-over: the quick streamed run, in a lane of its own (#3767). */
const inLane = (ask: ClaudeVoiceRuns["ask"]): NonNullable<LiveSessionDeps["askStream"]> =>
  (agent, message, on, signal, opts) => ask(agent, message, on, signal, { ...opts, lane: true })

/** What another run's end is called in a talk (#3565), by its channel. */
const RUN_KINDS: Record<string, string> = {
  cron: "a scheduled job", a2a: "a hand-off from another agent", workflow: "a workflow step",
  github: "a GitHub task", gitlab: "a GitLab task", telegram: "a Telegram reply", whatsapp: "a WhatsApp reply",
  discord: "a Discord reply", slack: "a Slack reply", app: "a phone app reply", dashboard: "a Hub chat reply",
}
const RUN_ERROR_MAX = 100

/** One short line for the voice when another of the owner's runs ends
 *  during a Gemini talk (#3565), or null when it is not news: the talk's
 *  own work (its result comes as the hand-over's answer), another voice
 *  talk, a cut-in, an agent this node does not have. It never says how long
 *  the run took (the owner 12-24: "please stop reporting" timings). */
export function otherRunLine(cfg: DaemonConfig, e: { agentId: string; channel: string; chatId: string; error?: string; interrupted?: boolean; stopped?: boolean }): string | null {
  if (e.channel === "voice" || e.interrupted || !cfg.agents[e.agentId]) return null
  const name = cfg.agents[e.agentId]?.name || e.agentId
  const job = e.channel === "cron" ? e.chatId.replace(/^cron:/, "") : ""
  const kind = job && /^[\w-]{1,40}$/.test(job) ? `the scheduled job ${job}` : RUN_KINDS[e.channel] ?? "a run"
  if (e.stopped) return `${name} stopped ${kind}.`
  if (!e.error) return `${name} finished ${kind}.`
  const why = withoutPaths(redactSecrets(e.error)).replace(/\s+/g, " ").trim()
  return `${name} failed ${kind}: ${why.length > RUN_ERROR_MAX ? why.slice(0, RUN_ERROR_MAX - 1) + "…" : why}.`
}

/** What a request's move to each job state is called in a talk (#3565).
 *  `working` and `continue` are not news: the run's own steps say them. */
const REQUEST_MOVES: Record<string, string> = {
  done: "is done", dropped: "was dropped", blocked: "is blocked", waiting: "is waiting", stalled: "has stalled",
}
const REQUEST_WHAT_MAX = 80

/** One short line for the voice when one of the owner's requests changes
 *  state during a Gemini talk (#3565), or null when it is not news: a move
 *  to working, the talk's own request, an agent this node does not have. */
export function requestStateLine(cfg: DaemonConfig, r: { agentId: string; channel: string; headline?: string | null; text: string }, to: unknown): string | null {
  const verb = typeof to === "string" ? REQUEST_MOVES[to] : undefined
  if (!verb || r.channel === "voice" || !cfg.agents[r.agentId]) return null
  const name = cfg.agents[r.agentId]?.name || r.agentId
  const what = withoutPaths(redactSecrets(r.headline || r.text)).replace(/\s+/g, " ").trim()
  if (!/\w/.test(what)) return `A request of ${name} ${verb}.`
  return `${name}'s request "${what.length > REQUEST_WHAT_MAX ? what.slice(0, REQUEST_WHAT_MAX - 1) + "…" : what}" ${verb}.`
}

/** A provider's key as this daemon has it loaded (#2859); tests swap it. */
export type KeyOf = (provider: string) => string | null

/** Qwen's settings when a live talk can open, or why it cannot. The live
 *  job (#2859) picks the engine, its voice model and its voice. */
export function liveConfigOf(config: DaemonConfig): QwenLiveConfig | { refuse: string } {
  const job = liveJob(config.voice)
  if (job.provider === "system") return { refuse: "Live voice is off: Settings › Voice has the classic engine." }
  if (job.provider !== "qwen") return { refuse: `${voiceProvider(job.provider)?.label ?? job.provider} cannot run a live talk.` }
  const q = config.voice.live.qwen
  if (!q.apiKey || !q.workspace) return { refuse: "Qwen Live needs its key and workspace in Settings › Voice." }
  return {
    apiKey: q.apiKey, workspace: q.workspace, region: q.region, model: q.model,
    ...(job.set ? { voiceModel: job.model } : {}),
    ...(job.voice ? { voice: job.voice } : {}),
  }
}

/** Gemini Live's settings when the live job picks it (#3449), or why a talk cannot open. */
export function geminiConfigOf(config: DaemonConfig, keyOf: KeyOf = (id) => providerKey(config.voice, id)): GeminiLiveConfig | { refuse: string } {
  const job = liveJob(config.voice)
  const apiKey = keyOf("gemini")
  if (!apiKey) return { refuse: "Gemini Live needs its key in Settings › Voice." }
  return { apiKey, model: job.model, ...(job.voice ? { voice: job.voice } : {}) }
}

/** True when a reload must end open talks (C5): the engine, key, workspace,
 *  region or model changed. The key is compared as loaded, so a new key in
 *  .env behind the same `${QWEN_LIVE_API_KEY}` counts too (review N1). */
export function liveSettingsChanged(prev: DaemonConfig, next: DaemonConfig): boolean {
  const of = (c: DaemonConfig) => JSON.stringify([c.voice?.live ?? null, c.voice?.jobs ?? null, c.voice?.providers ?? null])
  return of(prev) !== of(next)
}

/** The orb's chosen agent (?agent=), when it is one of ours; else the node's default. */
export function liveAgentOf(config: DaemonConfig, url: string | undefined): string {
  const asked = new URL(url ?? "/", "http://x").searchParams.get("agent") ?? ""
  if (asked && config.agents[asked]) return asked
  return config.node.defaultAgent || Object.keys(config.agents)[0] || ""
}

/** Qwen Live voices of each sound, checked on the live endpoint 2026-11-30
 *  (3.1 realtime-flash): median pitch daniel 117 Hz, hannah 195 Hz. Sent
 *  nothing, Qwen speaks longanqian_v3.1, a woman's voice (261 Hz). */
export const QWEN_LIVE_MALE_VOICE = "daniel"
export const QWEN_LIVE_FEMALE_VOICE = "hannah"

/** The voice an agent speaks with in a live talk: its own `voice.qwen`,
 *  else a woman's voice when its `voice.gender` is female, else a man's. */
export function liveVoiceOf(config: DaemonConfig, agent: string): string {
  const v = config.agents[agent]?.voice
  if (v?.qwen) return v.qwen
  return v?.gender === "female" ? QWEN_LIVE_FEMALE_VOICE : QWEN_LIVE_MALE_VOICE
}

/** One task, run through this daemon's own /ask: the orb's call path. */
export function askVia(askUrl: string) {
  return async (agent: string, message: string, signal: AbortSignal): Promise<string> => {
    const r = await fetch(askUrl, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, agent, session: "voice-live", live: true }),
    })
    const data: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(typeof data?.error === "string" ? data.error : `ask answered ${r.status}`)
    return String(data?.full ?? data?.text ?? "")
  }
}

/** The question a delivered answer is kept under in the Hub chat, after
 *  the agent ended an idle talk (#3076). */
export const VOICE_WORK_QUESTION = "(Work from the voice talk, finished after the talk ended)"
/** The question a late result is kept under when it arrives in an open talk (#3346). */
export const VOICE_WORK_HELD_QUESTION = "(Work from the voice talk, finished during the talk)"

/** One agent's chat as a live talk sees it: what was said, and where a
 *  talk's own exchanges are kept. */
export interface LiveChat {
  history: LiveTurn[]
  record: (said: string, answer: string) => void
}

/**
 * The agent's newest Hub chat, the one the classic orb and the Hub chat
 * reopen (#2101): its last turns go into the voice's instructions, and each
 * spoken exchange is added to it. With no chat yet, the first exchange
 * starts one.
 */
export function assistantChat(store: AssistantStore, agent: string): LiveChat {
  let threadId = store.listThreads(1, agent)[0]?.id
  const history: LiveTurn[] = threadId
    ? store.messages(threadId)
      .filter((m) => m.status === "done" && m.content && !m.notice)
      // Room for the "checking" exchanges liveInstructions drops before
      // it keeps LIVE_HISTORY_TURNS.
      .slice(-LIVE_HISTORY_TURNS * 3)
      .map((m) => ({ role: m.role, content: m.content }))
    : []
  return {
    history,
    record: (said, answer) => {
      const question = said || "(spoken)"
      if (!threadId) threadId = store.createThread(agent, null, question).id
      const seq = store.appendTurn(threadId, question)
      store.resolve(threadId, seq, answer || NO_ANSWER, "done")
    },
  }
}

/** The agent's call this talk answers (?call=<id>), or null. */
export function liveCallOf(url: string | undefined): string | null {
  const id = new URL(url ?? "/", "http://x").searchParams.get("call") ?? ""
  return /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null
}

/** An answered voice call's agent and opener (CallService.liveOpener). */
export type LiveCallOpener = (id: string) => { agentId: string; opener: string } | null

export const CALL_GONE = "That call is no longer on."

/** "phone" when the dashboard's phone relay opened the talk (?via=phone, #2823), else "orb". */
export function liveViaOf(url: string | undefined): "orb" | "phone" {
  return new URL(url ?? "/", "http://x").searchParams.get("via") === "phone" ? "phone" : "orb"
}

/** The agent's memory for a Gemini talk, picked by the owner's last words. A
 *  memory that cannot be read leaves the talk without it, never unopened. */
function memoryOf(o: { memory?: (agent: string, query: string) => string; log: (line: string) => void }, agent: string, history: LiveTurn[] = []): string {
  if (!o.memory) return ""
  const query = history.filter((t) => t.role === "user").slice(-5).map((t) => t.content).join(" ")
  try { return o.memory(agent, query) } catch (e: any) {
    o.log(`[voice-live] memory of ${agent} not read: ${e?.message ?? e}`)
    return ""
  }
}

export function liveSessionFactory(all: {
  config: () => DaemonConfig
  askUrl: string
  usage: LiveUsageStore
  /** Where each talk is saved when it ends (#2979). */
  records?: TalkRecordStore
  log: (line: string) => void
  /** The agent's chat; none when the node has no SQLite. */
  chat?: (agent: string) => LiveChat | undefined
  ws?: WsFactory
  /** The Claude voice engine's agent runs; without them that engine is refused. */
  claude?: ClaudeVoiceRuns
  /** Caption mode's act loop and panel (#3668); without them it is refused. */
  caption?: CaptionRuns
  /** Each provider's key; tests swap it. */
  keyOf?: KeyOf
  /** An agent's call the talk answers (?call=): its agent and opener. */
  callOpener?: LiveCallOpener
  /** Work's answer to the agent's chat and as a push (#3076); `only`: one of the two (#3346). */
  deliver?: (agent: string, answer: string, only?: "chat" | "push") => void
  /** A short screen command done at once, with no agent run (#3410). */
  instant?: (agent: string, words: string[]) => Promise<{ what: string; error: string | null; ask?: string } | null>
  /** Keys and mouse held on this screen (#3718), let go on "stop" and at a talk's end. */
  held?: HeldVoice
  /** The agent's memory block for a query, as its runs get it (#3449 AC6). */
  memory?: (agent: string, query: string) => string
  /** The voice's words for the agent's running hand-over (#3565). */
  tellRun?: LiveSessionDeps["tellRun"]
  /** The owner's other runs ending, one line each (#3565). */
  otherRuns?: LiveSessionDeps["otherRuns"]
  /** Each line the Claude voice says, as it starts and ends. */
  onLine?: ClaudeVoiceDeps["onLine"]
  /** What the agents are running now, as the answer to say (#3767). */
  runs?: LiveSessionDeps["runs"]
  /** The drawing they play with, in words (#3980). */
  onScreen?: ClaudeVoiceDeps["onScreen"]
  /** What stands on a card, read from GitHub or GitLab (#3982). */
  fillCards?: ClaudeVoiceDeps["fillCards"]
  /** The front window streamed into a Gemini talk (#3624); none off macOS. */
  screenFeed?: LiveSessionDeps["screenFeed"]
  /** The front app, window title and browser tab at the time of speaking (#3779). */
  screenContext?: LiveSessionDeps["screenContext"]
  /** The newest picture of the camera shared with an agent (#3429). */
  camera?: (agent: string) => NonNullable<LiveSessionDeps["camera"]>
  /** Missed-cue short fallback speaker for Gemini Live (#3779), per agent. */
  speakFallback?: (agent: string) => LiveSessionDeps["speakFallback"]
  /** Called when a talk ends with the ms timestamp when it opened (#3776). */
  onTalkEnd?: (startedAt: number) => void
}) {
  return (socket: OrbSocket, req: Pick<IncomingMessage, "url">): LiveTalk | { refuse: string } => {
    const startedAt = Date.now()
    const via = liveViaOf(req.url)
    // A talk shows only on the device it runs on (#3930): a phone talk's
    // words and its agent's steps do not go to this computer's screens.
    const o = via === "phone" ? { ...all, onLine: undefined, claude: all.claude?.onPhone ?? all.claude } : all
    const onEnd = o.onTalkEnd ? () => o.onTalkEnd!(startedAt) : undefined
    const cfg = o.config()
    // An agent's call answered on the orb or the phone (req-01M8R223P80M9HCC81BYYAEPJ1):
    // the talk is with the calling agent, and it opens with the call's opener.
    const callId = liveCallOf(req.url)
    const call = callId ? o.callOpener?.(callId) ?? null : null
    if (callId && (!call || !cfg.agents[call.agentId])) return { refuse: CALL_GONE }
    const agent = call ? call.agentId : liveAgentOf(cfg, req.url)
    if (call) o.log(`[voice-live] answering call ${callId} live (agent ${agent})`)
    // Caption mode is a way of working, not a talk provider: it wins over
    // voice.jobs.live, which picks among the talking engines (#3668).
    if (cfg.voice.live.engine === "caption") return captionSession(socket, cfg, agent, { ...o, onEnd })
    if (liveJob(cfg.voice).provider === "claude") return claudeSession(socket, cfg, agent, via, { ...o, onEnd }, call?.opener)
    const gemini = liveJob(cfg.voice).provider === "gemini" ? geminiConfigOf(cfg, o.keyOf) : null
    const qwen = gemini ? null : liveConfigOf(cfg)
    if (gemini && "refuse" in gemini) return gemini
    if (qwen && "refuse" in qwen) return qwen
    let chat: LiveChat | undefined
    try { chat = o.chat?.(agent) } catch (e: any) {
      // The talk still opens, as the agent but without the chat so far.
      o.log(`[voice-live] chat of ${agent} not read: ${e?.message ?? e}`)
    }
    const a = cfg.agents[agent]
    const name = a?.name || agent
    const who = { name, persona: personaOf(name, a?.systemPrompt), style: a?.voice?.style }
    const base = gemini
      ? geminiInstructions({ ...who, prompt: a?.systemPrompt }, chat?.history, memoryOf(o, agent, chat?.history))
      : liveInstructions(who, chat?.history)
    const instructions = call ? callInstructions(base, call.opener) : base
    // Gemini sees the front window (#3624) only with voice.live.screen on (#3693).
    const screenFeed = gemini && cfg.voice.live.screen ? o.screenFeed : undefined
    // Loaded with the talk, gone with it (#3802).
    const apple = cfg.voice.live.appleModel && o.instant ? new AppleModel({ log: o.log }) : null
    const words = o.claude?.wordsOnly ?? o.claude
    return new LiveSession(socket, {
      ...(gemini
        ? { gemini: { ...gemini, instructions, ...(screenFeed ? { screen: true } : {}) } }
        : { qwen: { ...qwen!, instructions, voice: qwen!.voice ?? liveVoiceOf(cfg, agent) } }),
      agent, via, ask: askVia(o.askUrl), usage: o.usage, log: o.log, ws: o.ws,
      name, ...(o.records ? { records: o.records } : {}), ...(o.held ? { held: o.held } : {}),
      ...(apple ? { pick: (words: string) => apple.pick(words) } : {}),
      ...(onEnd || apple ? { onEnd: () => { apple?.close(); onEnd?.() } } : {}),
      // A task runs as the Claude voice engine's turn: low effort, the warm
      // process, its text streamed back, so the voice tells the first
      // sentence while the agent works on (#2796, the owner 12-01 "the shortest
      // possible delay"). /ask stays for a daemon without those runs.
      // Gemini's hand-over is real work: it runs in the agent's work chat,
      // as Claude voice's hand-overs do, so a voice turn left over in the
      // talk chat cannot hold it in the queue (#3524: 126 s, then lost).
      // Qwen's keeps its quick streamed run, in a free lane of the work
      // chat too, so a long job never holds the next question (#3767).
      ...(words ? { askStream: gemini && words.work ? workAsStream(words.work) : inLane(words.ask) } : {}),
      // "What is running?" is answered from the daemon's own list (#3767).
      ...(o.runs ? { runs: o.runs } : {}),
      // Two-way with the running work, and the owner's other runs (#3565).
      ...(gemini && o.tellRun ? { tellRun: o.tellRun } : {}),
      ...(gemini && o.otherRuns ? { otherRuns: o.otherRuns } : {}),
      ...(screenFeed ? { screenFeed } : {}),
      ...(o.screenContext ? { screenContext: o.screenContext } : {}),
      ...(gemini && o.camera ? { camera: o.camera(agent) } : {}),
      ...(gemini && o.speakFallback ? (() => { const fn = o.speakFallback(agent); return fn ? { speakFallback: fn } : {} })() : {}),
      ...(chat ? { record: chat.record } : {}),
      hear: hearOf(cfg),
      ...(o.deliver ? { deliver: o.deliver } : {}),
      ...(o.instant ? sideEar(cfg, o.keyOf ?? ((id) => providerKey(cfg.voice, id)), o.log, gemini ? "Gemini Live" : "Qwen Live") : {}),
      ...(o.instant ? (() => {
        // One at a time, in the order said (#3612).
        const queue = new InstantQueue({ onLimit: limitLog(o.log, agent) })
        const run = queuedInstant(queue, o.instant!, agent)
        return {
          instantQueue: queue,
          instant: async (words: string[]) => {
            const r = await run(words)
            return r && (r.error === DROPPED ? `Cancelled: ${r.what}.` : r.ask ? r.ask : r.error ? `Could not ${r.what}: ${r.error}` : `Done: ${r.what}.`)
          },
        }
      })() : {}),
    })
  }
}

/** A talk's screen commands through its queue (#3612): each waits for the
 *  one before it; one dropped by "cancel all" or a correction is not done. */
export function queuedInstant(queue: InstantQueue, instant: (agent: string, words: string[]) => Promise<{ what: string; error: string | null; ask?: string } | null>, agent: string) {
  return async (words: string[]): Promise<{ what: string; error: string | null; ask?: string } | null> => {
    const cmd = words.map((w) => instantCommand(w)).find((c) => c && c.kind !== "stop" && c.kind !== "queue")
    if (!cmd || cmd.kind === "stop" || cmd.kind === "queue") return null
    const r = await queue.run(cmd.kind === "type" ? "typing" : cmd.what, () => instant(agent, words))
    return r.dropped ? { what: cmd.kind === "type" ? "type" : cmd.what, error: DROPPED } : r.value
  }
}

/** A screen command held the queue past its limit: said in the log, the next one runs. */
const limitLog = (log: (line: string) => void, agent: string) => (what: string, ms: number) =>
  log(`[voice-live] ${agent} screen command "${what}" still running after ${ms} ms: the next command goes ahead`)

/** Misheard words back to their written form (voice.pronunciations
 *  `heard`, #2996); undefined when no pair lists any. */
export function hearOf(cfg: DaemonConfig): ((text: string) => string) | undefined {
  const rules = hearingRules(cfg.voice.pronunciations)
  return rules.size ? (text) => unhear(text, rules) : undefined
}

/** The chat a Claude voice talk runs in: the agent's voice conversation. */
export const claudeVoiceChat = (agent: string) => ({ channel: "voice", chatId: `voice:${agent}` })

/** The chat handed-over work runs in (#2902): its own, so the talk model's
 *  warm process and the agent model's one do not replace each other. Work
 *  asked for while it is busy runs beside it, in `…#2` and on (#3767). */
export const claudeVoiceWorkChat = (agent: string) => ({ channel: "voice", chatId: `voice-work:${agent}` })

/** The talk model picked for Claude voice (#2902); undefined: the agent's own. */
export function talkModelOf(cfg: DaemonConfig): string | undefined {
  const job = liveJob(cfg.voice)
  return job.provider === "claude" && job.set && job.model && job.model !== AGENT_MODEL ? job.model : undefined
}

/** How hard a Claude voice turn thinks before it speaks (#2839), unless
 *  voice.live.workEffort says otherwise. */
export const CLAUDE_VOICE_EFFORT = "low"

/** The model that prepares an answer at the first pause (#3894): the talk's
 *  own, else the agent's. Null: off, or the agent does not run on Claude. */
export function earlyModelOf(cfg: DaemonConfig, agent: string): string | null {
  const a = cfg.agents[agent]
  if (!cfg.voice.live.earlyAnswer || a?.tier !== "claude-code") return null
  return talkModelOf(cfg) ?? a.model ?? "default"
}

/** When the queue names what holds a talk's work (#3767): a little before
 *  the plain "Not started yet." would go. */
const HELD_SAID_MS = WAITING_STEP_MS - 2_000

/** What claudeVoiceRuns needs from the agent registry. */
export interface VoiceRunner {
  execute(task: any, onDelta?: (text: string) => void, onThinking?: undefined, onEvent?: (event: any) => void): Promise<{ content?: string; error?: string; usage?: { inputTokens: number; cacheReadTokens: number; cacheCreateTokens: number } }>
  cancelChatTasks(agentId: string, channel: string, chatId: string, reason?: string): number
  /** Starts the chat's process before its first turn; returns the let-go (#3410). */
  warmChat?(task: any): () => void
  /** A run is going or queued in this chat (#3767). */
  isChatBusy?(agentId: string, channel: string, chatId: string): boolean
  /** Every agent with its running tasks (#3767). */
  list?(): AgentRuns[]
}

/**
 * The agent runs of a Claude voice talk: a normal run of the agent in its
 * voice conversation, as the owner, with the voice-mode rules (`append`,
 * the same ones /ask gives), streaming its text as it is written.
 *
 * Two things keep the wait short (#2839): the run thinks at low effort (at
 * the default, an open question thought for 19–22 s before its first word;
 * at low, 2.9 s at most), and a cut-in stops the turn with Claude's own
 * interrupt, so the warm process serves the next turn instead of a new one.
 * That process starts when the talk opens (`warm`, #3410) and stays for it.
 */
export function claudeVoiceRuns(o: {
  registry: VoiceRunner
  append: (agent: string) => string
  /** Marks the run as the owner's turn (operatorContext). */
  owner: <T extends Record<string, unknown>>(ctx: T) => T
  isQueued: (error: string | undefined) => boolean
  /** voice.live.workEffort, read per run so a config reload applies. */
  workEffort?: () => ClaudeEffort | undefined
  /** A screen can show this agent's drawings now (#3967), read per run. */
  draws?: (agent: string) => boolean
}): ClaudeVoiceRuns {
  // What the talk's process is started with: the same for the early start
  // and for every turn, or the turn could not use it.
  const start = (agent: string, opts: { model?: string; rule?: string } | undefined, append: string) => ({
    agentId: agent,
    // A talk model talks and hands real work over (#2902).
    // A live talk's hand-over gets its rule too (`URGENT:`, #3346).
    systemPromptAppend: [append, opts?.model ? TALK_MODEL_RULE : "", opts?.rule ?? ""].filter(Boolean).join("\n"),
    // It only talks and hands over (#3410): no built-in tools, only the
    // screen tool, and a small session, so a turn reads far less.
    ...(opts?.model ? { model: opts.model, talkOnly: true } : {}),
    context: o.owner({ ...claudeVoiceChat(agent), sender: "Voice" }),
    // A talk model only talks: it stays quick whatever the work's effort is.
    effort: (opts?.model ? undefined : o.workEffort?.()) ?? CLAUDE_VOICE_EFFORT,
  })
  // "The conversation always comes first" (the owner, #3767): work asked for in a
  // talk takes the first free lane of the agent's work chat, so it starts
  // beside a long job instead of queueing behind it. Shared by every talk.
  const taken = new Set<string>()
  const takeLane = (agent: string): { channel: string; chatId: string; free: () => void } => {
    const { channel, chatId: first } = claudeVoiceWorkChat(agent)
    for (let n = 1; ; n++) {
      const chatId = n === 1 ? first : `${first}#${n}`
      if (taken.has(chatId) || o.registry.isChatBusy?.(agent, channel, chatId)) continue
      taken.add(chatId)
      return { channel, chatId, free: () => { taken.delete(chatId) } }
    }
  }
  const linesOf = (agent: string) => runLines(o.registry.list?.() ?? [], Date.now(), agent)
  // Runs side by side must not change the same files, and a follow-up must
  // know the work it follows: the run is told what else is going.
  const besides = (agent: string): string => {
    const lines = linesOf(agent)
    return lines.length
      ? `\n\n[Note from the voice session, not the owner's words: other runs of yours are going now. ${lines.join(" ")} ` +
        "If this follows up on one of them, take that into account. Never change files in a folder another run works in: use your own git worktree.]"
      : ""
  }
  // Still queued: said as a real step (#3524), with what it waits for as
  // soon as the queue names it (#3767).
  const waitOf = (agent: string, on?: (p: WorkProgress) => void) => {
    if (!on) return { task: {}, over: () => {} }
    let over = false
    const timer = setTimeout(() => { if (!over) on({ kind: "waiting" }) }, WAITING_STEP_MS)
    return {
      task: {
        heldNoticeMs: HELD_SAID_MS,
        onHeld: (w: { blockedBy: string[] }) => {
          if (over) return
          clearTimeout(timer)
          // Its own lane waits for a run only while an engine switch does.
          const run = w.blockedBy.every((b) => b.startsWith("agent busy")) ? linesOf(agent)[0] : undefined
          on({ kind: "waiting", behind: run ? `it waits for an earlier run to end. ${run.replace(/\.$/, "")}` : plainWaitReason(w.blockedBy) })
        },
      },
      over: () => { over = true; clearTimeout(timer) },
    }
  }
  const withDraws = (agent: string): string => (o.draws?.(agent) ? `${o.append(agent)}\n${SPOKEN_VISUAL_PROMPT}` : o.append(agent))
  const runs = (onPhone: boolean, append: (agent: string) => string): ClaudeVoiceRuns => ({
    warm: (agent, opts) => o.registry.warmChat?.(start(agent, opts, append(agent))) ?? (() => {}),
    ask: async (agent, message, on, signal, opts) => {
      let started = false
      // Its steps as they land, for a Gemini talk's hand-over (#3476).
      const feed = on.onProgress ? new ProgressFeed(on.onProgress) : null
      const base = start(agent, opts, append(agent))
      const lane = opts?.lane ? takeLane(agent) : null
      const wait = waitOf(agent, lane ? on.onProgress : undefined)
      if (lane) on.onChat?.(lane.chatId)
      const r = await o.registry.execute({
        ...base,
        ...(lane ? { context: { ...base.context, chatId: lane.chatId } } : {}),
        ...wait.task,
        message: lane ? message + besides(agent) : message,
        ownerWords: opts?.words,
        callerSignal: signal,
        keepProcessOnCancel: true,
        // The person is waiting on a live talk: its own lane, no wait for
        // the agent's other runs nor the work it handed over (#2902 step 5:
        // a turn waited 48 s behind handed-over work in the one extra slot).
        liveTalk: true,
        ...(onPhone ? { onPhone } : {}),
      }, feed ? (d) => { feed.delta(d); on.onText(d) } : on.onText, undefined, (event) => {
        // The first event of the run: the steps before it and the process are done.
        if (!started) { started = true; wait.over(); on.onStart?.() }
        feed?.event(event)
        if (startsToolCall(event)) on.onTool(stepLabelOf(event) ?? undefined)
        const e = event as { type?: string; parent_tool_use_id?: string; event?: { type?: string } }
        if (e.type === "stream_event" && !e.parent_tool_use_id && e.event?.type === "content_block_stop") on.onTextEnd?.()
      }).finally(() => { wait.over(); lane?.free() })
      // What the run read (#2902): the timings line shows it per turn.
      if (r.usage) on.onRead?.(r.usage.inputTokens + r.usage.cacheReadTokens + r.usage.cacheCreateTokens)
      if (o.isQueued(r.error)) throw new Error("the agent is busy with another turn")
      if (r.error) throw new Error(r.error)
      return r.content ?? ""
    },
    // Work a talk model handed over (#2902): the agent's own model, at its
    // own effort, in its own chat. Not stopped by a cut-in.
    work: async (agent, brief, onStep, onMark, onProgress, signal, detail, rule, onChat) => {
      // Its steps as they land, said by the voice while it works (#3476).
      const feed = onProgress ? new ProgressFeed(onProgress, { detail }) : null
      const lane = takeLane(agent)
      const wait = waitOf(agent, onProgress)
      onChat?.(lane.chatId)
      // A scroll's wheel turning while it works: end of speech to wheel (#3410).
      const unwheel = onMark ? onWheelTurned(() => onMark("wheel")) : () => {}
      const r = await o.registry.execute({
        agentId: agent, message: brief + besides(agent),
        // The talk's own rule for its answer (`URGENT:`, #3346).
        systemPromptAppend: rule ? `${append(agent)}\n${rule}` : append(agent),
        context: o.owner({ channel: lane.channel, chatId: lane.chatId, sender: "Voice" }),
        voiceWork: true,
        ...(onPhone ? { onPhone } : {}),
        ...wait.task,
        ...(o.workEffort?.() ? { effort: o.workEffort() } : {}),
        // Stopped with Claude's own interrupt, as a talk's turn is: the next
        // request finds the process warm (#3410).
        ...(signal ? { callerSignal: signal, keepProcessOnCancel: true } : {}),
      }, feed ? (d) => feed.delta(d) : undefined, undefined, (event) => {
        wait.over()
        feed?.event(event)
        // Its steps, so a talk turn meanwhile can say where it is (#2902).
        // Its first event: the queue and the process are behind it (#3410).
        onMark?.("ready")
        if (startsToolCall(event)) onMark?.("tool")
        if (startsComputerCall(event)) onMark?.("computer")
        const doing = startsToolCall(event) ? stepLabelOf(event) : null
        if (doing) onStep?.(doing)
      }).finally(() => { wait.over(); lane.free(); unwheel() })
      if (o.isQueued(r.error)) throw new Error("the agent is busy with another turn")
      if (r.error) throw new Error(r.error)
      return r.content ?? ""
    },
    cancel: (agent) => {
      const c = claudeVoiceChat(agent)
      o.registry.cancelChatTasks(agent, c.channel, c.chatId, "cut in on Claude voice")
    },
  })
  // A phone talk shows nothing on this computer (#3930): no drawings there.
  return { ...runs(false, withDraws), onPhone: runs(true, o.append), wordsOnly: runs(false, o.append) }
}

/** How long Gemini's speech model may take to its first sound before another
 *  voice tells the answer (#3783). */
const SAME_VOICE_WAIT_MS = 4_000

/** A 24 kHz PCM speaker for Gemini Live's missed-cue fallback (#3779). It
 *  speaks in the talk's own Gemini voice, so it does not sound like a second
 *  agent (#3783). Should that fail before any sound, the configured TTS job
 *  tells it when available, else the local system voice. */
export function fallbackSpeaker(
  cfg: DaemonConfig,
  agent: string,
  keyOf: KeyOf = (id) => providerKey(cfg.voice, id),
  log?: (line: string) => void,
): LiveSessionDeps["speakFallback"] {
  const other = otherFallbackVoice(cfg, agent, keyOf)
  const live = liveJob(cfg.voice)
  const key = live.provider === "gemini" ? keyOf("gemini") : null
  const same = key ? voiceProvider("gemini")?.pcmSpeaker?.({ key }, "", { id: live.voice ?? "" }) : undefined
  if (!same) return other
  return async (text, onPcm, signal) => {
    if (signal?.aborted) return
    const ac = new AbortController()
    const stop = () => ac.abort()
    signal?.addEventListener("abort", stop, { once: true })
    const wait = setTimeout(stop, SAME_VOICE_WAIT_MS)
    let spoke = false
    try {
      await same(text, ac.signal, (pcm) => {
        if (ac.signal.aborted) return
        spoke = true
        clearTimeout(wait)
        onPcm(pcm)
      })
    } catch (e: any) {
      // Half told in one voice is not told again in another.
      if (signal?.aborted || spoke || !other) throw e
      log?.(`[voice-live] Gemini's own voice could not tell the answer, another voice does: ${e?.message ?? e}`)
      await other(text, onPcm, signal)
    } finally {
      clearTimeout(wait)
      signal?.removeEventListener("abort", stop)
    }
  }
}

function otherFallbackVoice(cfg: DaemonConfig, agent: string, keyOf: KeyOf): LiveSessionDeps["speakFallback"] {
  const tts = liveTtsJob(cfg.voice)
  const preferred = voiceProvider(tts.provider)
  const usePreferred = preferred?.pcmSpeaker && (!preferred.keyEnv || keyOf(preferred.id))
  const provider = usePreferred ? preferred : voiceProvider("system")
  if (!provider?.pcmSpeaker) return undefined
  const model = usePreferred ? tts.model : ""
  const voice = claudeVoiceOf(cfg, agent, usePreferred ? tts : { provider: "system", model: "", voice: "", set: false })
  const speak = provider.pcmSpeaker({ key: keyOf(provider.id) }, model, voice)
  return (text, onPcm, signal) => {
    if (signal?.aborted) return Promise.resolve()
    return speak(text, signal ?? new AbortController().signal, onPcm)
  }
}

/** The voice a Claude voice talk speaks with: the voice picked in Settings
 *  for the job, else the agent's own ElevenLabs voice when ElevenLabs
 *  speaks (its own Mac voice when this computer speaks), else the
 *  provider's default. */
export function claudeVoiceOf(cfg: DaemonConfig, agent: string, tts: JobChoice): { id: string; rate?: number } {
  const v = resolveAgentVoice(agent, cfg.agents, cfg.voice)
  const own = tts.provider === "elevenlabs" ? v.elevenlabsVoiceId : tts.provider === "system" ? v.systemVoice : null
  const fallback = tts.provider === "elevenlabs" ? DEFAULT_VOICE_ID : voiceProvider(tts.provider)?.defaultVoice?.tts ?? ""
  return { id: tts.voice || own || fallback, ...(v.rate ? { rate: v.rate } : {}) }
}

/** One way to write speech down, named for the log. */
export interface Ears { label: string; run: Transcriber }

/** How long one cloud try may take in a live talk before the next (#3410):
 *  4 s for a normal turn. A long turn gets 0.4 s per second of audio, up to
 *  10 s, so it is not cut before a cloud ear can finish it. */
export const CLOUD_EARS_CAP_MS = 4_000
const CLOUD_EARS_MAX_MS = 10_000

/** The cap for one cloud try on this WAV: its length from the header. */
export function cloudEarsCap(wav: Buffer): number {
  const byteRate = wav.length >= 44 && wav.toString("ascii", 0, 4) === "RIFF" ? wav.readUInt32LE(28) : 0
  const audioMs = byteRate ? ((wav.length - 44) / byteRate) * 1000 : 0
  return Math.round(Math.min(CLOUD_EARS_MAX_MS, Math.max(CLOUD_EARS_CAP_MS, audioMs * 0.4)))
}
/** A try slower than this is logged even when it works. */
const SLOW_EARS_MS = 5_000

/**
 * Speech to text that survives one failed request (#2902: turns 18 and 19
 * of a 12-02 talk were lost to "fetch failed"): the picked provider is
 * tried twice, then the other provider that can hear, when it has a key.
 * A try over `capMs` counts as failed. A stopped turn (its signal aborted)
 * is not retried.
 */
export function sturdyTranscriber(first: Ears, other: Ears | null, log: (line: string) => void, cap?: number | ((wav: Buffer) => number)): Transcriber {
  const tries = [first, first, ...(other ? [other] : [])]
  return async (wav, signal) => {
    const capMs = typeof cap === "function" ? cap(wav) : cap
    let failed: unknown
    for (let i = 0; i < tries.length; i++) {
      // One try's own stop: the turn's, or the cap.
      const ac = new AbortController()
      const stop = (): void => ac.abort()
      if (signal.aborted) stop()
      signal.addEventListener("abort", stop, { once: true })
      let late = false
      const limit = capMs ? setTimeout(() => { late = true; stop() }, capMs) : undefined
      const startAt = Date.now()
      try {
        const words = await tries[i].run(wav, ac.signal)
        const took = Date.now() - startAt
        if (took > SLOW_EARS_MS) log(`[voice-live] speech to text took ${took} ms on ${tries[i].label}`)
        return words
      } catch (err: any) {
        if (signal.aborted) throw err
        const e = late ? new Error(`no answer in ${capMs} ms`) : err
        failed = e
        const next = tries[i + 1]
        if (next) log(`[voice-live] speech to text failed on ${tries[i].label} (${String(e?.message ?? e).slice(0, 120)}), ${next === tries[i] ? "trying again" : `trying ${next.label}`}`)
      } finally {
        clearTimeout(limit)
        signal.removeEventListener("abort", stop)
      }
    }
    throw failed
  }
}

/** The ears and voice of a Claude voice talk (#2859): the speech-to-text
 *  and text-to-speech jobs' providers, ElevenLabs when none is picked.
 *  Hearing retries once, then falls back to the other provider (#2902). */
export function claudeVoiceIo(cfg: DaemonConfig, agent: string, keyOf: KeyOf, log: (line: string) => void = () => {}): Pick<ClaudeVoiceDeps, "transcribe" | "speak"> | { refuse: string } {
  const tts = liveTtsJob(cfg.voice)
  const mouth = voiceProvider(tts.provider)
  const ears = liveEars(cfg, keyOf, log, "Agent voice")
  if ("refuse" in ears) return ears
  if (!mouth?.pcmSpeaker) return { refuse: `Agent voice cannot speak through ${mouth?.label ?? tts.provider}: pick ElevenLabs, OpenAI or This computer for text to speech.` }
  if (mouth.keyEnv && !keyOf(mouth.id)) return { refuse: `Agent voice needs the ${mouth.label} key (${mouth.keyEnv}).` }
  return {
    transcribe: ears.transcribe,
    speak: mouth.pcmSpeaker({ key: keyOf(mouth.id) }, tts.model, claudeVoiceOf(cfg, agent, tts)),
  }
}

/** A live talk's ears: the speech-to-text job's provider, retried once,
 *  then the other cloud ear (#2902). Shared by Agent voice and caption mode. */
export function liveEars(cfg: DaemonConfig, keyOf: KeyOf, log: (line: string) => void, engine: string): { transcribe: Transcriber } | { refuse: string } {
  const stt = liveSttJob(cfg.voice)
  const ears = voiceProvider(stt.provider)
  if (!ears?.transcriber) return { refuse: `${engine} cannot hear through ${ears?.label ?? stt.provider}: pick ElevenLabs, OpenAI or This computer for speech to text.` }
  if (ears.keyEnv && !keyOf(ears.id)) return { refuse: `${engine} needs the ${ears.label} key (${ears.keyEnv}).` }
  // The spare is the other cloud ear. Hearing on this computer keeps the
  // words here (no cloud spare), and a slow local Whisper is never a hidden
  // spare for a cloud turn (#3396).
  const spare = ears.id === "system" ? undefined
    : VOICE_PROVIDERS.find((p) => p.id !== ears.id && p.id !== "system" && p.transcriber && (!p.keyEnv || keyOf(p.id)))
  return {
    // No ear hears a turn without speech (#3855): whisper.cpp holds the
    // speech detector itself, the cloud ones are gated in front.
    transcribe: sturdyTranscriber(
      { label: ears.label, run: ears.id === "system" ? ears.transcriber({ key: keyOf(ears.id) }, stt.model) : gateTranscriber(ears.transcriber({ key: keyOf(ears.id) }, stt.model)) },
      spare ? { label: spare.label, run: gateTranscriber(spare.transcriber!({ key: keyOf(spare.id) }, "")) } : null,
      log,
      // A local Whisper on a long turn may rightly be slow: no cap there.
      ears.id === "system" ? undefined : cloudEarsCap,
    ),
  }
}

/** Gemini Live's or Qwen Live's own ears for short commands (#3615), with
 *  voice.live.quickPauseMs on. Without usable ears the talk opens anyway:
 *  commands then wait for the provider's words. */
export function sideEar(cfg: DaemonConfig, keyOf: KeyOf, log: (line: string) => void, engine: string): Pick<LiveSessionDeps, "ear"> {
  const { quickPauseMs } = cfg.voice.live
  if (!quickPauseMs) return {}
  const ears = liveEars(cfg, keyOf, log, engine)
  if ("refuse" in ears) { log(`[voice-live] quick pause is not used: ${ears.refuse}`); return {} }
  const hear = hearOf(cfg)
  return { ear: { quickPauseMs, transcribe: hear ? async (wav, signal) => hear(await ears.transcribe(wav, signal)) : ears.transcribe } }
}

/** Quiet after which caption mode starts writing the words down, for short
 *  and for longer speech (#3822): 200 ms before the pause it acts on. It
 *  acts no sooner; the words are ready sooner. */
const CAPTION_QUICK_MS = 200
const CAPTION_QUICK_LONG_MS = 400

/** Caption mode (#3668): no talking model; speech goes to the act loop and
 *  its lines to the text panel. Needs only ears and the daemon's loop. */
function captionSession(socket: OrbSocket, cfg: DaemonConfig, agent: string, o: {
  log: (line: string) => void; keyOf?: KeyOf
  caption?: CaptionRuns
  held?: HeldVoice
  onEnd?: () => void
  instant?: (agent: string, words: string[]) => Promise<{ what: string; error: string | null } | null>
}): CaptionSession | { refuse: string } {
  if (!o.caption) return { refuse: "Caption mode is not available on this daemon." }
  const ears = liveEars(cfg, o.keyOf ?? ((id) => providerKey(cfg.voice, id)), o.log, "Caption mode")
  if ("refuse" in ears) return ears
  const hear = hearOf(cfg)
  return new CaptionSession(socket, {
    agent, ...o.caption, ...(o.held ? { held: o.held } : {}), ...(o.onEnd ? { onEnd: o.onEnd } : {}),
    transcribe: hear ? async (wav, signal) => hear(await ears.transcribe(wav, signal)) : ears.transcribe,
    log: o.log,
    endpointer: { endMs: cfg.voice.live.turnPauseMs, quickPauseMs: cfg.voice.live.quickPauseMs || CAPTION_QUICK_MS, quickLongMs: CAPTION_QUICK_LONG_MS },
    ...(cfg.voice.live.turnPauseSet ? { fullPause: true } : {}),
    // One at a time, in the order said (#3612), as the other engines.
    ...(o.instant ? { instant: queuedCaptionInstant(o.instant, agent, o.log) } : {}),
  })
}

const queuedCaptionInstant = (instant: NonNullable<CaptionDeps["instant"]>, agent: string, log: (line: string) => void): CaptionDeps["instant"] => {
  const run = queuedInstant(new InstantQueue({ onLimit: limitLog(log, agent) }), instant, agent)
  return (_agent, words) => run(words)
}

/** The Claude voice engine: the jobs' providers hear and speak, the agent answers. */
function claudeSession(socket: OrbSocket, cfg: DaemonConfig, agent: string, via: "orb" | "phone", o: {
  usage: LiveUsageStore; log: (line: string) => void; claude?: ClaudeVoiceRuns; keyOf?: KeyOf
  records?: TalkRecordStore
  held?: HeldVoice
  onEnd?: () => void
  deliver?: (agent: string, answer: string, only?: "chat" | "push") => void
  instant?: (agent: string, words: string[]) => Promise<{ what: string; error: string | null } | null>
  otherRuns?: ClaudeVoiceDeps["otherRuns"]
  tellRun?: ClaudeVoiceDeps["tellRun"]
  onLine?: ClaudeVoiceDeps["onLine"]
  runs?: ClaudeVoiceDeps["runs"]
  onScreen?: ClaudeVoiceDeps["onScreen"]
  /** What stands on a card, read from GitHub or GitLab (#3982). */
  fillCards?: ClaudeVoiceDeps["fillCards"]
}, opener?: string): ClaudeVoiceSession | { refuse: string } {
  if (!o.claude) return { refuse: "Agent voice is not available on this daemon." }
  const keyOf = o.keyOf ?? ((id) => providerKey(cfg.voice, id))
  const io = claudeVoiceIo(cfg, agent, keyOf, o.log)
  if ("refuse" in io) return io
  // What the person said reaches the agent with names as written (#2996).
  const hear = hearOf(cfg)
  const transcribe: ClaudeVoiceDeps["transcribe"] = hear ? async (wav, signal) => hear(await io.transcribe(wav, signal)) : io.transcribe
  const a = cfg.agents[agent]
  const name = a?.name || agent
  const early = earlyModelOf(cfg, agent)
  if (cfg.voice.live.earlyAnswer && !early) o.log(`[voice-live] ${agent} does not run on Claude: no early answers`)
  // Under the test runner no model is started.
  const ear = cfg.voice.live.actWhileSpeaking && !process.env.VITEST ? parakeetWorker(o.log) : null
  if (cfg.voice.live.actWhileSpeaking && !ear) o.log("[voice-ahead] AgentX Voice's speech tool is not on this computer: commands wait for the pause")
  return new ClaudeVoiceSession(socket, {
    ...(early ? { early: earlyAnswers({ persona: personaOf(name, a?.systemPrompt), style: a?.voice?.style, model: early, effort: CLAUDE_VOICE_EFFORT, log: o.log }) } : {}),
    ...(ear ? { ahead: { get ready() { return ear.ready }, start: () => ear.start(), hear: async (wav) => { const w = await ear.hear(wav); return hear ? hear(w) : w } } } : {}),
    agent, via, ...o.claude, ...io, transcribe, ...(o.held ? { held: o.held } : {}), ...(o.onEnd ? { onEnd: o.onEnd } : {}),
    // So a guest can name the host and hand it the word (#3075).
    name: cfg.agents[agent]?.name || agent, mentions: cfg.agents[agent]?.mentions ?? [],
    // "Invite Maya" said in the talk (#2979): agents of this node only.
    invitable: () => Object.entries(cfg.agents).map(([id, a]) => ({ id, name: a.name, mentions: a.mentions })),
    guestOf: (a) => voiceGuestOf(cfg, a, keyOf),
    ...(talkModelOf(cfg) ? { talkModel: talkModelOf(cfg) } : {}),
    usage: o.usage, log: o.log,
    endpointer: { endMs: cfg.voice.live.turnPauseMs, quickPauseMs: cfg.voice.live.quickPauseMs },
    ...(o.records ? { records: o.records } : {}),
    ...(opener ? { opener } : {}),
    ...(o.deliver ? { deliver: o.deliver } : {}),
    // The owner's other runs, as a Gemini talk hears them (#3572).
    ...(o.otherRuns ? { otherRuns: o.otherRuns } : {}),
    // Two-way with its running hand-over (#3572), as Gemini's tell_run.
    ...(o.tellRun ? { tellRun: o.tellRun } : {}),
    ...(o.runs ? { runs: o.runs } : {}),
    ...(o.onScreen ? { onScreen: o.onScreen } : {}),
    ...(o.fillCards ? { fillCards: o.fillCards } : {}),
    ...(o.onLine ? { onLine: o.onLine } : {}),
    // "Scroll down" is pressed before the talk model runs (#3410).
    ...(o.instant ? (() => {
      // One at a time, in the order said (#3612).
      const queue = new InstantQueue({ onLimit: limitLog(o.log, agent) })
      return { instantQueue: queue, instant: queuedInstant(queue, o.instant!, agent) }
    })() : {}),
  })
}

/** An agent of this node as a guest of a Claude voice talk (#3075): the
 *  names it answers to, and its own voice through the talk's speaker. */
export function voiceGuestOf(cfg: DaemonConfig, agent: string, keyOf: KeyOf = (id) => providerKey(cfg.voice, id)): VoiceGuest | { refuse: string } {
  const a = cfg.agents[agent]
  if (!a) return { refuse: `No agent ${agent} on this computer.` }
  if (liveJob(cfg.voice).provider !== "claude") return { refuse: "Guests join Agent voice talks only: Settings › Voice has another live engine." }
  const io = claudeVoiceIo(cfg, agent, keyOf)
  if ("refuse" in io) return io
  return { id: agent, name: a.name || agent, mentions: a.mentions ?? [], speak: io.speak }
}

/** Settings › Voice › Test: opens a session and closes it at once. */
export async function testLive(config: DaemonConfig, ws?: WsFactory, keyOf: KeyOf = (id) => providerKey(config.voice, id)): Promise<{ ok: true } | { ok: false; error: string }> {
  const job = liveJob(config.voice)
  if (config.voice.live.engine === "caption") {
    const ears = liveEars(config, keyOf, () => {}, "Caption mode")
    return "refuse" in ears ? { ok: false, error: ears.refuse } : { ok: true }
  }
  if (job.provider === "claude") {
    const agent = config.node.defaultAgent || Object.keys(config.agents)[0] || ""
    const io = claudeVoiceIo(config, agent, keyOf)
    return "refuse" in io ? { ok: false, error: io.refuse } : { ok: true }
  }
  if (job.provider === "gemini") {
    const g = geminiConfigOf(config, keyOf)
    if ("refuse" in g) return { ok: false, error: g.refuse }
    const s = new GeminiLive(g, {}, ws)
    try {
      await s.open()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof GeminiLiveError ? e.message : "Gemini Live could not start." }
    } finally {
      s.close()
    }
  }
  // Every other engine tests Qwen Live, whose fields sit beside the button.
  const q = config.voice.live?.qwen
  if (!q?.apiKey || !q.workspace) return { ok: false, error: "Save the key and the workspace first." }
  const voiceModel = job.provider === "qwen" && job.set ? job.model : undefined
  const s = new QwenLive({ apiKey: q.apiKey, workspace: q.workspace, region: q.region, model: q.model, ...(voiceModel ? { voiceModel } : {}) }, {}, ws)
  try {
    await s.open()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof QwenLiveError ? e.message : "Qwen Live could not start." }
  } finally {
    s.close()
  }
}
