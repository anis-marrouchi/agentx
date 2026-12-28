// --- Incident toasts (the owner 2026-12-09, voice, follow-up to the sensors) ---
//
// Every open sensor incident (disk, memory, swap, session limit, queue held)
// shows as a small toast at the bottom right of the Hub, so of the desktop
// app too. It stays until the sensor reports the problem cleared (the
// incident leaves `open`) or the person dismisses it. It says what is wrong,
// which agent has it and what the person can do (#3182). Dismissing hides that one incident here only: the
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
  /** No run on it has started yet (#3901). */
  waiting?: boolean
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
  "program.memory_high": "An AgentX program uses too much memory",
  "session.limit": "Claude session limit near",
  "queue.held": "A run is held in the queue",
  "channel.down": "A channel is down",
}

/** What the person can do while it lasts (#3182). */
const TODO: Record<string, string> = {
  "machine.disk_low": "Delete or move large files to free space.",
  "machine.memory_low": "Quit apps you are not using.",
  "machine.swap_high": "Quit apps you are not using.",
  "program.memory_high": "Its owner agent looks into it; nothing to do unless the Mac is slow.",
  "session.limit": "New runs wait for the window to reset; nothing to do unless it is urgent.",
  "queue.held": "It starts on its own when there is room; `agentx queue` shows what holds it.",
  "channel.down": "Messages on it are not sent until it is back: fix the reason above (often a login to renew).",
}

export function toastText(i: IncidentLite): ToastText {
  const title = WHAT[i.name] ?? i.name
  const who =
    i.status === "unhandled" ? `No agent has it: ${i.why}`
    : i.status === "handled" ? `${i.owner?.agentId ?? i.owners[0]} fixed it, waiting for the reading to come back`
    : i.waiting ? `Waiting for ${i.owners.join(", ")} to start`
    : `${i.owners.join(", ")} is handling it`
  const todo = TODO[i.name]
  return { id: i.id, title, body: `${i.summary}\n${who}${todo ? `\n${todo}` : ""}`, tone: i.status === "unhandled" ? "error" : "warning" }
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
