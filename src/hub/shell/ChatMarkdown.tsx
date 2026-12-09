// --- An agent's answer in the shell chat, rendered (#2101) ---
//
// The same renderer as the Task page conversation (#2163, AI Elements'
// Response through Streamdown): markdown, code with colours, tables, and a
// reply still being written (an open fence, a half table) without breaking.
// Raw HTML in an answer is not rendered (see Response.tsx). Loaded on its
// own (ShellPage lazy-loads this file), so Streamdown is not in the shell's
// first load.
//
// An ```openui block is drawn with Hub parts (AnswerSpec.tsx, #2755, #3081),
// as it streams; the rest of the answer stays markdown.
import { Response } from "../../web/task-conversation/elements/Response"
import { AnswerSpec, splitAnswer } from "./AnswerSpec"
import "../../web/task-conversation/styles.css"
import "./chat-markdown.css"

export default function ChatMarkdown({ md, streaming }: { md: string; streaming: boolean }) {
  const parts = splitAnswer(md, streaming)
  return (
    <div className="axc-reply" data-shell="answer">
      {parts.map((p, i) => p.kind === "ui"
        ? <AnswerSpec key={i} source={p.source} streaming={p.streaming} />
        : <Response key={i} md={p.text} streaming={streaming && i === parts.length - 1} />)}
    </div>
  )
}
