import { basename } from "node:path"

// --- The coding sessions open on this machine (#2109 S1, S2) ---
//
// The attach hooks (install.ts) run in every Claude Code session on the
// machine, attached or not. The registry (registry.ts) keeps only the
// sessions that answer for an agent; this keeps every one a person opened,
// so the Hub can list them under "On this Mac" with a state and show what
// was asked and answered, read only.
//
// What it keeps comes from the hooks alone: the folder, the model, the
// prompts (UserPromptSubmit) and the final answers (Stop). Never the
// transcript files, never tool steps or terminal output. In memory on
// purpose, like the registry: a session shows again on its next hook event
// after a daemon restart.
//
// AgentX's own runs fire the same hooks. The hook command sends the run's
// AGENTX_TASK_ID (empty in a person's terminal), and those sessions are
// left out: they are already in the Hub as agents.
//
// S2: Codex and Gemini CLI sessions too, from status-only hooks a person
// opts into (`agentx attach install --codex --gemini`, install-other.ts).
// Those hooks post to /attach/local-event with the tool and the hook's own
// event name; localToolEvent() turns that into the same four events.

export type LocalSessionState =
  /** A prompt went in and no answer came back yet. */
  | "working"
  /** It answered: the turn is over, the person's move. */
  | "done"
  /** Opened, nothing asked yet. */
  | "idle"

export interface LocalTurn {
  prompt: string
  answer?: string
  /** When the prompt went in. */
  at: number
  /** When the answer came back. */
  answeredAt?: number
}

/** The coding tools whose sessions the list shows. */
export type LocalTool = "claude" | "codex" | "gemini"

export interface LocalSession {
  sessionId: string
  tool: LocalTool
  cwd: string
  model?: string
  state: LocalSessionState
  startedAt: number
  lastEventAt: number
  turns: LocalTurn[]
}

/** One row of the list: no prompt or answer text, only what it is and where. */
export interface LocalSessionRow {
  sessionId: string
  tool: LocalTool
  /** The folder's own name; the full path stays in the thread. */
  folder: string
  model?: string
  state: LocalSessionState
  startedAt: number
  lastEventAt: number
  turns: number
}

export interface LocalSessionThread extends LocalSessionRow {
  cwd: string
  turns_: LocalTurn[]
}

export interface LocalHookEvent {
  event: "session-start" | "prompt" | "stop" | "session-end"
  session_id?: string
  cwd?: string
  model?: string
  prompt?: string
  user_input?: string
  last_assistant_message?: string
  /** AGENTX_TASK_ID of the run the hook fired in; empty for a person's own session. */
  task?: string | null
  /** The tool the hook fired in; Claude Code when left out (its hooks predate S2). */
  tool?: LocalTool
}

/** The attach hook routes that feed the list, and the event each one is. */
export const LOCAL_HOOK_EVENTS: Record<string, LocalHookEvent["event"] | undefined> = {
  "/attach/session-start": "session-start",
  "/attach/prompt": "prompt",
  "/attach/stop": "stop",
  "/attach/session-end": "session-end",
}

export interface LocalSessionOptions {
  /** Turns kept per session, newest last. */
  maxTurns: number
  /** Longest prompt or answer kept. */
  maxChars: number
  /** Sessions kept at most; the quietest go first. */
  maxSessions: number
  /** A session with no hook event for this long is gone (a closed terminal
   *  fires no SessionEnd when the window is killed). */
  goneAfterMs: number
}

export const DEFAULT_LOCAL_SESSION_OPTIONS: LocalSessionOptions = {
  maxTurns: 50,
  maxChars: 8_000,
  maxSessions: 40,
  goneAfterMs: 12 * 60 * 60_000,
}

export class LocalSessions {
  private sessions = new Map<string, LocalSession>()
  private opts: LocalSessionOptions

  constructor(opts: Partial<LocalSessionOptions> = {}) {
    this.opts = { ...DEFAULT_LOCAL_SESSION_OPTIONS, ...opts }
  }

  /** One hook event. Never throws on bad input: it is called from the hook
   *  routes, which must answer the person's session whatever happens. */
  record(e: LocalHookEvent, now: number = Date.now()): void {
    const id = typeof e.session_id === "string" ? e.session_id.trim() : ""
    if (!id) return
    if (typeof e.task === "string" && e.task.trim()) return
    if (e.event === "session-end") { this.sessions.delete(id); return }
    const s = this.sessions.get(id) ?? this.open(id, e.tool ?? "claude", now)
    s.lastEventAt = now
    if (typeof e.cwd === "string" && e.cwd) s.cwd = e.cwd
    if (typeof e.model === "string" && e.model) s.model = e.model
    if (e.event === "prompt") {
      const text = String(e.prompt || e.user_input || "").trim()
      s.state = "working"
      if (text) {
        s.turns.push({ prompt: clip(text, this.opts.maxChars), at: now })
        if (s.turns.length > this.opts.maxTurns) s.turns.splice(0, s.turns.length - this.opts.maxTurns)
      }
    } else if (e.event === "stop") {
      s.state = "done"
      const text = String(e.last_assistant_message || "").trim()
      const last = s.turns[s.turns.length - 1]
      if (text && last && last.answer === undefined) { last.answer = clip(text, this.opts.maxChars); last.answeredAt = now }
    }
    this.trim(now)
  }

  list(now: number = Date.now()): LocalSessionRow[] {
    this.trim(now)
    return [...this.sessions.values()].sort(byState).map(row)
  }

  thread(sessionId: string, now: number = Date.now()): LocalSessionThread | undefined {
    this.trim(now)
    const s = this.sessions.get(sessionId)
    return s ? { ...row(s), cwd: s.cwd, turns_: s.turns.map((t) => ({ ...t })) } : undefined
  }

  private open(id: string, tool: LocalTool, now: number): LocalSession {
    const s: LocalSession = { sessionId: id, tool, cwd: "", state: "idle", startedAt: now, lastEventAt: now, turns: [] }
    this.sessions.set(id, s)
    return s
  }

  private trim(now: number): void {
    for (const [id, s] of this.sessions) if (now - s.lastEventAt > this.opts.goneAfterMs) this.sessions.delete(id)
    if (this.sessions.size <= this.opts.maxSessions) return
    const quiet = [...this.sessions.values()].sort((a, b) => a.lastEventAt - b.lastEventAt)
    for (const s of quiet.slice(0, this.sessions.size - this.opts.maxSessions)) this.sessions.delete(s.sessionId)
  }
}

/** Working first, then done, then idle; the newest first inside each. */
const ORDER: Record<LocalSessionState, number> = { working: 0, done: 1, idle: 2 }
function byState(a: LocalSession, b: LocalSession): number {
  return ORDER[a.state] - ORDER[b.state] || b.lastEventAt - a.lastEventAt
}

function row(s: LocalSession): LocalSessionRow {
  return {
    sessionId: s.sessionId, tool: s.tool, folder: s.cwd ? basename(s.cwd) : "", model: s.model,
    state: s.state, startedAt: s.startedAt, lastEventAt: s.lastEventAt, turns: s.turns.length,
  }
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n…[cut ${s.length - max} chars]`
}

// --- Codex and Gemini CLI hooks (#2109 S2) ---
//
// Each tool names its events its own way. Codex follows Claude Code's names
// and fields; Gemini CLI says BeforeAgent / AfterAgent and gives the answer
// as prompt_response. Anything else (tool steps, model calls) is not kept.
const TOOL_EVENTS: Record<"codex" | "gemini", Record<string, LocalHookEvent["event"]>> = {
  codex: { SessionStart: "session-start", UserPromptSubmit: "prompt", Stop: "stop" },
  gemini: { SessionStart: "session-start", BeforeAgent: "prompt", AfterAgent: "stop", SessionEnd: "session-end" },
}

/** The hook events each tool's install wires, in its own names. */
export function toolHookEvents(tool: "codex" | "gemini"): string[] {
  return Object.keys(TOOL_EVENTS[tool])
}

/** One /attach/local-event post as a store event, or null when the tool or
 *  the event is not one the list keeps. Never throws. */
export function localToolEvent(tool: string | null, hookEvent: string | null, payload: unknown, run: string | null): LocalHookEvent | null {
  if (tool !== "codex" && tool !== "gemini") return null
  const event = hookEvent ? TOOL_EVENTS[tool][hookEvent] : undefined
  if (!event) return null
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === "string" ? v : undefined)
  return {
    event, tool, task: run,
    session_id: str(p.session_id), cwd: str(p.cwd), model: str(p.model),
    prompt: str(p.prompt),
    last_assistant_message: str(p.last_assistant_message) ?? str(p.prompt_response),
  }
}

let shared: LocalSessions | null = null
/** The daemon's one store. */
export function getLocalSessions(): LocalSessions {
  if (!shared) shared = new LocalSessions()
  return shared
}
