// The orb's side model (#3942), for the desktop app.
//
//   GET  /voice/side  {mode, backend}: whether the seat is on, and who answers.
//   POST /voice/side  a look (orb-side.ts) -> {ask}: one change of the orb, or null.
//                     {line} -> {thing}: what the line says by name in the front
//                     window, marked there (said-thing.ts); "" takes it away.
//
// Nothing waits for this: the app goes on with its talk, and no answer means
// the rules decide alone. Only the talk goes to the model (orb-side.ts), and it
// is never written down.
//
// From another machine the post needs the mesh token (isControlPost); the read
// holds nothing private.

import { askSeat, decisionsRuntime, getSeatMode } from "@/decisions/seat"
import { ORB_SIDE_SEAT, parseLook, sideQuestions, sideState, toSideAsk } from "@/decisions/seats/orb-side"
import type { Questions } from "@/decisions/types"
import type { SaidThing } from "@/computer-use/said-thing"

/** An answer later than this would move the orb for a moment that has passed. */
export const SIDE_TIMEOUT_MS = 2_000
/** The default backend ("local") starts a CLI for each call, far too slow here. */
export const SIDE_BACKEND = "typesafe"

/** A line of the talk is never longer. */
const MAX_LINE = 400

export interface SideReply {
  status: number
  body: unknown
}

const backendNow = (): string => decisionsRuntime().seats[ORB_SIDE_SEAT]?.backend ?? SIDE_BACKEND

export async function handleVoiceSide(method: string | undefined, read: () => Promise<unknown>, said?: Pick<SaidThing, "show" | "pointedNow">): Promise<SideReply> {
  const mode = getSeatMode(ORB_SIDE_SEAT)
  if (method === "GET") return { status: 200, body: { mode, backend: backendNow() } }
  const body = await read().catch(() => null)
  const line = (body as { line?: unknown } | null)?.line
  if (typeof line === "string") return { status: 200, body: { thing: mode === "active" ? ((await said?.show(line.slice(0, MAX_LINE))) ?? null) : null } }
  const look = parseLook(body)
  if (!look) return { status: 400, body: { error: "Required: area {x, y, width, height} and at {side, height}" } }
  if (mode === "off") return { status: 200, body: { ask: null } }
  const questions = sideQuestions(look)
  // Before there is an answer the rules decide alone: no call, no cost.
  const result = questions
    ? await askSeat<Questions>(ORB_SIDE_SEAT, sideState(look), questions, { timeoutMs: SIDE_TIMEOUT_MS, fallbackBackend: SIDE_BACKEND, redactState: true })
    : null
  // No answer, or a late one: the rules' place still counts.
  const ask = toSideAsk((result?.answers as Record<string, unknown>) ?? null, look)
  // An agent points at something itself: no need to guess where the orb goes.
  const thing = look.talk.answer ? said?.pointedNow() : null
  return { status: 200, body: { ask: mode !== "active" ? null : thing ? { ...ask, where: "beside", thing } : ask } }
}
