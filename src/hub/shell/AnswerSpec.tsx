// Hub parts inside an agent's answer (#2755, #3081): a fenced ```openui
// block in the answer is OpenUI Lang (thesysdev/openui, MIT) and is drawn
// with the Hub parts in answer-parts.tsx instead of shown as code. While the
// reply streams, an open block draws as it arrives; once it is closed, a
// block that does not parse cleanly against the parts stays code.
import { Renderer, createParser } from "./openui"
import { answerLibrary } from "./answer-parts"

export const SPEC_FENCE = "openui"

export type AnswerPart = { kind: "md"; text: string } | { kind: "ui"; source: string; streaming: boolean }

const FENCE = new RegExp("^```" + SPEC_FENCE + "[ \\t]*\\n([\\s\\S]*?)\\n```[ \\t]*$", "gm")
const OPEN = new RegExp("^```" + SPEC_FENCE + "[ \\t]*\\n", "gm")
const CLOSE = /^```[ \t]*$/m

const parser = createParser(answerLibrary.toJSONSchema(), answerLibrary.root)

/** True when a whole block draws: it has a root and every part and
 *  argument fits the library. */
export function parsesCleanly(source: string): boolean {
  const r = parser.parse(source)
  return r.root != null && r.meta.errors.length === 0 && r.meta.unresolved.length === 0
}

/** Splits an answer into markdown and UI blocks. A closed block becomes UI
 *  only when it parses cleanly. While streaming, a last block still open
 *  becomes UI too, so it draws as it arrives. */
export function splitAnswer(md: string, streaming = false): AnswerPart[] {
  const parts: AnswerPart[] = []
  let last = 0
  for (const m of md.matchAll(FENCE)) {
    if (!parsesCleanly(m[1])) continue
    const at = m.index ?? 0
    if (at > last) parts.push({ kind: "md", text: md.slice(last, at) })
    parts.push({ kind: "ui", source: m[1], streaming: false })
    last = at + m[0].length
  }
  let tail = md.slice(last)
  if (streaming) {
    const open = [...tail.matchAll(OPEN)].pop()
    const body = open ? tail.slice((open.index ?? 0) + open[0].length) : ""
    if (open && !CLOSE.test(body)) {
      parts.push({ kind: "md", text: tail.slice(0, open.index) })
      parts.push({ kind: "ui", source: body, streaming: true })
      tail = ""
    } else {
      // Hold back a last line that may still become the block's opening
      // fence ("```", "```op", "```openui"), so it never shows as code first.
      const line = tail.slice(tail.lastIndexOf("\n") + 1)
      if (line && ("```" + SPEC_FENCE).startsWith(line.trimEnd())) tail = tail.slice(0, tail.length - line.length)
    }
  }
  parts.push({ kind: "md", text: tail })
  return parts.filter((p) => p.kind === "ui" || p.text.trim() !== "")
}

export function AnswerSpec({ source, streaming }: { source: string; streaming: boolean }) {
  return (
    <div data-shell="answer-spec" aria-busy={streaming} className="my-2">
      <Renderer response={source} library={answerLibrary} isStreaming={streaming} />
    </div>
  )
}
