import { z } from "zod"
import { openDb } from "@/storage/sqlite"
import { getTrace } from "@/storage/traces"
import { readRunFlow } from "@/traces/flow/build"
import type { BuiltinAction } from "./types"

// --- trace.flow (#3138) ---
//
// One run as a flow: trigger, the prompt of call 1 by block, each model
// call with its tokens, time and cost, the tools it called, the reply,
// and the checks that the boxes add up to the run row. The same reader as
// `agentx trace flow` and the Hub's Flow tab. Reads only.

let workspaceOf: (agentId: string) => string | null | undefined = () => null

/** The daemon tells the action where each agent's workspace is. */
export function configureTraceFlow(resolve: (agentId: string) => string | null | undefined): void {
  workspaceOf = resolve
}

const traceFlowInput = z.object({ taskId: z.string().min(1).max(80) })
type TraceFlowInput = z.infer<typeof traceFlowInput>

const box = z.object({ kind: z.string(), title: z.string(), source: z.string() }).passthrough()
const traceFlowOutput = z.object({
  found: z.boolean(),
  run: z.object({ taskId: z.string(), agentId: z.string() }).passthrough().optional(),
  boxes: z.array(box).default([]),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.record(z.unknown()) })).default([]),
  gaps: z.array(z.string()).default([]),
  source: z.object({ log: z.string(), matchedBy: z.string() }).optional(),
})
type TraceFlowOutput = z.infer<typeof traceFlowOutput>

export const traceFlow: BuiltinAction<TraceFlowInput, TraceFlowOutput> = {
  name: "trace.flow",
  description: "One run as a flow: prompt blocks, each model call's tokens, time and cost, its tools, and checks that they add up to the run",
  inputSchema: traceFlowInput,
  outputSchema: traceFlowOutput,
  timeoutMs: 15_000,
  handler: async ({ taskId }) => {
    const db = openDb({ quiet: true })
    const rec = db ? getTrace(db, taskId) : null
    if (!rec) return { found: false, boxes: [], checks: [], gaps: [db ? `No run ${taskId}.` : "The run store is not open."] }
    const flow = readRunFlow(rec.task, rec.steps, workspaceOf)
    // Spread the run and each box into plain objects so they meet the passthrough schemas.
    return { found: true, ...flow, run: { ...flow.run }, boxes: flow.boxes.map((b) => ({ ...b })) }
  },
}
