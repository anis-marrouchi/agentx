// --- The steps of an agent run, as the live voice hears them (#3476) ---
//
// Anis 12-17: "Not the stream of the screen, the stream of the agent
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
// Hakim 12-17): its own summary ("Clicked "New game"") is said when it is
// one of a few known shapes and holds no path, command, id or link; every
// other finished step stays "done" / "did not work". Read off Claude Code's
// stream-json, the runtime voice runs use; other runtimes give no steps and
// keep the one answer at the end.

import { stepLabel } from "../step-label"

export type WorkProgress =
  | { kind: "step"; doing: string }
  | { kind: "done"; doing: string; failed: boolean; said?: string }
  | { kind: "text"; text: string }
  // The work is handed over but the agent has not started it yet: it is
  // finishing an earlier run (#3524). A real step, so the voice has
  // something true to say instead of inventing progress.
  | { kind: "waiting" }

/** No first event this long after a hand-over: the voice is told the agent
 *  has not started yet (#3524). */
export const WAITING_STEP_MS = 5_000

/** Longest piece of the agent's own text sent as one step. */
export const PROGRESS_TEXT_MAX = 300

/** Turns a run's raw events and text deltas into its steps, each once. */
export class ProgressFeed {
  private seen = new Set<string>()
  private open = new Map<string, { doing: string; tool: string }>()
  private text = ""

  constructor(private emit: (p: WorkProgress) => void) {}

  /** A text delta of the run. */
  delta(d: string): void { this.text += d }

  /** A raw event of the run. */
  event(event: unknown): void {
    const e = event as Record<string, any> | null
    // Its sub-agents' steps are theirs, not the agent's.
    if (!e || typeof e !== "object" || e.parent_tool_use_id) return
    for (const t of toolStartsOf(e)) {
      if (this.seen.has(t.id)) continue
      this.seen.add(t.id)
      this.flushText()
      this.open.set(t.id, { doing: t.doing, tool: t.tool })
      this.emit({ kind: "step", doing: t.doing })
    }
    for (const r of toolEndsOf(e)) {
      const call = this.open.get(r.id)
      if (!call) continue
      this.open.delete(r.id)
      const said = r.failed ? null : safeResult(call.tool, r.text)
      this.emit({ kind: "done", doing: call.doing, failed: r.failed, ...(said ? { said } : {}) })
    }
  }

  /** The text written so far goes as a step: a tool call follows it. */
  private flushText(): void {
    const t = withoutPaths(this.text).replace(/\s+/g, " ").trim()
    this.text = ""
    if (!/\w/.test(t)) return
    this.emit({ kind: "text", text: t.length > PROGRESS_TEXT_MAX ? t.slice(0, PROGRESS_TEXT_MAX - 1) + "…" : t })
  }
}

/** The agent's own words are spoken as written, so a path or link it wrote
 *  would be read out (#3481 review). Each becomes "a file" / "a link":
 *  an absolute or home path, a relative one with two or more slashes,
 *  or one that ends in a file name. "and/or" stays. */
export function withoutPaths(text: string): string {
  return text
    // A segment never ends on ".", so the sentence's full stop stays.
    .replace(/\b(?:https?:\/\/|www\.)\S*[^\s.,;:!?)'"]/g, "a link")
    .replace(/(?<![\w/])(?:~|\.{1,2})?(?:\/[\w.@+-]*[\w@+-])+\/?/g, "a file")
    .replace(/(?<![\w/])[\w.@+-]*[\w@+-](?:\/[\w.@+-]*[\w@+-]){2,}\/?/g, "a file")
    .replace(/(?<![\w/])[\w.@+-]+\/[\w@+-]*\.\w{1,5}\b/g, "a file")
}

/** Tool calls an event starts, with their plain line. A partial message
 *  opens a tool_use block (its name only) before the snapshot (with its
 *  input) comes: both carry the block's id, so a call is counted once. */
function toolStartsOf(e: Record<string, any>): Array<{ id: string; doing: string; tool: string }> {
  if (e.type === "stream_event") {
    const b = e.event?.type === "content_block_start" ? e.event.content_block : null
    // A skill's name is in its input: wait for the snapshot.
    if (b?.type !== "tool_use" || typeof b.id !== "string" || b.name === "Skill") return []
    const tool = String(b.name ?? "")
    const doing = stepLabel(tool)
    return doing ? [{ id: b.id, doing, tool }] : []
  }
  if (e.type !== "assistant" || !Array.isArray(e.message?.content)) return []
  const out: Array<{ id: string; doing: string; tool: string }> = []
  for (const b of e.message.content) {
    if (b?.type !== "tool_use" || typeof b.id !== "string") continue
    const tool = String(b.name ?? "")
    const doing = stepLabel(tool, b.input && typeof b.input === "object" ? b.input : undefined)
    if (doing) out.push({ id: b.id, doing, tool })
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

/** One step as a line the voice can say. */
export function progressLine(p: WorkProgress): string {
  if (p.kind === "step") return `${p.doing}.`
  if (p.kind === "done") return p.failed ? `${p.doing} did not work.` : p.said ? `${p.said}.` : `${p.doing}: done.`
  if (p.kind === "waiting") return "Not started yet: the agent is finishing an earlier task first."
  return p.text
}

/** One step for the log: never the agent's words, only their length. */
export function progressLog(p: WorkProgress): string {
  if (p.kind === "text") return `text (${p.text.length} chars)`
  if (p.kind === "step") return `start "${p.doing}"`
  if (p.kind === "waiting") return "waiting for the agent, not started"
  return `${p.failed ? "failed" : "done"} "${p.doing}"${p.said ? ` (result ${p.said.length} chars)` : ""}`
}
