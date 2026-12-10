// --- Workflow signals ---
//
// `signal.emit` nodes post, `signal.wait` pauses are resumed by the
// dispatcher when a signal matches. Two scopes:
//
//   - workflow: a signal is only delivered to waiters in the same workflow
//     definition (workflowId). Default.
//   - global: delivered to every waiter matching name + match filter,
//     regardless of workflow.
//
// There is no bus of their own (#3194): the dispatcher resumes the waiting
// runs itself and logs each signal in `event_log` as `signal.<name>`, from
// where it goes on the one event bus. Cross-node delivery (mesh) is not
// built.

export interface SignalEmission {
  name: string
  scope: "workflow" | "global"
  workflowId: string
  payload: Record<string, unknown>
  emittedAt: string
}

/** Does a signal emission match a waiter's filter?
 *  - Name must match exactly.
 *  - If waiter scope is "workflow", the emission's workflowId must match
 *    the waiter's workflowId.
 *  - The match-record is shallow equality: every key in match must equal
 *    the emission's payload at that key. Empty match accepts anything. */
export function matchesSignal(
  waiter: { name: string; scope: "workflow" | "global"; workflowId: string; match: Record<string, unknown> },
  emission: SignalEmission,
): boolean {
  if (waiter.name !== emission.name) return false
  if (waiter.scope === "workflow" && waiter.workflowId !== emission.workflowId) return false
  for (const [k, v] of Object.entries(waiter.match ?? {})) {
    if (v === undefined || v === "" || v === "*") continue
    if ((emission.payload as Record<string, unknown>)[k] !== v) return false
  }
  return true
}
