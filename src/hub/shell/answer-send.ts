// A form in an agent's answer sends the next message of the chat (#3081 PR 3).
// The chat page gives its send through AnswerSendContext; where no page gives
// one (a read-only conversation), a form is drawn only. Kept apart from
// answer-parts.tsx so the chat page can give it without loading OpenUI.
import { createContext } from "react"

/** Sends one chat message; true once the Hub has it. */
export type AnswerSend = (message: string) => Promise<boolean>

export const AnswerSendContext = createContext<AnswerSend | null>(null)

/** What an @ToAssistant step asks: OpenUI hands a part its action as a
 *  plan of steps; the first continue_conversation step is the one sent. */
export function askedBy(action: unknown): { message: string; context?: unknown } | null {
  const list = (action as { steps?: unknown } | null | undefined)?.steps
  if (!Array.isArray(list)) return null
  const step = list.find((s) => (s as { type?: unknown })?.type === "continue_conversation") as { message?: unknown; context?: unknown } | undefined
  return step && typeof step.message === "string" ? { message: step.message, context: step.context } : null
}

/** The message a form sends: its lead line, then one line per answered
 *  field, then the step's context (hidden data the agent asked to get back). */
export function formMessage(lead: string, answers: [label: string, value: string][], context?: unknown): string {
  const lines = answers.filter(([, v]) => v.trim() !== "").map(([l, v]) => l + ": " + v.trim())
  if (context !== undefined) lines.push("Context: " + JSON.stringify(context))
  return [lead.trim(), ...lines].filter(Boolean).join("\n")
}

/** One send per form: a second tap while the first is on its way, or after
 *  it got through, sends nothing. A send that failed may be tried again. */
export function sendGate() {
  let state: "idle" | "sending" | "sent" = "idle"
  return {
    get state() { return state },
    run(send: () => Promise<boolean>): Promise<boolean> {
      if (state !== "idle") return Promise.resolve(false)
      state = "sending"
      return send().then(
        (ok) => { state = ok ? "sent" : "idle"; return ok },
        () => { state = "idle"; return false },
      )
    },
  }
}
