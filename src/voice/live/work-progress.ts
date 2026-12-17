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
// is ever said. Read off Claude Code's stream-json, the runtime voice runs
// use; other runtimes give no steps and keep the one answer at the end.

import { stepLabel } from "../step-label"

export type WorkProgress =
  | { kind: "step"; doing: string }
  | { kind: "done"; doing: string; failed: boolean }
  | { kind: "text"; text: string }

/** Longest piece of the agent's own text sent as one step. */
export const PROGRESS_TEXT_MAX = 300

/** Turns a run's raw events and text deltas into its steps, each once. */
export class ProgressFeed {
  private seen = new Set<string>()
  private open = new Map<string, string>()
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
      this.open.set(t.id, t.doing)
      this.emit({ kind: "step", doing: t.doing })
    }
    for (const r of toolEndsOf(e)) {
      const doing = this.open.get(r.id)
      if (!doing) continue
      this.open.delete(r.id)
      this.emit({ kind: "done", doing, failed: r.failed })
    }
  }

  /** The text written so far goes as a step: a tool call follows it. */
  private flushText(): void {
    const t = this.text.replace(/\s+/g, " ").trim()
    this.text = ""
    if (!/\w/.test(t)) return
    this.emit({ kind: "text", text: t.length > PROGRESS_TEXT_MAX ? t.slice(0, PROGRESS_TEXT_MAX - 1) + "…" : t })
  }
}

/** Tool calls an event starts, with their plain line. A partial message
 *  opens a tool_use block (its name only) before the snapshot (with its
 *  input) comes: both carry the block's id, so a call is counted once. */
function toolStartsOf(e: Record<string, any>): Array<{ id: string; doing: string }> {
  if (e.type === "stream_event") {
    const b = e.event?.type === "content_block_start" ? e.event.content_block : null
    // A skill's name is in its input: wait for the snapshot.
    if (b?.type !== "tool_use" || typeof b.id !== "string" || b.name === "Skill") return []
    const doing = stepLabel(String(b.name ?? ""))
    return doing ? [{ id: b.id, doing }] : []
  }
  if (e.type !== "assistant" || !Array.isArray(e.message?.content)) return []
  const out: Array<{ id: string; doing: string }> = []
  for (const b of e.message.content) {
    if (b?.type !== "tool_use" || typeof b.id !== "string") continue
    const doing = stepLabel(String(b.name ?? ""), b.input && typeof b.input === "object" ? b.input : undefined)
    if (doing) out.push({ id: b.id, doing })
  }
  return out
}

/** Tool calls an event finishes: Claude Code sends their results back as a user message. */
function toolEndsOf(e: Record<string, any>): Array<{ id: string; failed: boolean }> {
  if (e.type !== "user" || !Array.isArray(e.message?.content)) return []
  return e.message.content
    .filter((b: any) => b?.type === "tool_result" && typeof b.tool_use_id === "string")
    .map((b: any) => ({ id: b.tool_use_id, failed: b.is_error === true }))
}

/** One step as a line the voice can say. */
export function progressLine(p: WorkProgress): string {
  if (p.kind === "step") return `${p.doing}.`
  if (p.kind === "done") return p.failed ? `${p.doing} did not work.` : `${p.doing}: done.`
  return p.text
}

/** One step for the log: never the agent's words, only their length. */
export function progressLog(p: WorkProgress): string {
  if (p.kind === "text") return `text (${p.text.length} chars)`
  return p.kind === "step" ? `start "${p.doing}"` : `${p.failed ? "failed" : "done"} "${p.doing}"`
}
