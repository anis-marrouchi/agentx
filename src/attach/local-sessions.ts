import { basename } from "node:path"

// --- The Claude Code sessions open on this machine (#2109 S1) ---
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

export interface LocalSession {
  sessionId: string
  tool: "claude"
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
  tool: "claude"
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
    const s = this.sessions.get(id) ?? this.open(id, now)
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

  private open(id: string, now: number): LocalSession {
    const s: LocalSession = { sessionId: id, tool: "claude", cwd: "", state: "idle", startedAt: now, lastEventAt: now, turns: [] }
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

let shared: LocalSessions | null = null
/** The daemon's one store. */
export function getLocalSessions(): LocalSessions {
  if (!shared) shared = new LocalSessions()
  return shared
}
