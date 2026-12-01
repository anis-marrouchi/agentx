// --- Phone app: what a tap in the Agents tab opens (#2874) ---
//
// A pure function the Agents tab (app-agents.client.ts) gets through
// injectFns, so it is tested here and not only in a browser. No closures
// over module scope: injectFns copies the function's source.

/** What a tap on an agent row opens. A working row opens the run it is on:
 *  its conversation in Chat when the run is an App chat ("app:<id>"; the
 *  script still checks it is this phone's), else that run in the Live
 *  sheet. Every other row, and a working row with no run id, a new chat
 *  with the agent, as before. */
export function agTapOpens(r: { state: string; taskId?: string; chatId?: string }): { kind: "conversation" | "run" | "new"; id: string } {
  if (r.state !== "working" || !r.taskId) return { kind: "new", id: "" }
  const chat = String(r.chatId || "")
  if (chat.indexOf("app:") === 0 && chat.length > 4) return { kind: "conversation", id: chat.slice(4) }
  return { kind: "run", id: r.taskId }
}
