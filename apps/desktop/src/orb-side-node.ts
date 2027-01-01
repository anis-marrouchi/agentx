// The side model's seat on the node (#3942): is it on, who answers, and the
// question itself. Nothing is asked while the node has the seat off, which is
// how it comes.

export interface SideSeat {
  /** Who answers: the name of the decision backend on the node. */
  backend: string
}

/** What GET /voice/side says; null: the seat is off, or the node is older. */
export function seatOf(raw: unknown): SideSeat | null {
  const o = raw && typeof raw === "object" ? (raw as { mode?: unknown; backend?: unknown }) : {}
  return (o.mode === "active" || o.mode === "shadow") && typeof o.backend === "string" ? { backend: o.backend } : null
}

const SERVICES: Record<string, string> = { typesafe: "TypeSafe", jev: "OpenRouter", local: "the AI model of your node" }

/** The menu row's note: what is read, and where it goes. */
export function sideNote(seat: SideSeat): string {
  return `During a talk it looks at where your windows and the pointer are, and moves off them. That stays on this Mac. The words of the talk go to ${SERVICES[seat.backend] ?? seat.backend}, to choose the size and whether it goes with the pointer or beside what is explained. To mark that, your Mac looks for its name in the front window; what it reads there stays on this Mac. No picture of the screen, no app names.`
}

export async function readSeat(daemon: string): Promise<SideSeat | null> {
  const r = await fetch(`${daemon}/voice/side`, { signal: AbortSignal.timeout(3_000) })
  if (r.status === 404) return null // a node from before the seat
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return seatOf(await r.json())
}

async function post(daemon: string, body: unknown): Promise<unknown> {
  const r = await fetch(`${daemon}/voice/side`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3_000),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

export const askSeat = async (daemon: string, look: unknown): Promise<unknown> => ((await post(daemon, look)) as { ask?: unknown }).ask

/** What the line names in the front window, marked there; "" takes the mark away. */
export const askThing = async (daemon: string, line: string): Promise<unknown> => ((await post(daemon, { line })) as { thing?: unknown }).thing
