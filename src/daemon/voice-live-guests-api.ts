// --- Guests of the open live talk over HTTP (#3075) ---
//
//   GET    /voice/live/guests              {talks: [{agent, guests}]}
//   POST   /voice/live/guests  {agent}     the agent joins every open Claude
//                                          voice talk: it hears the owner
//                                          and answers when named, one voice
//                                          at a time (src/voice/live/guests.ts).
//   DELETE /voice/live/guests?agent=<id>   it leaves them.
//
// "Bring Maya in" during the owner's talk with Omar is one POST, from Omar's
// run or the nadia-talk skill; no script on the Mac's microphone.

import type { GuestTalk } from "./voice-live-route"
import type { VoiceGuest } from "@/voice/live/guests"

export interface GuestsReply { status: number; body: Record<string, unknown> }

export function handleGuests(
  method: string,
  agent: string,
  talks: GuestTalk[],
  guestOf: (agent: string) => VoiceGuest | { refuse: string },
  log: (line: string) => void,
): GuestsReply {
  const view = () => talks.map((t) => ({ agent: t.agentId, guests: t.guests }))
  if (method === "GET") return { status: 200, body: { talks: view() } }
  if (!agent) return { status: 400, body: { error: "Required: agent (the agent that joins or leaves)" } }
  if (method === "DELETE") {
    const left = talks.filter((t) => t.remove(agent)).length
    return left ? { status: 200, body: { left } } : { status: 404, body: { error: `${agent} is in no open talk` } }
  }
  if (method !== "POST") return { status: 405, body: { error: "GET, POST or DELETE" } }
  if (!talks.length) return { status: 409, body: { error: "No Agent voice talk is open: start the live talk first" } }
  const guest = guestOf(agent)
  if ("refuse" in guest) return { status: 422, body: { error: guest.refuse } }
  const joined = talks.filter((t) => t.agentId !== agent && t.add(guest))
  if (!joined.length) return { status: 409, body: { error: `${agent} is the agent of the open talk already` } }
  log(`[voice-live] ${agent} joined ${joined.length} talk(s) as a guest`)
  return { status: 200, body: { joined: joined.map((t) => t.agentId) } }
}
