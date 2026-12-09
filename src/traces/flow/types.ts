// --- Run flow: the typed shape one run's diagram is drawn from (#3138) ---
//
// One adapter (build.ts) fills it from what AgentX and the CLI already
// record: the run row (task_traces), its steps, and the Claude Code session
// log. The CLI, the trace.flow action and the Hub's Flow tab all read this
// shape; none of them parse logs themselves (orca-design V8).

export interface FlowTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** One API call the model made inside the run. */
export interface FlowCall {
  /** Provider message id. */
  id: string
  model: string | null
  /** When the request went out (the log's api-request time), epoch ms. */
  start: number | null
  /** When the answer was written, epoch ms. */
  end: number
  tokens: FlowTokens & { thinking: number }
}

/** One tool the model called, from tool_use to tool_result. */
export interface FlowTool {
  id: string
  name: string
  /** The call that asked for it. */
  callId: string
  start: number
  end: number | null
  /** Size of what came back, in characters. */
  resultChars: number | null
  error: boolean
  /** Its input, cut to a short line. */
  input: string
}

/** A part of the prompt sent on call 1, by size. */
export interface PromptBlock {
  name: string
  chars: number
  /** Call 1's measured prompt split by size: an estimate. */
  estTokens: number
}

export type FlowBoxKind = "trigger" | "prompt" | "call" | "tool" | "reply"

export interface FlowBox {
  kind: FlowBoxKind
  title: string
  detail?: string
  start?: number | null
  end?: number | null
  ms?: number | null
  tokens?: Partial<FlowTokens> & { thinking?: number; prompt?: number }
  /** USD; the run's own cost split by list price across its calls. */
  cost?: number
  blocks?: PromptBlock[]
  resultChars?: number | null
  error?: boolean
  /** The one costliest call (orca-design V6). */
  costliest?: boolean
  /** Where the box's numbers come from, in words. */
  source: string
}

export interface FlowCheck {
  name: string
  ok: boolean
  detail: Record<string, unknown>
}

/** The run row's figures the diagram is checked against. */
export interface FlowRun {
  taskId: string
  agentId: string
  channel: string | null
  chatId: string | null
  model: string | null
  status: string
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
  tokens: FlowTokens
  costUsd: number | null
  numTurns: number | null
  resumed: boolean | null
  wakeKind: string | null
  startTokens: number | null
}

export interface RunFlow {
  run: FlowRun
  /** In time order: trigger, prompt, then calls each followed by their tools, reply. */
  boxes: FlowBox[]
  checks: FlowCheck[]
  /** What the recorded data cannot show for this run, in words. */
  gaps: string[]
  /** The log the boxes were read from, home folder as ~, and how it was found. */
  source?: { log: string; matchedBy: "session" | "window" }
}
