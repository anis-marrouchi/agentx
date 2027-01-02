// The orb's side model (#3942), for the desktop app.
//
//   GET  /voice/side  {mode, backend, backends}: whether the seat is on, who is
//                     asked first, and everyone who may be asked.
//   POST /voice/side  a look (orb-side.ts) -> {ask}: one change of the orb, or null.
//                     {line} -> {thing}: what the line says by name in the front
//                     window, marked there (said-thing.ts); "" takes it away.
//
// Nothing waits for this: the app goes on with its talk, and no answer means
// the rules decide alone. Only the talk goes to the model (orb-side.ts), and it
// is never written down.
//
// No single service can hold it up: when the first one fails or is late, the
// next is asked in what is left of the same 2 seconds, and then the rules alone.
//
// From another machine the post needs the mesh token (isControlPost); the read
// holds nothing private.

import { askSeat, decisionsRuntime, getSeatMode, usableBackends, type SeatResult } from "@/decisions/seat"
import { ORB_SIDE_SEAT, parseLook, sideQuestions, sideState, toSideAsk, type SideLook } from "@/decisions/seats/orb-side"
import { seatServices } from "@/decisions/catalogue"
import type { Questions } from "@/decisions/types"
import type { SaidThing } from "@/computer-use/said-thing"

/** An answer later than this would move the orb for a moment that has passed. */
export const SIDE_TIMEOUT_MS = 2_000
/** Who is asked, in this order (Anis, 2027-01-01): Jev through OpenRouter, then
 *  direct from TypeSafe. The default backend ("local") starts a CLI for each
 *  call, far too slow here. */
export const SIDE_BACKENDS = ["jev", "typesafe"] as const

/** A line of the talk is never longer. */
const MAX_LINE = 400

export interface SideReply {
  status: number
  body: unknown
}

/**
 * Who may get the talk's words, in order: the service the settings name, then
 * its second choice. Unset, the two services stand in for each other. A
 * backend outside that pair (a local one, a server of your own) is asked
 * alone unless a second is named: whoever chose it did not choose to send the
 * words to these services. One without a key is left out.
 */
async function sideBackends(): Promise<string[]> {
  const settings = decisionsRuntime().seats[ORB_SIDE_SEAT]
  const { first, second } = seatServices(ORB_SIDE_SEAT, settings, SIDE_BACKENDS[0])
  if (!second && !(SIDE_BACKENDS as readonly string[]).includes(first)) return [first]
  return usableBackends(second ? [first, second] : [first])
}

/** The first answer, all tries together inside SIDE_TIMEOUT_MS; null: nobody
 *  answered. Each try gets an even share of the time that is left. */
async function askInTurn(look: SideLook, questions: Questions): Promise<SeatResult<Questions> | null> {
  const backends = await sideBackends()
  const end = performance.now() + SIDE_TIMEOUT_MS
  for (const [i, backend] of backends.entries()) {
    const timeoutMs = Math.max(1, Math.floor((end - performance.now()) / (backends.length - i)))
    const result = await askSeat(ORB_SIDE_SEAT, sideState(look), questions, { backend, timeoutMs, redactState: true })
    if (result) return result
  }
  return null
}

export async function handleVoiceSide(method: string | undefined, read: () => Promise<unknown>, said?: Pick<SaidThing, "show" | "pointedNow">): Promise<SideReply> {
  const mode = getSeatMode(ORB_SIDE_SEAT)
  if (method === "GET") {
    const backends = await sideBackends()
    return { status: 200, body: { mode, backend: backends[0] ?? SIDE_BACKENDS[0], backends } }
  }
  const body = await read().catch(() => null)
  const line = (body as { line?: unknown } | null)?.line
  if (typeof line === "string") return { status: 200, body: { thing: mode === "active" ? ((await said?.show(line.slice(0, MAX_LINE))) ?? null) : null } }
  const look = parseLook(body)
  if (!look) return { status: 400, body: { error: "Required: area {x, y, width, height} and at {side, height}" } }
  if (mode === "off") return { status: 200, body: { ask: null } }
  const questions = sideQuestions(look)
  // Before there is an answer the rules decide alone: no call, no cost.
  const result = questions ? await askInTurn(look, questions) : null
  // No answer, or a late one: the rules' place still counts.
  const ask = toSideAsk((result?.answers as Record<string, unknown>) ?? null, look)
  // An agent points at something itself: no need to guess where the orb goes.
  const thing = look.talk.answer ? said?.pointedNow() : null
  return { status: 200, body: { ask: mode !== "active" ? null : thing ? { ...ask, where: "beside", thing } : ask } }
}
