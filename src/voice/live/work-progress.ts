// --- The steps of an agent run, as the live voice hears them (#3476) ---
//
// The owner 12-17: "Not the stream of the screen, the stream of the agent
// response while it's acting." While handed-over work runs, the voice hears
// each step as it lands instead of one answer at the end:
//
//   step   a tool call starts: its plain line ("Reading a web page")
//   done   that tool call finished, or failed
//   text   what the agent wrote before its next tool call ("Opening the
//          game now."): the text after its last call is the answer, so it
//          is never sent twice
//
// Like the orb's pill (#2838), a step carries only the tool's NAME as a
// plain line: never its input or its output, so no path, command, id or key
// is ever said. The one exception is a finished screen action (option A,
// review 12-17): its own summary ("Clicked "New game"") is said when it is
// one of a few known shapes and holds no path, command, id or link; every
// other finished step stays "done" / "did not work". Read off Claude Code's
// stream-json, the runtime voice runs use; other runtimes give no steps and
// keep the one answer at the end.
//
// Gemini Live (#3565, the owner 12-19: "it should send everything relevant"):
// with `detail` on, a step also says WHAT it acted on (the command's own
// description, a file's name, a search, a PR number) and a finished step
// what it FOUND (the first lines of its result, or a count). Both are
// cleaned first: secrets redacted, paths and links named, never spelled.
// The voice hears them as words to use, not to read out; Claude voice,
// which says every step aloud, keeps the label alone.

import { stepLabel } from "../step-label"
import { withoutMarkup, withoutPaths } from "../sentences"
import { spokenWordsSoFar } from "@/channels/ui-directive"
import { redactSecrets } from "@/agents/memory-trust"

export { withoutPaths }

export type WorkProgress =
  | { kind: "step"; doing: string; detail?: string }
  | { kind: "done"; doing: string; failed: boolean; said?: string; detail?: string; found?: string }
  | { kind: "text"; text: string }
  // The work is handed over but the agent has not started it yet: it is
  // finishing an earlier run (#3524). A real step, so the voice has
  // something true to say instead of inventing progress. `behind`: what it
  // waits for, in plain words, when the queue knows it (#3767).
  | { kind: "waiting"; behind?: string }

/** No first event this long after a hand-over: the voice is told the agent
 *  has not started yet (#3524). */
export const WAITING_STEP_MS = 5_000

/** Longest piece of the agent's own text sent as one step. */
export const PROGRESS_TEXT_MAX = 300
/** Longest "what it acted on" of a step (#3565). */
export const DETAIL_MAX = 100
/** Longest "what it found" of a finished step (#3565). */
export const FOUND_MAX = 160

/** Turns a run's raw events and text deltas into its steps, each once. */
export class ProgressFeed {
  private seen = new Set<string>()
  private open = new Map<string, { doing: string; tool: string; detail?: string }>()
  private text = ""

  /** `detail`: each step says what it acted on and what it found (#3565). */
  constructor(private emit: (p: WorkProgress) => void, private opts: { detail?: boolean } = {}) {}

  /** A text delta of the run. */
  delta(d: string): void { this.text += d }

  /** A raw event of the run. */
  event(event: unknown): void {
    const e = event as Record<string, any> | null
    // Its sub-agents' steps are theirs, not the agent's.
    if (!e || typeof e !== "object" || e.parent_tool_use_id) return
    // With detail, a step waits for the snapshot: only it has the input.
    for (const t of toolStartsOf(e, this.opts.detail === true)) {
      if (this.seen.has(t.id)) continue
      this.seen.add(t.id)
      this.flushText()
      const detail = this.opts.detail ? stepDetail(t.tool, t.input) : null
      this.open.set(t.id, { doing: t.doing, tool: t.tool, ...(detail ? { detail } : {}) })
      this.emit({ kind: "step", doing: t.doing, ...(detail ? { detail } : {}) })
    }
    for (const r of toolEndsOf(e)) {
      const call = this.open.get(r.id)
      if (!call) continue
      this.open.delete(r.id)
      const said = r.failed ? null : safeResult(call.tool, r.text)
      const found = this.opts.detail ? resultGist(call.tool, r.text) : null
      this.emit({
        kind: "done", doing: call.doing, failed: r.failed,
        ...(said ? { said } : {}), ...(call.detail ? { detail: call.detail } : {}), ...(found ? { found } : {}),
      })
    }
  }

  /** The text written so far goes as a step: a tool call follows it. */
  private flushText(): void {
    // Lines lose their list and heading marks before they are joined (#3545).
    const t = withoutPaths(withoutMarkup(spokenWordsSoFar(this.text, true))).replace(/\s+/g, " ").trim()
    this.text = ""
    if (!/\w/.test(t)) return
    this.emit({ kind: "text", text: t.length > PROGRESS_TEXT_MAX ? t.slice(0, PROGRESS_TEXT_MAX - 1) + "…" : t })
  }
}

/** Tool calls an event starts, with their plain line. A partial message
 *  opens a tool_use block (its name only) before the snapshot (with its
 *  input) comes: both carry the block's id, so a call is counted once. */
type ToolStart = { id: string; doing: string; tool: string; input?: Record<string, unknown> }
function toolStartsOf(e: Record<string, any>, snapshotOnly = false): ToolStart[] {
  if (e.type === "stream_event") {
    if (snapshotOnly) return []
    const b = e.event?.type === "content_block_start" ? e.event.content_block : null
    // A skill's name is in its input: wait for the snapshot.
    if (b?.type !== "tool_use" || typeof b.id !== "string" || b.name === "Skill") return []
    const tool = String(b.name ?? "")
    const doing = stepLabel(tool)
    return doing ? [{ id: b.id, doing, tool }] : []
  }
  if (e.type !== "assistant" || !Array.isArray(e.message?.content)) return []
  const out: ToolStart[] = []
  for (const b of e.message.content) {
    if (b?.type !== "tool_use" || typeof b.id !== "string") continue
    const tool = String(b.name ?? "")
    const input = b.input && typeof b.input === "object" ? b.input as Record<string, unknown> : undefined
    const doing = stepLabel(tool, input)
    if (doing) out.push({ id: b.id, doing, tool, ...(input ? { input } : {}) })
  }
  return out
}

/** Tool calls an event finishes: Claude Code sends their results back as a user message. */
function toolEndsOf(e: Record<string, any>): Array<{ id: string; failed: boolean; text: string }> {
  if (e.type !== "user" || !Array.isArray(e.message?.content)) return []
  return e.message.content
    .filter((b: any) => b?.type === "tool_result" && typeof b.tool_use_id === "string")
    .map((b: any) => ({ id: b.tool_use_id, failed: b.is_error === true, text: resultText(b.content) }))
}

function resultText(c: unknown): string {
  if (typeof c === "string") return c
  if (!Array.isArray(c)) return ""
  return c.map((p: any) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("\n")
}

/** The screen tool, under any MCP server prefix. */
const SCREEN_TOOL = /(^|__)agentx_computer$/
/** The screen action summaries safe to say (src/daemon/computer-api.ts
 *  describeComputer): what was clicked, pressed, scrolled, opened or zoomed.
 *  Typing, selecting and reading the screen carry the person's own text or
 *  the screen's contents, so they stay "done". */
const SAFE_RESULT = /^(Clicked|Pressed|Scrolled|Opened|Zoomed) /
/** Anything that looks like a path, command, id, link or key. */
const UNSAFE_BIT = /[\/\\`$|;<>{}=@~]|https?:|www\.|\b[0-9a-f]{8,}\b|\b(?=\w*\d)(?=\w*[a-z])\w{6,}\b|\d{5,}/i
/** Longest result line said. */
export const SAFE_RESULT_MAX = 80

/** A finished step's result as a line safe to say, or null (#2838 kept). */
export function safeResult(tool: string, text: string): string | null {
  if (!SCREEN_TOOL.test(tool)) return null
  const first = text.split("\n")[0] ?? ""
  // Its timings ("(click 120 ms, …)") are for the agent, not the ear.
  const line = first.replace(/\s*\([^)]*\bms\)/, "").replace(/"/g, "").replace(/\.$/, "").replace(/\s+/g, " ").trim()
  if (!SAFE_RESULT.test(line) || line.length > SAFE_RESULT_MAX || UNSAFE_BIT.test(line)) return null
  return line
}

/** A line cut to its words: secrets redacted, paths and links named, never
 *  spelled, no markup, on one line, at most `max` long. */
function clean(text: string, max: number): string {
  // Colour codes of a terminal are not words.
  const t = withoutPaths(withoutMarkup(redactSecrets(text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")))).replace(/\s+/g, " ").trim()
  return t.length > max ? t.slice(0, max - 1) + "…" : t
}

const str = (v: unknown): string => (typeof v === "string" ? v : "")

/** The plain words of a command line: its leading "cd x &&" dropped, then
 *  its first few words, stopping at anything that is not a word. */
export function commandHead(command: string): string {
  const line = command.split("\n")[0]!.replace(/^\s*cd\s+\S+\s*&&\s*/, "")
  const words: string[] = []
  for (const w of line.trim().split(/\s+/)) {
    if (!/^[A-Za-z0-9._#:-]+$/.test(w) || w.startsWith("-") || words.length === 5) break
    words.push(w)
  }
  return words.join(" ")
}

/** What a step acts on, in a few words (#3565): the command's own
 *  description, a file's name, a search, a page's site, a PR. */
export function stepDetail(tool: string, input?: Record<string, unknown>): string | null {
  if (!input) return null
  let d = ""
  if (tool === "Bash") d = str(input.description) || commandHead(str(input.command))
  else if (["Read", "Edit", "MultiEdit", "Write", "NotebookEdit"].includes(tool)) d = (str(input.file_path) || str(input.notebook_path)).split("/").pop() ?? ""
  else if (tool === "Grep" || tool === "Glob") d = str(input.pattern) ? `for ${str(input.pattern)}` : ""
  else if (tool === "WebFetch") { try { d = new URL(str(input.url)).hostname } catch { d = "" } }
  else if (tool === "WebSearch") d = str(input.query)
  else if (tool === "Task" || tool === "Agent") d = str(input.description)
  else if (tool === "Skill") d = ""
  else if (tool.startsWith("mcp__")) {
    const n = input.pull_number ?? input.pullNumber ?? input.merge_request_iid ?? input.issue_number ?? input.issue_iid
    const kind = input.pull_number || input.pullNumber ? "PR" : input.merge_request_iid ? "MR" : "issue"
    d = typeof n === "number" || (typeof n === "string" && /^\d+$/.test(n)) ? `${kind} ${n}` : str(input.title) || str(input.description) || str(input.to) || str(input.agentId)
  }
  const out = clean(d, DETAIL_MAX)
  return /\w/.test(out) ? out : null
}

/** What a finished step found, in short (#3565): a count for reads and
 *  searches, nothing for edits (the step says it), else its first lines. */
export function resultGist(tool: string, text: string): string | null {
  const body = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim()
  if (["Edit", "MultiEdit", "Write", "NotebookEdit", "TodoWrite"].includes(tool)) return null
  if (tool === "Read") { const n = body ? body.split("\n").length : 0; return `${n} line${n === 1 ? "" : "s"}` }
  if (tool === "Grep" || tool === "Glob") {
    if (!body || /^No (files|matches) found/i.test(body)) return "nothing found"
    const n = body.split("\n").filter((l) => l.trim()).length
    return `${n} result${n === 1 ? "" : "s"}`
  }
  if (!body) return tool === "Bash" ? "no output" : null
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => /\w/.test(l))
  const out = clean(lines.slice(0, 2).join(" · "), FOUND_MAX)
  return /\w/.test(out) ? out : null
}

/** One step as Gemini Live hears it (#3565): its label, what it acted on
 *  and, once finished, what it found. Words for the voice to use, so a
 *  person asking "what is it doing" hears the real step. */
export function progressNews(p: WorkProgress): string {
  if (p.kind === "step") return p.detail ? `${p.doing}: ${p.detail}.` : `${p.doing}.`
  if (p.kind === "done") {
    const what = p.detail ? `${p.doing} (${p.detail})` : p.doing
    if (p.failed) return `${what} did not work${p.found ? `: ${p.found}` : ""}.`
    if (p.said) return `${p.said}.`
    return p.found ? `${what} returned: ${p.found}` : `${what}: done.`
  }
  return progressLine(p)
}

/** A step as Claude voice says it (#3572): with what it acts on when
 *  that is plain words ("Running a command: Run the tests."), else its
 *  label alone; a command, path or pattern is never read out. */
export function progressSaid(p: WorkProgress): string {
  if (p.kind === "step" && p.detail && !UNSAFE_BIT.test(p.detail)) return `${p.doing}: ${p.detail}.`
  return progressLine(p)
}

/** One step as a line the voice can say. */
export function progressLine(p: WorkProgress): string {
  if (p.kind === "step") return `${p.doing}.`
  if (p.kind === "done") return p.failed ? `${p.doing} did not work.` : p.said ? `${p.said}.` : `${p.doing}: done.`
  if (p.kind === "waiting") return p.behind ? `Not started yet: ${p.behind}.` : "Not started yet."
  return p.text
}

/** One step for the log: never the agent's words, only their length. */
export function progressLog(p: WorkProgress): string {
  if (p.kind === "text") return `text (${p.text.length} chars)`
  const detail = "detail" in p && p.detail ? ` (detail ${p.detail.length} chars)` : ""
  if (p.kind === "step") return `start "${p.doing}"${detail}`
  if (p.kind === "waiting") return `waiting for the agent, not started${p.behind ? `: ${p.behind}` : ""}`
  return `${p.failed ? "failed" : "done"} "${p.doing}"${detail}${p.said ? ` (result ${p.said.length} chars)` : ""}${p.found ? ` (found ${p.found.length} chars)` : ""}`
}
