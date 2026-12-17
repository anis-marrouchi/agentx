// --- The first line of a voice answer, said before the work is done ---
//
// A voice turn that runs tools kept the owner waiting for the whole turn:
// half a minute at the median, up to two minutes, before a word was said.
// The agent is asked (FIRST_LINE_INSTRUCTION) to write one short sentence
// before its first tool call: the answer, when it already knows it, or
// what it is about to do. That sentence is in the text the run streams,
// so it can be said at once, while the tools run.
//
// It is said only when a tool call follows it: the turn is then long, and
// the sentence is not part of the final answer, which is the text after
// the last tool call. A turn that answers without tools is said whole at
// the end, as before, so nothing is said twice.

import { toSpeakable } from "./speakable"

/** Added to the voice system append when `voice.firstLine` is on. */
export const FIRST_LINE_INSTRUCTION =
  "[VOICE FIRST LINE] When answering needs a tool or more than a few seconds of work, first write one " +
  "short sentence, before your first tool call: the answer if you already know it, or what you are about " +
  "to do. It reaches the listener at once. Then do the work, and end with the result; do not " +
  "repeat that first sentence."

/** The longest first line said, in characters: one or two short sentences. */
export const FIRST_LINE_MAX_CHARS = 240

/** True when a raw run event starts a tool call of the agent itself (not of
 *  one of its sub-agents), for the runtimes AgentX drives. */
export function startsToolCall(event: unknown): boolean {
  const e = event as Record<string, any> | null
  if (!e || typeof e !== "object") return false
  // Claude Code stream-json: a partial message opens a tool_use block, or
  // the assistant snapshot carries one.
  if (e.parent_tool_use_id) return false
  if (e.type === "stream_event") {
    const inner = e.event
    return inner?.type === "content_block_start" && inner.content_block?.type === "tool_use"
  }
  if (e.type === "assistant") {
    const blocks = e.message?.content
    return Array.isArray(blocks) && blocks.some((b: any) => b?.type === "tool_use")
  }
  // Codex exec --json.
  if (e.type === "item.started") {
    return ["command_execution", "mcp_tool_call", "file_change", "web_search"].includes(e.item?.type)
  }
  // The in-process orchestrator's stream.
  return e.type === "tool_call"
}

/** True when a raw run event starts a call of `agentx_computer` (#3410). */
export function startsComputerCall(event: unknown): boolean {
  if (!startsToolCall(event)) return false
  const e = event as Record<string, any>
  const names = [e.event?.content_block?.name, e.item?.tool, e.name, ...(e.message?.content ?? []).map((b: any) => b?.name)]
  return names.some((n) => typeof n === "string" && n.endsWith("agentx_computer"))
}

/** The first one or two sentences of `text`, ready to be spoken; "" when
 *  there is nothing worth saying. */
export function firstLineOf(text: string, max = FIRST_LINE_MAX_CHARS): string {
  // Only the first paragraph: what came before the first tool call.
  const para = text.trim().split(/\n\s*\n/)[0] ?? ""
  // toSpeakable never cuts below its own floor, so cut here first.
  const plain = toSpeakable(para, 1_000).trim()
  if (plain.split(/\s+/).filter(Boolean).length < 2) return ""
  if (plain.length <= max) return plain
  const sentences = plain.match(/[^.!?]+[.!?]+(\s|$)/g) ?? []
  let out = ""
  for (const s of sentences) {
    if ((out + s).trim().length > max) break
    out += s
  }
  if (out.trim()) return out.trim()
  // One long sentence: cut at a word and close it.
  const cut = plain.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[,;:\s]+$/, "")}…`
}

/** The answer to speak at the end, without a first line already said. */
export function withoutFirstLine(answer: string, said: string | null): string {
  if (!said) return answer
  const a = answer.trimStart()
  if (!a.startsWith(said)) return answer
  const rest = a.slice(said.length).trimStart()
  return rest || answer
}

/** The written answer with a first line already said at its start, so it
 *  reads whole: the final answer is the text after the last tool call. */
export function withFirstLine(answer: string, said: string | null | undefined): string {
  if (!said || !answer.trim() || answer.trimStart().startsWith(said)) return answer
  return `${said}\n\n${answer}`
}

export interface FirstLineWatch {
  /** The run's onDelta: the text so far. */
  onDelta: (delta: string, full: string) => void
  /** The run's onEvent: a raw runtime event. */
  onEvent: (event: unknown) => void
  /** The line said, null when none was. */
  said: () => string | null
  /** The turn ended: nothing more is said. */
  end: () => void
}

/** Watches one run: says its first line once, when a tool call follows it. */
export function watchFirstLine(say: (line: string) => void): FirstLineWatch {
  let text = ""
  let line: string | null = null
  let over = false
  return {
    onDelta: (_delta, full) => { if (!line && !over) text = full },
    onEvent: (event) => {
      if (line || over || !text.trim() || !startsToolCall(event)) return
      const l = firstLineOf(text)
      if (!l) return
      line = l
      try { say(l) } catch { /* saying it must never break the turn */ }
    },
    said: () => line,
    end: () => { over = true },
  }
}
