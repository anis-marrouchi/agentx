// --- The fast model behind spoken lines (talk mode, task narration) ---
//
// A spoken line needs no tools and no workspace, and it needs its first
// words fast. A full agent turn (Claude Code with tools, MCP, hooks) took
// 5–43 s per line. Two ways to be fast, measured on the Mac on 2026-09-24:
//
//   cli  one warm `claude -p` per speaker, fed turns over stream-json, with
//        MCP, hooks and settings off. ~2.7 s to first word cold, then
//        1.2–1.8 s. Uses the fleet's subscription login, like every agent.
//   api  a direct streaming Messages call through the provider layer. Fastest,
//        but needs a working API key or OAuth token that the provider can
//        resolve; on this Mac it resolved a stale one (401).
//
// "cli" is the default; AGENTX_TALK_BACKEND=api picks the other.

import { spawn, type ChildProcessWithoutNullStreams } from "child_process"
import { createInterface } from "readline"
import { stripAnthropicApiKey } from "@/utils/workspace-env"

/** Used when Settings › Voice names no talk model, and when the named one is
 *  refused. This line is the default. */
export const TALK_MODEL = "claude-haiku-4-5-20251001"
export const TALK_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const
export type TalkEffort = (typeof TALK_EFFORTS)[number]
export const TALK_EFFORT: TalkEffort = "medium"

/** `voice.talk`: the model (opus, sonnet, haiku) and effort a person picked. */
export interface TalkChoice { model?: string; effort?: TalkEffort }

/** Two equal keys run the same model at the same effort. */
export const talkKey = (c: TalkChoice = {}): string => `${c.model || TALK_MODEL} ${c.effort ?? TALK_EFFORT}`

export interface TurnUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number | null }

export interface LineModel {
  /** Stream the reply to `message`; the model keeps the conversation. An
   *  aborted reply stops yielding at once. */
  reply(message: string, signal?: AbortSignal): AsyncIterable<string>
  close(): void
  /** Tokens and cost of the last turn, when the backend reports them. */
  lastUsage?: TurnUsage
}

export interface LineModelOpts extends TalkChoice {
  system: string
  backend?: "cli" | "api"
  /** Told which model and effort really run, and when the default steps in. */
  log?: (msg: string) => void
}

export function createLineModel(opts: LineModelOpts): LineModel {
  const backend = opts.backend ?? (process.env.AGENTX_TALK_BACKEND === "api" ? "api" : "cli")
  return backend === "api" ? new ApiLineModel(opts) : new CliLineModel(opts)
}

/** `claude -p` over stream-json with tools, MCP, hooks and settings off. */
export const BARE_CLI_ARGS = [
  "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
  "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
  "--settings", '{"disableAllHooks":true}', "--setting-sources", "", "--no-session-persistence",
]

export function talkEnv(): NodeJS.ProcessEnv {
  const env = stripAnthropicApiKey({ ...process.env })
  delete env.CLAUDECODE
  // It wins over --effort, so the effort picked in Settings would not run.
  delete env.CLAUDE_CODE_EFFORT_LEVEL
  // No thinking before a spoken line: the CLI's default spent 4 to 14 s
  // of a lesson step on it (#500). Models from 5 on think by effort instead.
  env.MAX_THINKING_TOKENS = "0"
  return env
}

/** What Claude Code and the API say about a model that is gone or not ours. */
const REFUSED = /issue with the selected model|not_found_error/i

/** A warm `claude -p` process holding one speaker's side of the talk. */
export class CliLineModel implements LineModel {
  private child!: ChildProcessWithoutNullStreams
  private lines!: AsyncIterator<string>
  /** Turns run one at a time: each waits for the previous result line. */
  private queue: Promise<void> = Promise.resolve()
  private dead: string | null = null
  private seq = 0
  private model = ""
  private logged = false
  lastUsage?: TurnUsage

  constructor(private opts: LineModelOpts, private binary = "claude") {
    this.start(opts.model || TALK_MODEL)
  }

  private start(model: string): void {
    this.model = model
    this.logged = false
    const child = spawn(this.binary, [
      ...BARE_CLI_ARGS, "--include-partial-messages",
      "--model", model, "--effort", this.opts.effort ?? TALK_EFFORT, "--system-prompt", this.opts.system,
    ], { env: talkEnv(), stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams
    child.on("error", (e) => { if (this.child === child) this.dead = e.message })
    child.on("exit", (code) => { if (this.child === child) this.dead ??= `claude exited (${code})` })
    child.stdin.on("error", () => {})
    child.stderr.resume()
    this.child = child
    this.lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  }

  reply(message: string, signal?: AbortSignal): AsyncIterable<string> {
    const out = new Channel<string>()
    const prev = this.queue
    // Read to the result line even when the caller stops listening, so the
    // next turn starts on its own output. An abort asks claude to stop the
    // turn (its result follows within tens of ms) rather than waiting out
    // the reply.
    const turn = (async () => {
      await prev
      if (this.dead) throw new Error(this.dead)
      if (signal?.aborted) return out.end()
      const send = () => this.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: message } }) + "\n")
      send()
      const interrupt = () => this.child.stdin.write(JSON.stringify({
        type: "control_request", request_id: `interrupt-${++this.seq}`, request: { subtype: "interrupt" },
      }) + "\n")
      signal?.addEventListener("abort", interrupt, { once: true })
      try {
        await this.readTurn(out, signal).catch((e) => {
          // A refused model says nothing first, so the same turn can run again.
          if (this.dead || signal?.aborted || this.model === TALK_MODEL || !REFUSED.test(e.message)) throw e
          this.opts.log?.(`[talk-model] ${this.model} is not available, using ${TALK_MODEL}`)
          const old = this.child
          this.start(TALK_MODEL)
          old.kill()
          send()
          return this.readTurn(out, signal)
        })
      } finally { signal?.removeEventListener("abort", interrupt) }
    })().catch((e) => out.fail(e))
    this.queue = turn.then(() => {}, () => {})
    return out.read(signal)
  }

  /** Resolves when no turn is under way, a stopped one included. */
  settled(): Promise<void> { return this.queue }

  private async readTurn(out: Channel<string>, signal?: AbortSignal): Promise<void> {
    // A stopped turn's result reports no tokens at all: they are taken from
    // the stream, the text counted at 4 characters a token (an estimate).
    let begun: any
    let chars = 0
    for (;;) {
      const next = await this.lines.next()
      if (next.done) throw new Error(this.dead ?? "claude closed its output")
      let ev: any
      try { ev = JSON.parse(next.value) } catch { continue }
      if (ev.type === "system" && ev.subtype === "init" && !this.logged) {
        this.logged = true
        const effort = ev.per_turn_effort_active === false ? "no effort level" : `effort ${this.opts.effort ?? TALK_EFFORT}`
        this.opts.log?.(`[talk-model] ${ev.model ?? this.model}, ${effort}`)
      }
      if (ev.type === "result") {
        const u = signal?.aborted && begun && !ev.usage?.output_tokens
          ? { ...begun, output_tokens: Math.max(begun.output_tokens ?? 0, Math.ceil(chars / 4)) } : ev.usage ?? {}
        this.lastUsage = {
          inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0,
          cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          costUsd: typeof ev.total_cost_usd === "number" ? ev.total_cost_usd : null,
        }
        // An interrupted turn ends as an error; that is the abort working.
        if (ev.is_error && !signal?.aborted) throw new Error(String(ev.result ?? ev.subtype ?? "model error").slice(0, 200))
        return out.end()
      }
      if (ev.type === "stream_event" && ev.event?.type === "message_start") begun = ev.event.message?.usage
      const d = ev.type === "stream_event" && ev.event?.type === "content_block_delta" ? ev.event.delta : null
      if (d?.type === "text_delta") { chars += d.text.length; out.push(d.text as string) }
    }
  }

  close(): void {
    this.dead ??= "closed"
    this.child.stdin.end()
    this.child.kill()
  }
}

/** A direct streaming call through the provider layer; history kept here. */
export class ApiLineModel implements LineModel {
  private history: Array<{ role: "user" | "assistant"; content: string }> = []

  private picked?: { model: string; effort?: TalkEffort }

  constructor(private opts: LineModelOpts) {}

  async *reply(message: string, signal?: AbortSignal): AsyncIterable<string> {
    const { createProvider } = await import("@/agent/providers")
    const provider = createProvider("claude") as any
    this.history.push({ role: "user", content: message })
    const picked = this.picked ??= await this.resolve()
    let said = ""
    try {
      for await (const ev of provider.generateRawStream(this.history, this.opts.system, [], {
        // Thinking counts against maxTokens on a model that takes an effort.
        ...picked, maxTokens: picked.effort ? 4096 : 400, abortSignal: signal,
      })) {
        if (ev.type === "error") { if (signal?.aborted) return; throw new Error(ev.error) }
        if (ev.type === "text_delta") { said += ev.text; yield ev.text }
      }
    } catch (e) {
      if (said || signal?.aborted || picked.model === TALK_MODEL || !REFUSED.test((e as Error).message)) throw e
      this.use({ model: TALK_MODEL }, `${picked.model} is not available, using ${TALK_MODEL}`)
      this.history.pop()
      yield* this.reply(message, signal)
      return
    } finally {
      // Keep the turn order valid for the next call, even when cut short.
      if (this.history.at(-1)?.role === "user") this.history.push({ role: "assistant", content: said || "…" })
    }
  }

  private use(picked: { model: string; effort?: TalkEffort }, note: string) {
    this.opts.log?.(`[talk-model] ${note}`)
    return this.picked = picked
  }

  /** The API takes full ids, and an effort only on a model that has one. */
  private async resolve() {
    const { readTalkModels } = await import("./talk-models")
    const want = this.opts.model
    if (!want) return this.use({ model: TALK_MODEL }, `${TALK_MODEL}, no effort level`)
    const found = await readTalkModels().then((l) => l.models.find((m) => m.id === want), () => undefined)
    // A full id written in the settings file is sent as it is.
    const model = found?.resolved ?? (want.startsWith("claude-") ? want : undefined)
    if (!model) return this.use({ model: TALK_MODEL }, `${want} is not available, using ${TALK_MODEL}`)
    const effort = found?.effort ? this.opts.effort ?? TALK_EFFORT : undefined
    return this.use({ model, effort }, `${model}, ${effort ? `effort ${effort}` : "no effort level"}`)
  }

  close(): void {}
}

/** A one-reader async queue: a producer pushes, `read` yields until end. */
export class Channel<T> {
  private items: T[] = []
  private done = false
  private error: Error | null = null
  private wake: (() => void) | null = null

  push(v: T): void { this.items.push(v); this.wake?.() }
  end(): void { this.done = true; this.wake?.() }
  fail(e: unknown): void { this.error = e instanceof Error ? e : new Error(String(e)); this.end() }

  async *read(signal?: AbortSignal): AsyncIterable<T> {
    const onAbort = () => this.wake?.()
    signal?.addEventListener("abort", onAbort)
    try {
      for (;;) {
        if (signal?.aborted) return
        if (this.items.length) { yield this.items.shift()!; continue }
        if (this.error) throw this.error
        if (this.done) return
        await new Promise<void>((r) => { this.wake = r })
        this.wake = null
      }
    } finally {
      signal?.removeEventListener("abort", onAbort)
    }
  }
}
