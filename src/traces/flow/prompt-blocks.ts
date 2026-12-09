// --- What filled the prompt of call 1, by size (#3138) ---
//
// The provider bills the prompt as one number. The blocks here are sized in
// characters from what was sent (the request's system prompt and tool
// schemas, and the first message's AgentX blocks), and call 1's measured
// prompt is split across them by size. So each block's tokens are an
// estimate; their total is measured.

import type { ClaudeLogRun } from "./claude-log"
import type { PromptBlock } from "./types"

/** The AgentX blocks of the first message, by their opening marker. */
const MARKERS: Array<[string, RegExp]> = [
  ["Rules for this run", /\[Rules for this run/],
  ["Precedent cards", /Precedent cards:/],
  ["Wiki", /\[Institutional Wiki/],
  ["Workflow run", /\[Workflow run/],
  ["Agent memory", /\[Agent Memory/],
  ["Conversation history", /\[Conversation history/],
  ["Context on demand", /\[Context on demand/],
  ["Same-work note", /\[agentx:same-work/],
  ["Channel and message", /Channel: /],
]

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g

export function promptBlocks(log: Pick<ClaudeLogRun, "shape" | "firstUserText">, promptTokens: number): PromptBlock[] {
  const sized: Array<[string, number]> = []
  if (log.shape) {
    sized.push(["Claude Code system prompt", (log.shape.system ?? []).reduce((n, b) => n + (b.text?.length ?? 0), 0)])
    const tools = log.shape.tools ?? []
    sized.push([`Tool schemas (${tools.length})`, JSON.stringify(tools).length])
  }
  const text = log.firstUserText ?? ""
  if (text) {
    const reminders: string[] = text.match(REMINDER) ?? []
    const memory = reminders.filter((r) => r.includes("MEMORY.md")).reduce((n, r) => n + r.length, 0)
    const rest = reminders.reduce((n, r) => n + r.length, 0) - memory
    if (memory) sized.push(["Workspace memory index", memory])
    if (rest) sized.push(["CLAUDE.md, rules files, git status", rest])
    const body = text.replace(REMINDER, "")
    const cuts = MARKERS
      .map(([name, re]) => ({ name, at: body.search(re) }))
      .filter((c) => c.at >= 0)
      .sort((a, b) => a.at - b.at)
    if (!cuts.length || body.slice(0, cuts[0].at).trim()) cuts.unshift({ name: "Message", at: 0 })
    cuts.forEach((c, i) => sized.push([c.name, (cuts[i + 1]?.at ?? body.length) - c.at]))
  }
  const kept = sized.filter(([, n]) => n > 0)
  const chars = kept.reduce((n, [, c]) => n + c, 0) || 1
  return kept.map(([name, c]) => ({ name, chars: c, estTokens: Math.round((promptTokens * c) / chars) }))
}
