// --- Incident toasts (Anis 2026-12-09, voice, follow-up to the sensors) ---
//
// Every open sensor incident (disk, memory, swap, session limit, queue held)
// shows as a small toast at the bottom right of the Hub, so of the desktop
// app too. It stays until the sensor reports the problem cleared (the
// incident leaves `open`) or the person dismisses it. It says what is wrong
// and which agent has it. Dismissing hides that one incident here only: the
// incident itself stays in `agentx incidents` and the queue view.
//
// Pure: `planToasts` takes the open incidents, the toasts on screen and the
// dismissed ids, and says which toasts to show, update and remove.

export interface IncidentLite {
  id: string
  name: string
  summary: string
  status: "with-owner" | "handled" | "unhandled" | "closed"
  owners: string[]
  why: string
  owner?: { kind: "handled" | "no_fix"; agentId: string }
}

export interface ToastText {
  id: string
  title: string
  body: string
  /** Unhandled reads as an error, the rest as a warning. */
  tone: "error" | "warning"
}

const WHAT: Record<string, string> = {
  "machine.disk_low": "Disk space low",
  "machine.memory_low": "Memory low",
  "machine.swap_high": "Swap high",
  "session.limit": "Claude session limit near",
  "queue.held": "A run is held in the queue",
}

export function toastText(i: IncidentLite): ToastText {
  const title = WHAT[i.name] ?? i.name
  const who =
    i.status === "unhandled" ? `No agent has it: ${i.why}`
    : i.status === "handled" ? `${i.owner?.agentId ?? i.owners[0]} fixed it, waiting for the reading to come back`
    : `${i.owners.join(", ")} is handling it`
  return { id: i.id, title, body: `${i.summary}\n${who}`, tone: i.status === "unhandled" ? "error" : "warning" }
}

export interface ToastPlan { show: ToastText[]; remove: string[] }

/** `shown` maps a toast id to the text on screen, so an unchanged toast is left alone. */
export function planToasts(open: IncidentLite[], shown: Map<string, string>, dismissed: Set<string>): ToastPlan {
  const show: ToastText[] = []
  const live = new Set<string>()
  for (const i of open) {
    if (i.status === "closed" || dismissed.has(i.id)) continue
    live.add(i.id)
    const t = toastText(i)
    if (shown.get(i.id) !== key(t)) show.push(t)
  }
  const remove = [...shown.keys()].filter((id) => !live.has(id))
  return { show, remove }
}

export const key = (t: ToastText) => `${t.tone}|${t.title}|${t.body}`
