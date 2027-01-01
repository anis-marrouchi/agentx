// The orb's side model (#3942), for the desktop app.
//
//   GET  /voice/side  {mode, backend}: whether the seat is on, and who answers.
//   POST /voice/side  a look (orb-side.ts) -> {ask}: one change of the orb, or null.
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

/** An answer later than this would move the orb for a moment that has passed. */
export const SIDE_TIMEOUT_MS = 2_000
/** The default backend ("local") starts a CLI for each call, far too slow here. */
export const SIDE_BACKEND = "typesafe"

export interface SideReply {
  status: number
  body: unknown
}

const backendNow = (): string => decisionsRuntime().seats[ORB_SIDE_SEAT]?.backend ?? SIDE_BACKEND

export async function handleVoiceSide(method: string | undefined, read: () => Promise<unknown>): Promise<SideReply> {
  const mode = getSeatMode(ORB_SIDE_SEAT)
  if (method === "GET") return { status: 200, body: { mode, backend: backendNow() } }
  const look = parseLook(await read().catch(() => null))
  if (!look) return { status: 400, body: { error: "Required: area {x, y, width, height} and at {side, height}" } }
  if (mode === "off") return { status: 200, body: { ask: null } }
  const questions = sideQuestions(look)
  // Before there is an answer the rules decide alone: no call, no cost.
  const result = questions
    ? await askSeat<Questions>(ORB_SIDE_SEAT, sideState(look), questions, { timeoutMs: SIDE_TIMEOUT_MS, fallbackBackend: SIDE_BACKEND, redactState: true })
    : null
  // No answer, or a late one: the rules' place still counts.
  return { status: 200, body: { ask: mode === "active" ? toSideAsk((result?.answers as Record<string, unknown>) ?? null, look) : null } }
}
