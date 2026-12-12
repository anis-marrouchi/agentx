import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createHash } from "node:crypto"
import { createInterface } from "node:readline"
import { TurnQueue } from "./turn-queue"

interface Options {
  key: string
  cwd: string
  env: NodeJS.ProcessEnv
  args: string[]
  model?: string
  bypass: boolean
  prompt: string
  resume?: string
  fresh?: boolean
  timeoutMs: number
  signal?: AbortSignal
  onEvent?: (event: any) => void
  onDelta?: (delta: string, text: string) => void
  /** The AgentX guard (#2119). When set, the thread runs with approvalPolicy
   *  "untrusted" and each command or file change Codex asks to run is
   *  answered with this verdict before it runs. */
  guard?: (call: CodexGuardCall) => Promise<{ allow: boolean; reason?: string }>
  /** Close the process after this turn (an agent without persistentProcess). */
  closeAfter?: boolean
}
/** One call Codex asks to run, in Claude Code's PreToolUse names. */
export interface CodexGuardCall {
  /** Bash, Write, or an MCP tool as `mcp__<server>__<tool>`. */
  tool: "Bash" | "Write" | `mcp__${string}`
  input: Record<string, unknown>
  cwd: string
}
interface Result {
  content: string
  codexSessionId?: string
  billedModel?: string
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreateTokens: number }
  /** Input context of the final model call, distinct from cumulative turn usage. */
  contextTokens?: number
  error?: string
  duration: number
}
/** Codex runs commands in the login shell, zsh on a Mac, where `path` is
 *  PATH as an array: `for path in ...` left every later command "not found"
 *  (9 of 10 such failures, 2026-12-12). Sent once per new thread. */
export const SHELL_NOTE = "Commands run in zsh. Never name a shell variable `path` (zsh ties it to PATH); use `p` or `item`."
/** Only this error permits CLI fallback: no turn has been submitted. */
export class CodexUnavailable extends Error {}
type Spawn = (options: Options) => ChildProcessWithoutNullStreams
const launch: Spawn = (o) => spawn("codex", ["app-server", ...o.args], {
  cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"],
})

class Connection {
  child: ChildProcessWithoutNullStreams
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  nextId = 0
  dead = false
  busy = false
  threadId?: string
  idle?: NodeJS.Timeout
  notify?: (method: string, params: any) => void
  /** Answers a server request; undefined leaves it declined. */
  request?: (method: string, params: any) => Promise<any> | undefined
  failTurn?: (e: Error) => void
  constructor(o: Options, launchProcess: Spawn) {
    this.child = launchProcess(o)
    this.child.stderr.resume() // Drain without exposing credentials or prompt text in logs.
    const lines = createInterface({ input: this.child.stdout })
    lines.on("line", (line) => {
      let msg: any
      try { msg = JSON.parse(line) } catch { return }
      if (msg.method && msg.id !== undefined) {
        // Approvals go to the guard when the turn has one (#2119). Any other
        // request, and any failure to answer, is declined: fail closed.
        const answer = this.request?.(msg.method, msg.params)
        if (answer) answer.then((result) => this.write({ id: msg.id, result }), () => this.write({ id: msg.id, result: { decision: "decline" } }))
        else this.write({ id: msg.id, error: { code: -32601, message: "Interactive requests are not supported by AgentX" } })
      } else if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message || "Codex RPC failed"))
        else p.resolve(msg.result)
      } else if (msg.method) this.notify?.(msg.method, msg.params)
    })
    this.child.on("error", (e) => this.close(e))
    this.child.stdin.on("error", (e) => this.close(e))
    this.child.on("exit", () => this.close(new Error("Codex app-server exited")))
  }
  write(message: any) { if (!this.dead) this.child.stdin.write(JSON.stringify(message) + "\n") }
  rpc(method: string, params: any): Promise<any> {
    if (this.dead) return Promise.reject(new Error("Codex connection closed"))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ id, method, params })
    })
  }
  close(error = new Error("Codex connection closed")) {
    if (this.dead) return
    this.dead = true
    clearTimeout(this.idle)
    for (const p of this.pending.values()) p.reject(error)
    this.pending.clear()
    this.failTurn?.(error)
    this.child.kill("SIGTERM")
    const kill = setTimeout(() => { if (this.child.exitCode === null) this.child.kill("SIGKILL") }, 5000)
    kill.unref()
  }
}

/** What the guard must check before Codex may run a server request, or
 *  undefined for a request the guard does not answer (it stays declined).
 *  No calls means decline with `reason`, unless `accept`. Exported for tests. */
export function codexGuardCalls(
  method: string,
  p: any,
  changePaths: Map<string, string[]>,
  cwd: string,
): { tool: string; calls: CodexGuardCall[]; reason?: string; accept?: boolean } | undefined {
  if (method === "item/commandExecution/requestApproval") {
    const kind = p?.kind ?? "command"
    // Input to a terminal the guard already passed when it started.
    if (kind === "writeStdin") return { tool: "Bash", calls: [], accept: true }
    // Network access and human checkpoints were never granted before #2119.
    if (kind !== "command" || p?.networkApprovalContext) return { tool: "Bash", calls: [], reason: "only a person can grant this; AgentX runs unattended" }
    if (typeof p?.command !== "string" || !p.command.trim()) return { tool: "Bash", calls: [], reason: "Codex did not say which command" }
    return { tool: "Bash", calls: [{ tool: "Bash", input: { command: p.command }, cwd: p.cwd || cwd }] }
  }
  // Under approvalPolicy "untrusted" Codex asks before an MCP tool runs that
  // does not say it is read-only. Unanswered, it reported "user rejected MCP
  // tool call" (agentx_workflow, 2026-12-12). The guard checks it under the
  // name Claude Code uses, so both runtimes follow one policy.
  if (method === "mcpServer/elicitation/request") {
    const meta = p?._meta
    if (meta?.codex_approval_kind !== "mcp_tool_call") return { tool: "MCP", calls: [], reason: "only a person can answer this; AgentX runs unattended" }
    const server = typeof p?.serverName === "string" ? p.serverName : ""
    const tool = typeof meta.tool_name === "string" ? meta.tool_name : ""
    if (!server || !tool) return { tool: "MCP", calls: [], reason: "Codex did not say which tool" }
    const input = meta.tool_params && typeof meta.tool_params === "object" ? meta.tool_params : {}
    const name = `mcp__${server}__${tool}` as const
    return { tool: name, calls: [{ tool: name, input, cwd }] }
  }
  if (method === "item/fileChange/requestApproval") {
    const paths = changePaths.get(p?.itemId) ?? []
    if (!paths.length) return { tool: "Write", calls: [], reason: "Codex did not say which files" }
    return { tool: "Write", calls: paths.map((path) => ({ tool: "Write", input: { file_path: path }, cwd })) }
  }
  return undefined
}

/** One process per conversation and effective configuration. Busy entries are never evicted. */
export class CodexProcessPool {
  private entries = new Map<string, { fingerprint: string; connection: Connection }>()
  private turns = new TurnQueue()
  constructor(private launchProcess: Spawn = launch, private capacity = 8, private idleMs = 300_000) {}
  stop() {
    for (const { connection } of this.entries.values()) connection.close()
    this.entries.clear()
  }
  /** A turn on a busy chat waits for the running one, then runs (#2934). */
  async run(o: Options): Promise<Result> {
    const start = Date.now()
    let leave: () => void
    try { leave = await this.turns.enter(o.key, o.signal) }
    catch { return { content: "", error: "task cancelled by operator", duration: Date.now() - start } }
    try { return await this.runTurn(o) }
    finally { leave() }
  }
  private async runTurn(o: Options): Promise<Result> {
    const start = Date.now()
    if (o.signal?.aborted) return { content: "", error: "task cancelled by operator", duration: 0 }
    // The hash includes environment (including MCP identity), but never logs its contents.
    const fingerprint = createHash("sha256").update(JSON.stringify([
      o.cwd, o.model, o.bypass, o.args, !!o.guard, Object.entries(o.env).sort(([a], [b]) => a.localeCompare(b)),
    ])).digest("hex")
    let entry = this.entries.get(o.key)
    if (entry?.connection.busy) throw new CodexUnavailable("Conversation already running")
    if (entry && (entry.fingerprint !== fingerprint || o.fresh || entry.connection.dead)) {
      entry.connection.close()
      this.entries.delete(o.key)
      entry = undefined
    }
    // A thread has one writer. An idle process of another chat that still
    // holds the thread we resume makes Codex refuse ("already has an active
    // writer"), so let it go first.
    if (o.resume && !o.fresh) {
      for (const [key, other] of this.entries) {
        if (key === o.key || other.connection.busy || other.connection.threadId !== o.resume) continue
        other.connection.close()
        this.entries.delete(key)
      }
    }
    const reused = !!entry
    if (!entry) {
      if (this.entries.size >= this.capacity) {
        const idle = [...this.entries].find(([, e]) => !e.connection.busy)
        if (!idle) throw new CodexUnavailable("Codex warm process capacity reached")
        idle[1].connection.close()
        this.entries.delete(idle[0])
      }
      try { entry = { fingerprint, connection: new Connection(o, this.launchProcess) } }
      catch { throw new CodexUnavailable("Could not start Codex app-server") }
      this.entries.set(o.key, entry)
    }
    const c = entry.connection
    c.busy = true
    clearTimeout(c.idle)
    let submitted = false
    let content = ""
    let finalText: string | undefined
    let threadId: string | undefined
    let usage: Result["usage"]
    let contextTokens: number | undefined
    let firstOutput = false
    const abort = () => c.close(new Error("task cancelled by operator"))
    o.signal?.addEventListener("abort", abort, { once: true })
    const deadline = setTimeout(() => c.close(new Error("Codex turn timed out")), o.timeoutMs)
    const startup = setTimeout(() => c.close(new Error("Codex initialization timed out")), 15_000)
    try {
      if (!reused) {
        await c.rpc("initialize", { clientInfo: { name: "agentx", version: "1.0.0" }, capabilities: {} })
        c.write({ method: "initialized", params: {} })
      }
      // Rejoin from the registry's session ID every turn. Without a resume ID,
      // start a new thread even when reusing a process: never infer conversation history.
      if (c.threadId && c.threadId !== o.resume) {
        await c.rpc("thread/unsubscribe", { threadId: c.threadId })
        c.threadId = undefined
      }
      const params = { cwd: o.cwd, model: o.model, approvalPolicy: o.guard ? "untrusted" : "never",
        sandbox: o.bypass ? "danger-full-access" : "workspace-write" }
      let thread: any
      if (o.resume && !o.fresh) {
        try { thread = await c.rpc("thread/resume", { ...params, threadId: o.resume }) }
        catch (e: any) {
          // The saved thread is gone (no rollout: another account or a
          // cleaned Codex home) or held by a process outside this pool.
          // Retrying it fails every turn, so start a new thread; its ID
          // replaces the saved one when the turn succeeds. A dead process
          // fails thread/start too and is still reported as unavailable.
          if (c.dead) throw e
          o.onEvent?.({ type: "codex.resume_failed", threadId: o.resume, reason: e.message })
          process.stderr.write(`[codex-process] resume of ${o.resume} failed (${e.message}); starting a new thread\n`)
        }
      }
      thread ??= await c.rpc("thread/start", { ...params, developerInstructions: SHELL_NOTE })
      threadId = thread.thread.id
      c.threadId = threadId
      clearTimeout(startup)
      o.onEvent?.({ type: "codex.ready", reused, startupMs: Date.now() - start, model: o.model })
      // Paths of each file change, from its item/started (sent before Codex
      // asks to apply it), for the guard.
      const changePaths = new Map<string, string[]>()
      if (o.guard) c.request = (method, p) => {
        if (p?.threadId !== threadId) return undefined
        const ask = codexGuardCalls(method, p, changePaths, o.cwd)
        if (!ask) return undefined
        return (async () => {
          // An MCP approval is an elicitation and wants its own answer shape.
          const answer = (accept: boolean) => method === "mcpServer/elicitation/request"
            ? { action: accept ? "accept" : "decline", content: accept ? {} : null, _meta: null }
            : { decision: accept ? "accept" : "decline" }
          for (const call of ask.calls) {
            const verdict = await o.guard!(call)
            if (!verdict.allow) {
              o.onEvent?.({ type: "codex.guard_refused", tool: call.tool, reason: verdict.reason })
              return answer(false)
            }
          }
          if (!ask.calls.length && !ask.accept) {
            o.onEvent?.({ type: "codex.guard_refused", tool: ask.tool, reason: ask.reason })
            return answer(false)
          }
          return answer(true)
        })()
      }
      const completed = new Promise<void>((resolve, reject) => {
        c.failTurn = reject
        c.notify = (method, p) => {
          if (p?.threadId !== threadId) return
          const item = p.item
          if (method === "item/started" && item?.type === "fileChange" && Array.isArray(item.changes)) {
            changePaths.set(item.id, item.changes.map((change: any) => String(change?.path ?? "")).filter(Boolean))
          }
          const itemTypes: Record<string, string> = {
            agentMessage: "agent_message", commandExecution: "command_execution",
            fileChange: "file_change", mcpToolCall: "mcp_tool_call",
          }
          o.onEvent?.({ ...p, type: method.replace("/", "."),
            ...(item ? { item: { ...item, type: itemTypes[item.type] || item.type } } : {}) })
          if (method === "item/completed" && item?.type === "agentMessage" && item.phase === "final_answer") {
            finalText = item.text
          }
          if (method === "item/agentMessage/delta") {
            if (!firstOutput) {
              firstOutput = true
              o.onEvent?.({ type: "codex.first_output", elapsedMs: Date.now() - start, reused })
            }
            content += p.delta
            o.onDelta?.(p.delta, content)
          }
          if (method === "thread/tokenUsage/updated") {
            // `last` is ONE model call; a tool-using turn makes many, so sum
            // them (`total` spans the whole thread, which a resumed session
            // shares with earlier turns). OpenAI's inputTokens includes the
            // cached part; TokenUsage keeps them apart, Anthropic-style.
            const u = p.tokenUsage.last
            contextTokens = u.inputTokens
            const cached = u.cachedInputTokens || 0
            usage = {
              inputTokens: (usage?.inputTokens || 0) + Math.max(0, (u.inputTokens || 0) - cached),
              outputTokens: (usage?.outputTokens || 0) + (u.outputTokens || 0),
              cacheReadTokens: (usage?.cacheReadTokens || 0) + cached,
              cacheCreateTokens: (usage?.cacheCreateTokens || 0) + (u.cacheWriteInputTokens || 0),
            }
          }
          if (method === "turn/completed") {
            if (p.turn.status === "completed") resolve()
            else reject(new Error(p.turn.error?.message || `Codex turn ${p.turn.status}`))
          }
        }
      })
      // Attach a rejection handler before dispatch: process exit can precede the RPC response.
      completed.catch(() => {})
      submitted = true
      await c.rpc("turn/start", { threadId, input: [{ type: "text", text: o.prompt, text_elements: [] }] })
      await completed
      return { content: finalText ?? content, codexSessionId: threadId, billedModel: o.model, usage, contextTokens, duration: Date.now() - start }
    } catch (e: any) {
      c.close()
      if (!submitted && !o.signal?.aborted) throw new CodexUnavailable(e.message)
      return { content, codexSessionId: threadId, usage, contextTokens, error: e.message, duration: Date.now() - start }
    } finally {
      clearTimeout(startup)
      clearTimeout(deadline)
      o.signal?.removeEventListener("abort", abort)
      c.notify = undefined
      c.request = undefined
      c.failTurn = undefined
      if (o.closeAfter) c.close()
      c.busy = false
      if (c.dead) {
        if (this.entries.get(o.key)?.connection === c) this.entries.delete(o.key)
      }
      else {
        c.idle = setTimeout(() => { c.close(); this.entries.delete(o.key) }, this.idleMs)
        c.idle.unref()
      }
    }
  }
}
export const codexProcessPool = new CodexProcessPool()
