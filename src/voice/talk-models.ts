// --- The models the talk model can run on (#3833) ---
//
// Read from Claude Code when asked, never typed here: a starting `claude`
// answers an `initialize` request with the models the signed-in account
// has, and no turn is spent on it. The names `opus`, `sonnet` and `haiku`
// always mean the latest of each, so a new release needs no change here.

import { spawn } from "child_process"
import { createInterface } from "readline"
import { BARE_CLI_ARGS, TALK_MODEL, talkEnv } from "./talk-model"

const FAMILIES = ["opus", "sonnet", "haiku"]
const TTL_MS = 5 * 60_000
const TIMEOUT_MS = 10_000

export interface TalkModelOption {
  /** What the setting stores: opus, sonnet or haiku. */
  id: string
  /** "Opus 5.6" */
  label: string
  /** The model id behind the name today. */
  resolved: string
  /** False when the model takes no effort level. */
  effort: boolean
}

export interface TalkModelList {
  models: TalkModelOption[]
  /** The model used when nothing is set. */
  fallback: Omit<TalkModelOption, "id">
}

let kept: { at: number; list: TalkModelList } | null = null
let asking: Promise<TalkModelList> | null = null

/** The list, kept for 5 minutes. Rejects when Claude Code gives none. */
export function readTalkModels(ask: () => Promise<unknown> = askClaude): Promise<TalkModelList> {
  if (kept && Date.now() - kept.at < TTL_MS) return Promise.resolve(kept.list)
  return asking ??= ask()
    .then((raw) => {
      const list = toList(raw)
      kept = { at: Date.now(), list }
      return list
    })
    .finally(() => { asking = null })
}

/** For tests: start from nothing. */
export function forgetTalkModels(): void { kept = null; asking = null }

function toList(raw: unknown): TalkModelList {
  const all: TalkModelOption[] = (Array.isArray(raw) ? raw : [])
    .filter((m) => typeof m?.value === "string" && typeof m.resolvedModel === "string")
    .map((m) => ({ id: m.value, label: String(m.displayName ?? m.value), resolved: m.resolvedModel, effort: m.supportsEffort === true }))
  const models = FAMILIES.flatMap((f) => all.find((m) => m.id === f) ?? [])
  if (!models.length) throw new Error("Claude Code gave no model list")
  const own = all.find((m) => m.id === TALK_MODEL || m.resolved === TALK_MODEL)
  return { models, fallback: { label: own?.label ?? TALK_MODEL, resolved: TALK_MODEL, effort: own?.effort ?? false } }
}

/** Ask a starting `claude` for its models; it is closed on the answer. */
export function askClaude(binary = "claude"): Promise<unknown> {
  return new Promise((ok, fail) => {
    const child = spawn(binary, BARE_CLI_ARGS, { env: talkEnv(), stdio: ["pipe", "pipe", "ignore"] })
    const timer = setTimeout(() => end(() => fail(new Error("Claude Code did not answer in time"))), TIMEOUT_MS)
    const end = (settle: () => void) => { clearTimeout(timer); settle(); child.kill() }
    child.on("error", (e) => end(() => fail(e)))
    child.on("exit", () => end(() => fail(new Error("Claude Code closed before it answered"))))
    child.stdin.on("error", () => {})
    createInterface({ input: child.stdout }).on("line", (line) => {
      let ev: any
      try { ev = JSON.parse(line) } catch { return }
      if (ev.type === "control_response") end(() => ok(ev.response?.response?.models))
    })
    child.stdin.write(JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } }) + "\n")
  })
}
