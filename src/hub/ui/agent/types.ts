// The agent components' input (#2755 wave 1). These shapes and adapt.ts are
// the only two files that change if the input becomes the AI SDK's
// UIMessage parts (decision 2 on the issue); the components only read
// what is written here.

/** One state set for every agent part (orca-design recipes §9). */
export type PartState = "pending" | "running" | "waiting" | "done" | "skipped" | "failed" | "cancelled"

/** A proof: a web link opens, anything else is shown as text. */
export interface PartProof { text: string; href: string | null }

/** One step of a plan. */
export interface PlanStepPart {
  id: string
  title: string
  state: PartState
  /** Who holds the step, as a display name. */
  owner?: string
  /** What proves it is done. */
  doneWhen?: string
  note?: string
  proof?: PartProof | null
  /** The added and removed lines of the PR its proof names (#2101 v4 PR 4). */
  counts?: LineCounts | null
}

/** A pull or merge request's added and removed lines: "+48 −112". */
export interface LineCounts { adds: number; dels: number }

/** One tool call: its input and output are shown as written, in mono. */
export interface ToolCallPart {
  id: string
  name: string
  state: PartState
  input?: unknown
  output?: unknown
  error?: string
  durationMs?: number
}

/** The agent's thinking. */
export interface ReasoningPart {
  text: string
  /** Still thinking: "Thinking…" instead of "Thought for N s". */
  streaming?: boolean
  durationMs?: number
}

/** A question that waits on a person. */
export interface ApprovalPart {
  id: string
  title: string
  /** Label and value lines under the title (Asks, Suggests, If no answer). */
  facts: [string, string][]
}
