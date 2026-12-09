import { sideCall } from "@/usage/side-calls"
import { jobStateInText, type JobState } from "./run-state"

// --- A job's state read from the run's own end, not asked for (#3264) ---
//
// A run that ended without stating its job's state used to get one more
// full run in the same session, only to ask for it. Now one small-model
// call reads that run's final text and the tools it called, with no agent
// context, and gives the state or says it cannot tell. Cannot tell: the
// registry handles the run as one that stated nothing (stalled, asker told).

export const INFER_MODEL = "claude-haiku-4-5-20251001"
const ANSWER_MAX = 4000
const TOOLS_MAX = 40
const TIMEOUT_MS = 15_000

/** Marks a state that was read by the small model, not stated by the run. */
export const INFERRED_MARK = "[inferred]"

const PROMPT = `You read the last answer of an AI agent's run and the tools it called. Say the state of the agent's job at the end of that run.

Reply with ONE line only, one of:
State: done — <proof: the link, commit, comment or result the answer names>
State: continue — <what is left, and when if the answer says>
State: waiting — <on whom, until when if the answer says>
State: blocked — <why>
UNKNOWN

Rules:
- Use only what the answer says. Do not guess.
- done only when the answer says the work is finished and names its proof.
- When the answer is unclear, mixed or empty, reply UNKNOWN.`

export type Generate = (system: string, user: string) => Promise<string>

/** Bare, no thinking: a one-line judgment, like the other Haiku calls in
 *  the daemon. Non-bare took ~9 s and often gave no State: line (#3283 review). */
export const INFER_OPTIONS = { model: INFER_MODEL, maxTokens: 200, bare: true, noThinking: true } as const

/** The claude-code provider (or the one the node is set up with), as the
 *  daemon's headline and promise calls use: it honours bare (no tools) and
 *  noThinking. The Messages API provider ignores both and sends tools. */
export const INFER_PROVIDER = "claude-code"

async function haikuGenerate(system: string, user: string): Promise<string> {
  const { createProvider } = await import("@/agent/providers")
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    const result = await sideCall("job-state", INFER_MODEL, () => createProvider(INFER_PROVIDER).generate(
      [{ role: "system", content: system }, { role: "user", content: user }],
      { ...INFER_OPTIONS, abortSignal: ac.signal },
    ))
    return result.content
  } finally {
    clearTimeout(timer)
  }
}

/** The job state the run's own answer shows, or null when it cannot tell
 *  (or the call fails). */
export async function inferJobState(answer: string | undefined, tools: string[], generate: Generate = haikuGenerate): Promise<JobState | null> {
  const text = (answer ?? "").trim()
  if (!text) return null
  const user = [
    `Tools called: ${tools.length ? tools.slice(-TOOLS_MAX).join(", ") : "(none)"}`,
    "",
    "Last answer:",
    text.slice(-ANSWER_MAX),
  ].join("\n")
  const reply = await generate(PROMPT, user)
  return jobStateInText(reply.trim())
}
