// --- Process Registry: persistent claude processes per session ---
//
// Tracks one `claude -p --input-format stream-json` subprocess per
// (agentId, channel, chatId). Tasks for the same chat reuse the live
// process across turns; the empirical cache-amortization win is ~3-5×
// (turn 1 cache_create=12897, turn 2 cache_create=20 in the
// 2026-05-03 spike). When a chat goes idle past idleTimeoutMs the
// process is killed; when at the cap, the oldest idle process is
// evicted to make room.
//
// This file is the registry only. Real subprocess wiring (spawn,
// stdin write, stdout read) lives behind the ProcessFactory interface
// so the registry can be tested without spawning real children.
//
// Design rationale (see docs/architecture/persistent-claude-process.md):
//   - Process-per-session (not pool-per-agent) — perfect chat
//     isolation; same composite key as SessionStore.
//   - Slash commands DO NOT work in `-p` mode (verbatim from the
//     headless docs). Rotation = kill + respawn, optionally with an
//     application-level summary in --append-system-prompt.
//   - Concurrency: same-chat turns serialize through the handle's
//     own queue; different-chat turns are independent processes.

import type { ClaudeBilling } from "@/utils/workspace-env"

export interface ProcessKey {
  agentId: string
  channel: string
  chatId: string
}

export type ProcessKeyString = string

/** Stringify the key for Map storage / logging. The composite is the
 *  same one SessionStore uses, so process and session entries line up
 *  without an extra mapping table. */
export function processKeyToString(k: ProcessKey): ProcessKeyString {
  return `${k.agentId}:${k.channel}:${k.chatId}`
}

export function parseProcessKey(s: ProcessKeyString): ProcessKey {
  const [agentId, channel, ...rest] = s.split(":")
  return { agentId, channel, chatId: rest.join(":") }
}

/**
 * Lifecycle state of a process. Values are strings (not enum) so they
 * round-trip through JSON for `agentx process list` without an
 * encode/decode step.
 *
 *   warm-cold → spawned, no claudeSessionId yet
 *   warm-hot  → at least one turn done, cache reuse expected
 *   busy      → a turn is streaming right now; never idle-killed
 *   idle      → not running a turn, eligible for eviction
 *   dead      → killed or exited; will be removed from the registry
 */
export type ProcessState = "warm-cold" | "warm-hot" | "busy" | "idle" | "dead"

export interface ProcessSnapshot {
  key: ProcessKey
  pid: number | null
  claudeSessionId: string | null
  state: ProcessState
  spawnedAt: number
  lastTurnAt: number
  turnCount: number
  /** Last result event's input_tokens — drives tier-2 rotation decisions. */
  lastInputTokens: number
  /** Trace ULID of the in-flight turn, when one is active. */
  pendingTaskId: string | null
  /** Reason the process is dead, when state === "dead". */
  deadReason?: string
  /** Managed-marker hash of CLAUDE.md at spawn time (null for unmarked
   *  / user-edited files). The drift sweep re-reads the live file's
   *  hash and kills idle handles whose hash no longer matches, so the
   *  next dispatch picks up the edited prompt. */
  claudeMdHash: string | null
  /** Work the process does between asked turns (#1560). lastTurnAt only
   *  moves on turns the daemon asked for; these say whether the process
   *  is still busy on its own, so the idle sweep leaves it alone.
   *  Last time the process wrote anything on stdout. */
  lastActivityAt?: number
  /** Background tasks (`Agent` run_in_background, …) still open. */
  backgroundTasks?: number
  /** A turn nobody asked for (e.g. a background task's notification) is running. */
  unaskedTurn?: boolean
  /** The CLI config folder the process started with, resolved (#2113 C5):
   *  the account it runs on. Unset: unknown, never judged. */
  configDir?: string
}

/** The env variable Claude Code reads for the model of its sub-agents. */
export const SUBAGENT_MODEL_ENV = "CLAUDE_CODE_SUBAGENT_MODEL"

/** The env variable Claude Code reads for the context size it compacts at. */
export const AUTO_COMPACT_ENV = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"

/** Give a `claude` process the agent's `autoCompactWindow` (#2891). Unset,
 *  the env is left as it is. */
export function withAutoCompactWindow(env: NodeJS.ProcessEnv, window: number | undefined): NodeJS.ProcessEnv {
  if (window) env[AUTO_COMPACT_ENV] = String(window)
  return env
}

export interface SpawnOptions {
  agentId: string
  channel: string
  chatId: string
  workspace: string
  model?: string
  permissionMode?: string
  /** The agent's `billing`; picks which Anthropic credential the spawn keeps. */
  billing?: ClaudeBilling
  systemPromptAppend?: string
  /** The caller's own part of `systemPromptAppend` (AgentTask.callerAppend).
   *  The process keeps the system prompt it started with, so a turn with
   *  another one cannot run there: a call's voice rules would reach the
   *  next Siri turn or typed chat on the same key. */
  callerAppend?: string
  /** Pass-through to `claude --resume <id>`. Set when SessionStore has a
   *  stored claudeSessionId for this chat (e.g. across daemon restart). */
  resumeSessionId?: string
  /** Extra `claude` flags for this chat's process, from the channel's
   *  session profile (AgentTask.claudeArgs). The process key already
   *  carries the channel, so one process never mixes profiles. */
  extraArgs?: string[]
  /** AgentTask.ownClaudeMd: the prompt already carries the instruction
   *  files, so the process must not load them (#2000). */
  ownClaudeMd?: boolean
  /** Model for the sub-agents this process starts, set with an edge-model
   *  job (agents/edge-routing.ts). Unset: Claude Code's own choice. */
  subagentModel?: string
  /** The agent's `autoCompactWindow`. Unset: Claude Code's own window. */
  autoCompactWindow?: number
}

export interface TurnInput {
  /** User-facing text the parent wrote to stdin under
   *  `{type:"user", message:{role:"user", content:<here>}}`. */
  message: string
  /** Trace ULID for correlating events back to a task_traces row. */
  taskId: string
  /** Absolute turn budget, from the agent's maxExecutionMinutes. */
  deadlineMs?: number
}

export interface TurnEvent {
  /** stream-json event type — one of "system" | "assistant" | "user" |
   *  "result" | "stream_event" | "rate_limit_event" | … */
  type: string
  /** Raw event line (parsed). Forwarded verbatim to the streaming
   *  parser in registry.ts so trace step capture stays unchanged. */
  raw: Record<string, unknown>
}

export interface ProcessHandle {
  readonly key: ProcessKey
  /** The options the process was spawned with. `acquire` compares them
   *  with the next turn's to notice a model change. Optional so fakes
   *  and older factories keep working. */
  readonly opts?: SpawnOptions
  state(): ProcessState
  snapshot(): ProcessSnapshot
  /**
   * Mark the handle as just-acquired: bumps lastTurnAt so the idle
   * sweeper can't kill it in the acquire→runTurn window (the sweep
   * runs every 5s; a handle acquired at idle 899s used to lose that
   * race and fail the dispatch with "is dead (idle …)").
   */
  claim?(): void
  /**
   * Send one user turn, yield stream-json events as they arrive, and
   * return when a `result` event is observed. The handle serializes
   * concurrent runTurn calls so two simultaneous tasks on the same
   * chat queue rather than racing.
   */
  runTurn(input: TurnInput): AsyncIterable<TurnEvent>
  /**
   * Kill the underlying process. SIGTERM, then SIGKILL after a grace
   * period. Resolves once the process is gone. `reason` shows up in
   * `agentx process list --include-dead` and the trace step.
   */
  kill(reason: string): Promise<void>
  /**
   * Stop the turn in flight and keep the process (Claude's stream-json
   * interrupt, #2839). The turn then ends with its own `result` event.
   * False when no turn runs or the process is gone. Optional: a handle
   * without it is killed instead.
   */
  interrupt?(): boolean
}

/** The reply of a turn nobody asked for: Claude ran it on its own when
 *  background work of the process ended (#1861). */
export interface UnaskedReply {
  key: ProcessKey
  /** What Claude said. Empty when it said nothing; the work still ended. */
  text: string
  sessionId?: string
  costUsd?: number
  at: number
}

/** What a process tells its registry about, outside asked turns. */
export interface ProcessHooks {
  onUnaskedReply?: (reply: UnaskedReply) => void
}

export interface ProcessFactory {
  /** Spawn (or fake) a process bound to `key` with `opts`. */
  spawn(key: ProcessKey, opts: SpawnOptions, hooks?: ProcessHooks): ProcessHandle
}

/** Claude Code's `--effort` levels. */
export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max"

/** The `--effort` among a process's flags, or null when it has none. */
export function effortOf(args: readonly string[] | undefined): string | null {
  const at = args?.lastIndexOf("--effort") ?? -1
  return at >= 0 ? args![at + 1] ?? null : null
}

/** The built-in tool list a process was started with (`--tools`), or null
 *  when it has none (every built-in tool). */
export function toolsOf(args: readonly string[] | undefined): string | null {
  const at = args?.lastIndexOf("--tools") ?? -1
  return at >= 0 ? args![at + 1] ?? null : null
}

/**
 * Why a live handle cannot serve the next turn, or null when it can.
 * A busy handle is always reused: the in-flight turn must not be cut,
 * and the registry queues same-chat turns behind it anyway.
 */
export function staleHandleReason(handle: ProcessHandle, opts: SpawnOptions): string | null {
  const state = handle.state()
  if (state === "busy") return null
  const snap = handle.snapshot()
  const prevModel = handle.opts?.model
  if (prevModel && opts.model && prevModel !== opts.model) {
    return `model changed (${prevModel} -> ${opts.model})`
  }
  // The sub-agent model is an env variable of the process, so a process
  // spawned with another one (or none) cannot serve this turn.
  if (handle.opts && (handle.opts.subagentModel ?? null) !== (opts.subagentModel ?? null)) {
    return `sub-agent model changed (${handle.opts.subagentModel ?? "default"} -> ${opts.subagentModel ?? "default"})`
  }
  // The compact window is an env variable too: a changed setting takes
  // effect on the next turn, not when the process happens to exit.
  if (handle.opts && (handle.opts.autoCompactWindow ?? null) !== (opts.autoCompactWindow ?? null)) {
    return `compact window changed (${handle.opts.autoCompactWindow ?? "default"} -> ${opts.autoCompactWindow ?? "default"})`
  }
  if (handle.opts && (handle.opts.callerAppend ?? "") !== (opts.callerAppend ?? "")) {
    return "caller's system append changed"
  }
  // Effort is a flag of the process: a voice turn must not run on a
  // process that thinks at full effort, nor the reverse (#2839).
  if (handle.opts && effortOf(handle.opts.extraArgs) !== effortOf(opts.extraArgs)) {
    return `effort changed (${effortOf(handle.opts.extraArgs) ?? "default"} -> ${effortOf(opts.extraArgs) ?? "default"})`
  }
  // The tool list is a flag of the process too: a talk model's turn must
  // not run on a process started with every tool, nor the reverse (#3410).
  if (handle.opts && toolsOf(handle.opts.extraArgs) !== toolsOf(opts.extraArgs)) {
    return `tools changed (${toolsOf(handle.opts.extraArgs) ?? "all"} -> ${toolsOf(opts.extraArgs) ?? "all"})`
  }
  if (opts.resumeSessionId) {
    if (snap.claudeSessionId && snap.claudeSessionId !== opts.resumeSessionId) {
      return `session changed (${snap.claudeSessionId.slice(0, 8)} -> ${opts.resumeSessionId.slice(0, 8)})`
    }
    // Started ahead of its first turn (#3410), and another run of the chat
    // stored a session since: this process does not have it.
    if (state === "warm-cold" && handle.opts && !snap.claudeSessionId) return "session stored since the start"
    return null
  }
  // Claude reported a session id and the caller now passes none: the
  // session store was cleared by a rotation (stale, tier-2, max-turns,
  // continuity, planner). A process that never reported an id is reused;
  // the id is the only signal that distinguishes a rotation from a
  // caller that simply has nothing stored.
  // One started fresh ahead of its first turn (#3410) may already name its
  // own new, empty session: nothing to rotate.
  if (state === "warm-cold" && handle.opts && !handle.opts.resumeSessionId) return null
  if (snap.claudeSessionId) return "session rotated"
  return null
}

/**
 * Thrown by `acquire` when at the global or per-agent cap and no idle
 * handle is evictable. Callers — typically the per-turn driver in
 * runtime.ts — catch this and fall back to spawn-per-task. Using a
 * named error class is more robust than message-sniffing.
 */
export class RegistryCapExceeded extends Error {
  constructor(
    message: string,
    public readonly scope: "global" | "agent",
    public readonly cap: number,
  ) {
    super(message)
    this.name = "RegistryCapExceeded"
  }
}

export interface ProcessRegistryConfig {
  /** Hard global cap. Default 64. When at cap, oldest idle handle is
   *  evicted to make room for the next acquire. */
  maxProcessesGlobal?: number
  /** Per-agent cap. Default 16. Prevents one chatty agent from
   *  starving another. */
  maxProcessesPerAgent?: number
  /** A handle is "idle" idleTimeoutMs after its last turn completed.
   *  Idle handles are eligible for eviction; once `staleTimeoutMs` is
   *  also exceeded, the handle is killed unconditionally on the next
   *  sweep. Defaults: 30s idle, 45min stale. */
  idleTimeoutMs?: number
  staleTimeoutMs?: number
  /** The stale limit of a process with background work open, in place of
   *  `staleTimeoutMs`: a build left running is not cut at 45 minutes
   *  (#1861). Default 3 hours. */
  backgroundMaxMs?: number
  /** Asked at each sweep: does `backgroundMaxMs` apply? False: a process
   *  with background work open ends at `staleTimeoutMs`, as before #1861.
   *  Unset: it applies. */
  keepBackground?: () => boolean
  /** Sweep interval. Default 5_000 (5s). */
  sweepIntervalMs?: number
  factory: ProcessFactory
  log?: (msg: string) => void
  /** Optional drift detector — called per idle handle on each sweep.
   *  Returns the current workspace CLAUDE.md hash for the agent (or
   *  null when unmarked / missing). The registry compares against the
   *  hash stored on the handle's snapshot at spawn time and kills
   *  handles whose hashes don't match.
   *
   *  Callers wire this from src/agents/workspace-setup.ts where the
   *  managed-marker hash logic already lives — the registry stays
   *  decoupled from the marker format itself. When unset, drift
   *  detection is disabled (default for tests). */
  currentWorkspaceHash?: (key: ProcessKey, workspace: string) => string | null
  /** The config folder (resolved) a new process for this key would use
   *  (#2113 C5). After an account switch it differs from the folder a warm
   *  process started with: an idle one is stopped at the next sweep, a busy
   *  one once its turn ends, so the next message starts on the new account.
   *  Unset: not checked. */
  currentConfigDir?: (key: ProcessKey, workspace: string) => string | null
}

/** What `closeIdle` may close. Busy processes and open work are always spared. */
export interface CloseIdleRequest {
  max: number
  /** Spare a process quiet for less than this: its chat is probably still going. */
  minQuietMs: number
  /** Why, for the log line and the process's dead reason. */
  reason: string
  /** Spare these too, e.g. a chat with a run on its way to this process. */
  skip?: (key: ProcessKey) => boolean
  /** Only say which ones it would close. */
  dryRun?: boolean
}

export class ProcessRegistry {
  private handles = new Map<ProcessKeyString, ProcessHandle>()
  private sweeper?: ReturnType<typeof setInterval>
  /** Per-handle workspace path captured at acquire time. Drift sweep
   *  re-reads each handle's workspace via the currentWorkspaceHash
   *  hook to compare against the stored hash. */
  private handleWorkspace = new Map<ProcessKeyString, string>()
  /** Chats in an open live talk, and how many hold each (#3410). */
  private holds = new Map<ProcessKeyString, number>()
  /** Who gets the replies no question asked for (#1861). */
  private unaskedReplyHandler?: (r: UnaskedReply) => void
  /** Since start (#2007 C6): warm processes spawned, evicted at a cap, and
   *  of those evicted, the ones not on an a2a chat (a person's chat). One
   *  dlg- chat per agent send means more spawns; these say what it costs. */
  private spawns = 0
  private evictions = 0
  private personEvictions = 0
  private readonly cfg: Required<Omit<ProcessRegistryConfig, "factory" | "log" | "currentWorkspaceHash" | "currentConfigDir" | "keepBackground">> & {
    keepBackground?: () => boolean
    factory: ProcessFactory
    log: (msg: string) => void
    currentWorkspaceHash?: (key: ProcessKey, workspace: string) => string | null
    currentConfigDir?: (key: ProcessKey, workspace: string) => string | null
  }

  constructor(cfg: ProcessRegistryConfig) {
    this.cfg = {
      maxProcessesGlobal: cfg.maxProcessesGlobal ?? 64,
      maxProcessesPerAgent: cfg.maxProcessesPerAgent ?? 16,
      idleTimeoutMs: cfg.idleTimeoutMs ?? 30_000,
      staleTimeoutMs: cfg.staleTimeoutMs ?? 45 * 60 * 1000,
      backgroundMaxMs: cfg.backgroundMaxMs ?? 3 * 60 * 60 * 1000,
      sweepIntervalMs: cfg.sweepIntervalMs ?? 5_000,
      factory: cfg.factory,
      keepBackground: cfg.keepBackground,
      log: cfg.log ?? (() => {}),
      currentWorkspaceHash: cfg.currentWorkspaceHash,
      currentConfigDir: cfg.currentConfigDir,
    }
  }

  /**
   * Set who gets the reply of a turn nobody asked for, so background work
   * can report to the job that started it (#1861). Holds for the processes
   * already running too. Unset: such replies are dropped, as before.
   */
  setUnaskedReplyHandler(fn: ((r: UnaskedReply) => void) | undefined): void {
    this.unaskedReplyHandler = fn
  }

  /** Spawns and cap evictions since start (#2007 C6). */
  counts(): { spawns: number; evictions: number; personEvictions: number } {
    return { spawns: this.spawns, evictions: this.evictions, personEvictions: this.personEvictions }
  }

  /** Begin the idle-eviction sweep timer. Idempotent. */
  start(): void {
    if (this.sweeper) return
    this.sweeper = setInterval(() => this.sweepIdle(), this.cfg.sweepIntervalMs)
    if (typeof this.sweeper.unref === "function") this.sweeper.unref()
  }

  /**
   * Stop the sweeper and kill every live handle. Used on daemon
   * shutdown. Resolves when all kills complete.
   */
  async stop(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper)
      this.sweeper = undefined
    }
    const handles = Array.from(this.handles.values())
    this.handles.clear()
    await Promise.allSettled(handles.map((h) => h.kill("registry-stop")))
  }

  /**
   * Get-or-spawn a process for `key`. Spawns through the factory when
   * no handle exists. When at the global or per-agent cap, evicts the
   * oldest idle handle to make room; throws if no idle handle is
   * available (caller can fall back to spawn-per-task or queue).
   */
  acquire(key: ProcessKey, opts: SpawnOptions): ProcessHandle {
    const ks = processKeyToString(key)
    const existing = this.handles.get(ks)
    if (existing && existing.state() !== "dead") {
      const stale = staleHandleReason(existing, opts) ?? this.accountChanged(existing, opts.workspace)
      if (!stale) {
        existing.claim?.()
        return existing
      }
      // The warm process no longer matches what the caller asked for:
      // a rotation cleared the session, --resume points elsewhere, or
      // routing picked another model. Reusing it used to inject the
      // fresh-session context on top of the old one and silently keep
      // the old model. Respawn instead.
      this.handles.delete(ks)
      this.handleWorkspace.delete(ks)
      this.cfg.log(`[process-registry] respawning ${ks}: ${stale}`)
      void existing.kill(stale).catch(() => {})
    }

    // Make room if at cap.
    if (this.handles.size >= this.cfg.maxProcessesGlobal) {
      this.evictOldestIdle({ scope: "global" })
    }
    const perAgentCount = this.countForAgent(key.agentId)
    if (perAgentCount >= this.cfg.maxProcessesPerAgent) {
      this.evictOldestIdle({ scope: "agent", agentId: key.agentId })
    }
    if (this.handles.size >= this.cfg.maxProcessesGlobal) {
      throw new RegistryCapExceeded(
        `process registry at global cap (${this.cfg.maxProcessesGlobal}) and no idle handle to evict`,
        "global",
        this.cfg.maxProcessesGlobal,
      )
    }
    if (this.countForAgent(key.agentId) >= this.cfg.maxProcessesPerAgent) {
      throw new RegistryCapExceeded(
        `process registry at per-agent cap for ${key.agentId} (${this.cfg.maxProcessesPerAgent}) and no idle handle to evict`,
        "agent",
        this.cfg.maxProcessesPerAgent,
      )
    }

    // The hook reads the handler when a reply comes, so one set later
    // still reaches this process.
    const handle = this.cfg.factory.spawn(key, opts, {
      onUnaskedReply: (r) => this.unaskedReplyHandler?.(r),
    })
    this.handles.set(ks, handle)
    this.handleWorkspace.set(ks, opts.workspace)
    this.spawns++
    this.cfg.log(`[process-registry] spawned ${ks} (${this.spawns} spawns, ${this.evictions} evictions since start)`)
    return handle
  }

  /**
   * Keep this chat's process while a live talk is open (#3410): the idle
   * timer, `closeIdle` and a cap leave it alone. The stale limit still ends
   * it, so a hold never let go cannot keep a process for good. Returns the
   * let-go: a process no turn ever used ends then, others go back to the
   * idle timer.
   */
  hold(key: ProcessKey): () => void {
    const ks = processKeyToString(key)
    this.holds.set(ks, (this.holds.get(ks) ?? 0) + 1)
    let held = true
    return () => {
      if (!held) return
      held = false
      const left = (this.holds.get(ks) ?? 1) - 1
      if (left > 0) { this.holds.set(ks, left); return }
      this.holds.delete(ks)
      if (this.handles.get(ks)?.state() === "warm-cold") {
        this.kill(key, "live talk ended before its first turn")
          .catch((e: any) => this.cfg.log(`[process-registry] closing ${ks} failed: ${e?.message || e}`))
      }
    }
  }

  /**
   * Drop a key from the registry, optionally killing the process.
   * Without `kill: true`, the handle stays alive — useful when the
   * caller wants the registry to forget about it (e.g. config reload)
   * but the in-flight turn should finish.
   */
  release(key: ProcessKey, opts: { kill?: boolean; reason?: string } = {}): void {
    const ks = processKeyToString(key)
    const handle = this.handles.get(ks)
    if (!handle) return
    this.handles.delete(ks)
    this.handleWorkspace.delete(ks)
    if (opts.kill) {
      void handle.kill(opts.reason ?? "release")
    }
  }

  /** Operator surface: snapshot every live handle. */
  list(): ProcessSnapshot[] {
    return Array.from(this.handles.values()).map((h) => h.snapshot())
  }

  /** True when a non-dead handle exists for this key. */
  hasLive(key: ProcessKey): boolean {
    const ks = processKeyToString(key)
    const h = this.handles.get(ks)
    return h != null && h.state() !== "dead"
  }

  /** True when a live process already ran a turn, so its prompt is cached.
   *  Used by the preflight overage gate so persistent-process agents aren't
   *  treated as cold even when no --resume session ID is stored for a given
   *  chatId. One started ahead of its first turn (#3410) is still cold. */
  hasServed(key: ProcessKey): boolean {
    return this.hasLive(key) && this.handles.get(processKeyToString(key))!.state() !== "warm-cold"
  }

  /** Background work the live process for this key still has open: its
   *  open background tasks, and at least 1 while a turn nobody asked for
   *  is running. 0 when there is no live process (#1861). */
  backgroundOpen(key: ProcessKey): number {
    const h = this.handles.get(processKeyToString(key))
    if (!h || h.state() === "dead") return 0
    const snap = h.snapshot()
    return Math.max(snap.backgroundTasks ?? 0, snap.unaskedTurn ? 1 : 0)
  }

  /** Force-kill one handle, removing it from the registry. */
  async kill(key: ProcessKey, reason = "operator"): Promise<void> {
    const ks = processKeyToString(key)
    const handle = this.handles.get(ks)
    if (!handle) return
    this.handles.delete(ks)
    this.handleWorkspace.delete(ks)
    await handle.kill(reason)
  }

  /**
   * Close idle processes ahead of the idle timer, longest quiet first, to
   * give their memory back. Same rules as the idle sweep: background tasks
   * and a turn nobody asked for are work (#1560). Returns the keys closed.
   */
  closeIdle(req: CloseIdleRequest): ProcessKey[] {
    const now = Date.now()
    const quiet: Array<{ ks: ProcessKeyString; handle: ProcessHandle; quietFor: number }> = []
    for (const [ks, handle] of this.handles.entries()) {
      if (handle.state() !== "idle" || this.holds.has(ks)) continue
      const snap = handle.snapshot()
      if ((snap.backgroundTasks ?? 0) > 0 || snap.unaskedTurn) continue
      const quietFor = now - Math.max(snap.lastTurnAt, snap.lastActivityAt ?? 0)
      if (quietFor < req.minQuietMs || req.skip?.(handle.key)) continue
      quiet.push({ ks, handle, quietFor })
    }
    const chosen = quiet.sort((a, b) => b.quietFor - a.quietFor).slice(0, req.max)
    if (req.dryRun) return chosen.map((c) => c.handle.key)
    for (const { ks, handle, quietFor } of chosen) {
      const why = `quiet ${Math.round(quietFor / 1000)}s, ${req.reason}`
      this.handles.delete(ks)
      this.handleWorkspace.delete(ks)
      this.cfg.log(`[process-registry] closed idle ${ks}: ${why}`)
      void handle.kill(`closed idle (${why})`).catch((e: any) => {
        this.cfg.log(`[process-registry] closing ${ks} failed: ${e?.message || e}`)
      })
    }
    return chosen.map((c) => c.handle.key)
  }

  // ---------- internals ----------

  /**
   * Why a handle that is not busy runs on another account than new runs
   * would (#2113 C5), or null. A busy handle finishes its turn first; a
   * handle with no recorded folder, or a failed read, is left alone.
   */
  private accountChanged(handle: ProcessHandle, workspace: string): string | null {
    if (!this.cfg.currentConfigDir || handle.state() === "busy") return null
    const snap = handle.snapshot()
    // Open background work keeps the process: a message that comes first is
    // served on the old account, and the sweep stops it once the work ends.
    if ((snap.backgroundTasks ?? 0) > 0 || snap.unaskedTurn) return null
    const was = snap.configDir
    if (!was) return null
    let now: string | null = null
    try { now = this.cfg.currentConfigDir(handle.key, workspace) } catch (e: any) {
      this.cfg.log(`[process-registry] account check failed for ${processKeyToString(handle.key)}: ${e?.message || e}`)
      return null
    }
    return now && now !== was ? `account changed (${was} -> ${now})` : null
  }

  private countForAgent(agentId: string): number {
    let n = 0
    for (const h of this.handles.values()) {
      if (h.key.agentId === agentId && h.state() !== "dead") n += 1
    }
    return n
  }

  /**
   * Evict the oldest idle handle in the requested scope. "Oldest" is
   * defined by lastTurnAt (LRU). Returns true when one was evicted.
   * No-op when no idle handle is found — the caller is responsible
   * for the cap-exceeded error path. A handle with background tasks
   * open or an unasked turn running is not idle here either (#1560).
   */
  private evictOldestIdle(scope: { scope: "global" } | { scope: "agent"; agentId: string }): boolean {
    let target: ProcessHandle | undefined
    let oldest = Number.POSITIVE_INFINITY
    for (const h of this.handles.values()) {
      if (h.state() !== "idle" || this.holds.has(processKeyToString(h.key))) continue
      if (scope.scope === "agent" && h.key.agentId !== scope.agentId) continue
      const snap = h.snapshot()
      if ((snap.backgroundTasks ?? 0) > 0 || snap.unaskedTurn) continue
      const ts = snap.lastTurnAt
      if (ts < oldest) {
        oldest = ts
        target = h
      }
    }
    if (!target) return false
    const ks = processKeyToString(target.key)
    this.handles.delete(ks)
    void target.kill("evicted (cap reached)")
    this.evictions++
    if (target.key.channel !== "a2a") this.personEvictions++
    this.cfg.log(`[process-registry] evicted ${ks} (cap) (${this.evictions} evictions, ${this.personEvictions} of a person's chat, ${this.spawns} spawns since start)`)
    return true
  }

  /**
   * Per-tick sweep — kills idle processes past timeout, reaps dead
   * handles, and detects CLAUDE.md drift on idle handles. Drift
   * kills only fire on idle handles to avoid disturbing a turn that's
   * still streaming; the next sweep catches the handle once it
   * transitions back to idle.
   */
  private sweepIdle(): void {
    const now = Date.now()
    for (const [ks, h] of this.handles.entries()) {
      const snap = h.snapshot()
      if (h.state() === "dead") {
        this.handles.delete(ks)
        this.handleWorkspace.delete(ks)
        this.cfg.log(`[process-registry] reaped dead ${ks}`)
        continue
      }
      if (h.state() !== "idle") continue
      // The stale limit counts from the last asked turn and is the upper
      // bound: work the process keeps doing on its own does not extend it.
      // With background work open the bound is the longer backgroundMaxMs,
      // so a build left running is not cut at the stale limit (#1861).
      const idleFor = now - snap.lastTurnAt
      const openTasks = snap.backgroundTasks ?? 0
      const working = openTasks > 0 || !!snap.unaskedTurn
      const longer = working && (this.cfg.keepBackground?.() ?? true)
      if (idleFor >= (longer ? this.cfg.backgroundMaxMs : this.cfg.staleTimeoutMs)) {
        this.handles.delete(ks)
        this.handleWorkspace.delete(ks)
        const why = working
          ? `stale with background work (idle ${Math.round(idleFor / 1000)}s, ${openTasks} open)`
          : `stale (idle ${Math.round(idleFor / 1000)}s)`
        void h.kill(why)
        this.cfg.log(`[process-registry] killed stale ${ks}: ${why}`)
        continue
      }
      // Background tasks and a turn nobody asked for are work (#1560):
      // killing the process kills them. Drift waits for them too.
      if (working) continue
      const quietFor = now - Math.max(snap.lastTurnAt, snap.lastActivityAt ?? 0)
      if (quietFor >= this.cfg.idleTimeoutMs && !this.holds.has(ks)) {
        this.handles.delete(ks)
        this.handleWorkspace.delete(ks)
        void h.kill(`idle (${Math.round(quietFor / 1000)}s)`)
        this.cfg.log(`[process-registry] killed idle ${ks}`)
        continue
      }

      // Account switch (#2113 C5): the next message starts on the new account.
      const workspaceOfHandle = this.handleWorkspace.get(ks)
      const switched = workspaceOfHandle ? this.accountChanged(h, workspaceOfHandle) : null
      if (switched) {
        this.handles.delete(ks)
        this.handleWorkspace.delete(ks)
        h.kill(switched).catch((e: any) => this.cfg.log(`[process-registry] stop of ${ks} after account switch failed: ${e?.message ?? e}`))
        this.cfg.log(`[process-registry] stopped idle ${ks}: ${switched}`)
        continue
      }

      // Drift detection — only when the operator wired a hash hook.
      // Reads the current managed-marker hash from the workspace's
      // CLAUDE.md and kills handles whose hash has changed since
      // spawn, so the next dispatch loads the edited prompt.
      if (this.cfg.currentWorkspaceHash) {
        const workspace = this.handleWorkspace.get(ks)
        if (workspace) {
          let currentHash: string | null = null
          try {
            currentHash = this.cfg.currentWorkspaceHash(h.key, workspace)
          } catch (e: any) {
            // Hash-read failure must not crash the sweeper. Log + skip.
            this.cfg.log(`[process-registry] drift-check failed for ${ks}: ${e?.message || e}`)
            continue
          }
          if (currentHash !== snap.claudeMdHash) {
            this.handles.delete(ks)
            this.handleWorkspace.delete(ks)
            const fromHash = snap.claudeMdHash ?? "unmarked"
            const toHash = currentHash ?? "unmarked"
            void h.kill(`claude-md drifted (${fromHash} → ${toHash})`)
            this.cfg.log(`[process-registry] killed drifted ${ks} (${fromHash} → ${toHash})`)
          }
        }
      }
    }
  }
}
