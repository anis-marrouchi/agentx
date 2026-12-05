// --- Antigravity CLI (`agy`) print mode: its arguments and its stream (#2348) ---
//
// Checked against agy 1.5.19 on 28 Nov 2026. One run is
//   agy -p <prompt> --output-format stream-json [--conversation <id>]
// and stdout is one JSON event per line: `init`, `step_update`, `result`.
// Nothing here starts a process; runtime.ts does.

import { SECRET_KEY_WORDS, redactSecrets } from "./memory-trust"

/** The end of the live text that waits for the next delta: the last word,
 *  with a `Bearer ` or a secret key (`token: `, `password =`, `token ` whose
 *  colon has not come yet) before it, so a value split from its key at a
 *  space is still redacted (#2659). */
const HOLD_BACK = new RegExp(`(?:\\bBearer\\s+|\\b(?:${SECRET_KEY_WORDS})\\s*(?:[:=]\\s*)?)?\\S*$`, "i")

/** Every string in a parsed event, with credential shapes replaced. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactSecrets(value) as T
  if (Array.isArray(value)) return value.map(redactDeep) as T
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v)
    return out as T
  }
  return value
}

/** The variable that carries the picked Google account's folder (conventions/antigravity-cli.ts). */
export const AGY_HOME_VAR = "AGENTX_AGY_HOME"

/**
 * agy's env for the picked Google account (#2348 box 1): its folder becomes
 * HOME, on agy's process only, since agy keeps its sign-in under HOME. git
 * and the CLIs that read ~/.config keep the owner's real files. Without the
 * variable (the default account) the env is left as it is.
 */
export function agyAccountEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dir = env[AGY_HOME_VAR]?.trim()
  delete env[AGY_HOME_VAR]
  const real = env.HOME
  if (!dir || dir === real) return env
  if (real) {
    env.GIT_CONFIG_GLOBAL ??= `${real}/.gitconfig`
    env.XDG_CONFIG_HOME ??= `${real}/.config`
  }
  env.HOME = dir
  return env
}

/** The binary. It installs to ~/.local/bin, which the run's PATH includes. */
export const AGY_COMMAND = "agy"

export function agyMissingMessage(): string {
  return (
    `Antigravity CLI not found on PATH. Install it from https://antigravity.google and verify with  agy --version. ` +
    `If you don't intend to use the antigravity-cli engine, set the agent's tier to "claude-code", "codex-cli", "sdk", or "orchestrator" in agentx.json.`
  )
}

export function buildAgyArgs(o: {
  prompt: string
  model?: string
  bypass?: boolean
  resumeSessionId?: string
}): string[] {
  const args = ["-p", o.prompt, "--output-format", "stream-json"]
  if (o.model) args.push("--model", o.model)
  if (o.resumeSessionId) args.push("--conversation", o.resumeSessionId)
  if (o.bypass) args.push("--dangerously-skip-permissions")
  return args
}

/** agy's own test for a quota failure, from its binary (agy 1.5.x, read
 *  5 Dec 2026, #3077): a run that ends this way hit its plan limit. */
const AGY_QUOTA = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i

/** Whether an agy error says the plan limit was hit (#3077). */
export function agyQuotaError(text: string | undefined | null): boolean {
  return AGY_QUOTA.test(String(text ?? ""))
}

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 }

/** When the limit frees up, when the error says ("retry in 41s",
 *  "resets after 2h"); undefined otherwise. */
export function agyRetryAt(text: string, now: number): number | undefined {
  const m = text.match(/\b(?:retry|reset)s?\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*([smh])/i)
  return m ? now + Math.round(Number(m[1]) * UNIT_MS[m[2].toLowerCase()]) : undefined
}

/** One tool step as a short line for the move memo: its name and the first
 *  text argument (a path, a command), already redacted (#3077). */
function stepLine(name: string, input: Record<string, unknown>): string {
  const arg = Object.values(input).find((v): v is string => typeof v === "string" && v.trim() !== "")
  // Redacted whole, before the cut, so a token is never split past the matcher.
  return arg ? `${name} ${redactSecrets(arg.replace(/\s+/g, " ")).slice(0, 120)}` : name
}

export interface AgyUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0)

function toUsage(u: any): AgyUsage {
  // input_tokens leaves the cached part out (total = input + output), so the
  // cached tokens are kept apart, as on the other engines.
  return { inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens), cacheReadTokens: num(u.cache_read_tokens), cacheCreateTokens: 0 }
}

/** What one agy run said so far. Feed it stdout line by line. */
export class AgyStream {
  /** The answer as agy sent it. Never leaves this class unredacted (#2348). */
  private raw = ""
  /** How much of `raw` has gone out as deltas, and what went out. */
  private sentRaw = 0
  private sent = ""
  /** The CLI's own final answer, from the `result` event. */
  response?: string
  sessionId?: string
  model?: string
  error?: string
  private steps?: AgyUsage
  private total?: AgyUsage
  /** Tool steps whose start was told and whose end was not yet. */
  private openTools = new Set<string>()
  /** The tool steps this run finished, one short line each (#3077). */
  readonly toolSteps: string[] = []

  /** This run's tokens. The steps are summed because they belong to this
   *  run alone; the `result` total is the fallback when no step carried one. */
  get usage(): AgyUsage | undefined {
    return this.steps ?? this.total
  }

  /** The whole answer so far, redacted after the deltas are joined, so a
   *  token split across two deltas is still caught (#2348). */
  get text(): string {
    return redactSecrets(this.raw)
  }

  /** What has gone out as deltas so far. */
  get shown(): string {
    return this.sent
  }

  /** The held-back end of the answer, once the run is over. */
  flush(): string {
    return this.release(true)
  }

  /** Let out the answer up to its last whitespace, redacted. The last word
   *  (and a `Bearer ` or `token: ` before it) waits for the next delta: a
   *  token has no whitespace, so it always goes out whole, next to its key,
   *  and redaction can see it (#2348, #2659). */
  private release(final: boolean): string {
    const pending = this.raw.slice(this.sentRaw)
    const cut = final ? pending.length : pending.search(HOLD_BACK)
    if (cut <= 0) return ""
    this.sentRaw += cut
    const out = redactSecrets(pending.slice(0, cut))
    this.sent += out
    return out
  }

  /** Read one line. Returns the event when the line is one, the text it
   *  added to the answer, if any, and its tool step as claude-code events
   *  (#2606). A line that is not JSON returns null. */
  push(line: string): { event: any; delta?: string; toolEvents?: any[] } | null {
    if (!line.trim()) return null
    let event: any
    try { event = JSON.parse(line) } catch { return null }
    if (!event || typeof event !== "object") return null
    const rawDelta = event.event === "step_update" && event.step_update?.step_type === "agent_response" && typeof event.step_update.text_delta === "string"
      ? event.step_update.text_delta : ""
    // agy keeps its Google sign-in in a file the agent can read with a tool;
    // a token in any field never goes on to the log, the Task page or a reply (#2348).
    event = redactDeep(event)
    const body = event.init ?? event.step_update ?? event.result ?? {}
    const id = event.conversation_id ?? body.conversation_id
    if (typeof id === "string" && id) this.sessionId = id
    if (event.event === "init" && typeof body.model === "string") this.model = body.model
    if (event.event === "step_update") {
      if (body.usage && body.state === "DONE") {
        const u = toUsage(body.usage)
        const s = this.steps ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0 }
        this.steps = {
          inputTokens: s.inputTokens + u.inputTokens,
          outputTokens: s.outputTokens + u.outputTokens,
          cacheReadTokens: s.cacheReadTokens + u.cacheReadTokens,
          cacheCreateTokens: 0,
        }
      }
      if (rawDelta) {
        // Join the raw deltas, then redact what goes out: redacting each
        // delta alone lets the tail of a split token through (#2348).
        this.raw += rawDelta
        const delta = this.release(false)
        body.text_delta = delta
        return delta ? { event, delta } : { event }
      }
      if (body.step_type === "tool") {
        const toolEvents = this.toolEvents(body)
        if (toolEvents.length) return { event, toolEvents }
      }
    }
    if (event.event === "result") {
      if (body.usage) this.total = toUsage(body.usage)
      if (typeof body.response === "string") this.response = body.response
      if (body.status !== "SUCCESS") {
        // The error lists every model after its first line; keep the cause.
        const raw = typeof body.error === "string" && body.error.trim() ? body.error.trim() : `Antigravity CLI ended with status ${body.status ?? "unknown"}`
        this.error = raw.split("\nAvailable models:")[0]
      }
    }
    return { event }
  }

  /** A tool step as the assistant `tool_use` / user `tool_result` events
   *  claude-code sends, so the Task page, trace steps, tool tallies, turn
   *  watch and chat badges read agy's tools as they read Claude's (#2606).
   *  agy sends one ACTIVE line when a tool starts and one DONE line, with
   *  its output, when it ends. */
  private toolEvents(body: any): any[] {
    const info = body.tool_info && typeof body.tool_info === "object" ? body.tool_info : {}
    const name = typeof info.name === "string" && info.name ? info.name : typeof body.tool_name === "string" && body.tool_name ? body.tool_name : "tool"
    const id = `agy_${body.conversation_id ?? this.sessionId ?? ""}_${body.step_index ?? ""}`
    const input = info.parameters && typeof info.parameters === "object" ? info.parameters : {}
    const use = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } }
    const state = String(body.state ?? "")
    const failed = /ERROR|FAIL|CANCEL/i.test(state) || Boolean(info.error)
    if (state !== "DONE" && !failed) {
      if (this.openTools.has(id)) return []
      this.openTools.add(id)
      return [use]
    }
    this.toolSteps.push(stepLine(name, input) + (failed ? " (failed)" : ""))
    const out: any[] = this.openTools.delete(id) ? [] : [use]
    const raw = info.output ?? info.error
    const content = typeof raw === "string" ? raw : raw == null ? "" : JSON.stringify(raw)
    out.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: failed }] } })
    return out
  }
}
