// Agent calls on the orb (#2523 item 0) as plain rules (no Electron, no
// network), so they can be tested with plain Node (test/orb-call-flow.test.mjs).
// orb-calls.ts runs them. They follow the old Swift widget
// (apps/mac-voice/Sources/AgentXVoice/CallModel.swift), so the daemon sees
// the orb exactly as it saw the widget.

/** The widget polled every two seconds; the daemon counts it alive for WIDGET_FRESH_MS (10 s). */
export const CALL_POLL_MS = 2_000
/** A system ring sound plays again this often while the call rings (Swift
 *  Ringer). The bundled phone ring loops back to back instead (ringFile). */
export const RING_EVERY_MS = 2_500

/** A voice call ringing on the daemon (GET /calls/ringing). */
export interface IncomingCall {
  id: string
  agentId: string
  reason: string
  urgency?: string
}

/** GET /calls/ringing, as the orb reads it. */
export interface RingingCalls {
  calls: IncomingCall[]
  ringSound: string
  ringSeconds: number
}

export type CallAction = { kind: "none" } | { kind: "ring"; call: IncomingCall } | { kind: "stop" }

/**
 * What to do after a poll. `ringing` is the call ringing on the orb, if any.
 * A new call rings only when the orb is free (`canRing`: no call in
 * progress, no turn, microphone closed); until then it stays on the daemon
 * and is offered again on the next poll. The call ringing here stops when
 * the daemon no longer lists it (missed, declined, answered elsewhere).
 */
export function callAction(ringing: string | null, calls: readonly IncomingCall[], canRing: boolean): CallAction {
  if (ringing) return calls.some((c) => c.id === ringing) ? { kind: "none" } : { kind: "stop" }
  const first = calls[0]
  return canRing && first ? { kind: "ring", call: first } : { kind: "none" }
}

/**
 * What each poll tells the daemon (#408): `busy` when a new call cannot ring
 * here, `showing` with the call that is ringing. The daemon keeps a call
 * waiting while the orb is busy, so its ring time runs only once it can ring.
 * `locked` when the screen is locked, as the Swift widget sent it.
 * `idle` with the seconds since the last keyboard or mouse input, so the
 * daemon knows whether the owner is at the Mac (#2854).
 * `client=orb` always: while the orb polls, the old widget gets no calls.
 */
export function pollQuery(ringing: string | null, canRing: boolean, locked = false, idleSeconds?: number | null): string {
  // The orb says who it is, so calls ring here and not on the old widget (#2854).
  const items: string[] = ["client=orb"]
  if (ringing || !canRing) items.push("busy=1")
  if (ringing) items.push(`showing=${encodeURIComponent(ringing)}`)
  // The screen is locked: with calls.phone.ring "away" the phone rings too (#2726).
  if (locked) items.push("locked=1")
  // Presence (#2854): away after calls.presence.awaySeconds without input.
  if (typeof idleSeconds === "number" && Number.isFinite(idleSeconds) && idleSeconds >= 0) items.push(`idle=${Math.floor(idleSeconds)}`)
  return `?${items.join("&")}`
}

/** The ringing reply, checked: anything else from the wire is no reply. */
export function parseRinging(d: unknown): RingingCalls | null {
  if (!d || typeof d !== "object") return null
  const r = d as Record<string, unknown>
  if (!Array.isArray(r.calls)) return null
  const calls = r.calls
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .filter((c) => typeof c.id === "string" && typeof c.agentId === "string")
    .map((c) => ({ id: c.id as string, agentId: c.agentId as string, reason: typeof c.reason === "string" ? c.reason : "", urgency: typeof c.urgency === "string" ? c.urgency : undefined }))
  const seconds = Number(r.ringSeconds)
  return { calls, ringSound: typeof r.ringSound === "string" ? r.ringSound : "", ringSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 45 }
}

/** A ring sound name as the daemon checks it: a name only, never a path from the wire. */
export function safeSoundName(name: string): string | null {
  return /^[\w -]+$/.test(name) && name.length <= 64 ? name : null
}

/** The `calls.ringSound` name of the phone ring the app ships (#2963), the default. */
export const PHONE_RING = "Phone"

/**
 * The file the Mac rings with for a `calls.ringSound` name, or null when
 * there is none (the orb page then makes its own tone). "Phone" (or no name)
 * is the bundled ring, `<resources>/ring/phone.wav`: it is a whole ring cycle
 * ending in silence, so it plays again at once (`loop`). Any other name is a
 * sound in /System/Library/Sounds, played again every RING_EVERY_MS.
 */
export function ringFile(sound: string, resources: string, exists: (path: string) => boolean): { file: string; loop: boolean } | null {
  const name = sound === "" ? PHONE_RING : safeSoundName(sound)
  if (!name) return null
  const ring = name === PHONE_RING ? { file: resources ? `${resources}/ring/phone.wav` : "", loop: true } : { file: `/System/Library/Sounds/${name}.aiff`, loop: false }
  return ring.file && exists(ring.file) ? ring : null
}

/** Said during a call to end it (Swift CallModel.isHangUp). */
export function isHangUp(text: string): boolean {
  return /^\s*(hang up|end (the )?call|good ?bye|bye( bye)?|talk (to you )?later)[\s.!]*$/i.test(text)
}

/** The pill's title while it rings. */
export function ringingTitle(name: string): string {
  return name ? `${name} is calling` : "Incoming call"
}
