#!/usr/bin/env node
// Speaks enough of `claude -p --input-format stream-json` for talk-model
// tests: each user message is answered word by word; an interrupt control
// request ends the turn at once, as an error result. It says which model and
// effort it was started with, refuses the model "gone", and lists models.
import { createInterface } from "readline"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n")
const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
const model = arg("--model")
const MODELS = [
  { value: "default", displayName: "Default", resolvedModel: "claude-opus-9", supportsEffort: true },
  { value: "haiku", displayName: "Haiku 9", resolvedModel: "claude-haiku-9", supportsEffort: true },
  { value: "opus", displayName: "Opus 9", resolvedModel: "claude-opus-9", supportsEffort: true },
]
let timer = null
const finish = (err) => { clearInterval(timer); timer = null; out({ type: "result", is_error: err, subtype: err ? "error_during_execution" : "success" }) }
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line)
  if (m.request?.subtype === "initialize") return out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { models: MODELS } } })
  if (m.type === "control_request") { out({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }); if (timer) finish(true); return }
  out({ type: "system", subtype: "init", model })
  if (model === "gone") return out({ type: "result", is_error: true, subtype: "success", result: "There's an issue with the selected model (gone). It may not exist or you may not have access to it." })
  const words = `You said ${m.message.content}. That is all.`.split(" ")
  let i = 0
  timer = setInterval(() => {
    if (i >= words.length) return finish(false)
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: (i ? " " : "") + words[i++] } } })
  }, 15)
})
