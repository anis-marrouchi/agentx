// Agent seats for the football bench (#2567).
//
// One seat = one player = one decision call per turn, made in the agent's
// name with its role, view and inbox. It is not a full agent session: the
// call is a bare `claude -p` on Haiku (no tools, no MCP, no hooks, no
// session file), made on this node or, for a peer's team, by the peer's
// daemon on its own machine (POST /mesh/bench/seat). The answer is parsed
// into one move or one message; an answer that cannot be used becomes
// "stay" and is marked as a fallback in the record. No scripted move is
// ever substituted for the agent's.

import { cliSeatCall, SEAT_MODEL, SEAT_TIMEOUT_MS, type SeatCall, type SeatReply, type SeatRequest } from "../../src/bench/seat-call"
import { goalCell, type Action, type TeamId } from "./engine"
import { roleOf } from "./format"
import type { Decision, Message, PlayerView, SeatMeta, TeamPolicy } from "./referee"

export { cliSeatCall, SEAT_MODEL, SEAT_TIMEOUT_MS, type SeatCall, type SeatReply, type SeatRequest }

export type TalkMode = "free-talk" | "cue"

/** Seat calls made by a mesh peer's daemon (POST /mesh/bench/seat). The
 *  peer enforces its own team budget too and answers 402 past it. */
export function meshSeatCall(opts: {
  url: string
  token?: string
  peer: string
  matchId: string
  team: TeamId
  timeoutMs?: number
  fetch?: typeof fetch
}): SeatCall {
  const f = opts.fetch ?? fetch
  return async (req) => {
    const r = await f(opts.url.replace(/\/+$/, "") + "/mesh/bench/seat", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
      body: JSON.stringify({ matchId: opts.matchId, team: opts.team, ...req }),
      // The peer queues calls one at a time: allow for the queue.
      signal: AbortSignal.timeout(opts.timeoutMs ?? SEAT_TIMEOUT_MS * 4),
    })
    const body = await r.json().catch(() => ({})) as { error?: string; text?: string; usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number; billing?: "subscription" | "key" } }
    if (!r.ok) throw new Error(`${opts.peer} /mesh/bench/seat ${r.status}: ${String(body.error ?? "").slice(0, 200)}`)
    return {
      text: body.text ?? "",
      inputTokens: body.usage?.inputTokens,
      outputTokens: body.usage?.outputTokens,
      costUsd: body.usage?.costUsd,
      billing: body.usage?.billing,
      node: opts.peer,
    }
  }
}

const DIRS: Record<string, [number, number]> = {
  N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0], NE: [1, -1], NW: [-1, -1], SE: [1, 1], SW: [-1, 1],
}
export const CUE_KINDS = ["mine", "open", "lost", "back", "shooting"] as const

export function seatSystem(mode: TalkMode): string {
  const talk = mode === "cue"
    ? `To talk, announce a cue, never ask: {"cue":"mine"} (I take the ball), {"cue":"open"} (I am free for a pass), {"cue":"lost"} (we lost the ball), {"cue":"back"} (I drop back), {"cue":"shooting"}. No questions.`
    : `To talk, send free text to your teammates: {"say":"..."} (max 80 characters).`
  return [
    "You play one position in a turn-based football game on a grid. Each turn you do exactly ONE thing: move one cell, pass, shoot, stay, or send one message.",
    "x grows to the east, y grows to the south. Only the player with the ball may pass or shoot. Teammates hear your message next turn; opponents never do.",
    talk,
    `Answer with ONE JSON object and nothing else: {"move":"N|S|E|W|NE|NW|SE|SW"} or {"pass":"<teammate id>"} or {"shoot":true} or {"stay":true} or a message as above.`,
  ].join("\n")
}

export function seatPrompt(v: PlayerView, agentId: string): string {
  const me = v.self
  const goal = goalCell(me.team, v.cfg)
  const own = goalCell(me.team === "A" ? "B" : "A", v.cfg)
  const line = (p: { id: string; x: number; y: number }) => `${p.id}(${p.x},${p.y})`
  const mates = v.state.players.filter((p) => p.team === me.team && p.id !== me.id).map(line).join(" ")
  const opps = v.state.players.filter((p) => p.team !== me.team).map(line).join(" ")
  const ball = v.state.ball.owner ? `held by ${v.state.ball.owner} at (${v.state.ball.x},${v.state.ball.y})` : `loose at (${v.state.ball.x},${v.state.ball.y})`
  const heard = v.inbox.length ? v.inbox.map(fmtMessage).join("\n") : "(nothing)"
  return [
    `You are ${agentId}, player ${me.id}, the ${roleOf(me.id, v.cfg.playersPerTeam)} of team ${me.team}.`,
    `Pitch ${v.cfg.width}x${v.cfg.height}. You attack the goal at (${goal.x},${goal.y}) and defend (${own.x},${own.y}).`,
    `Turn ${v.state.tick}. Score: you ${v.state.score[me.team]}, them ${v.state.score[me.team === "A" ? "B" : "A"]}.`,
    `You are at (${me.x},${me.y}). Ball: ${ball}.`,
    `Teammates: ${mates}`,
    `Opponents: ${opps}`,
    `Heard last turn:\n${heard}`,
    "Your one action this turn:",
  ].join("\n")
}

function fmtMessage(m: Message): string {
  if (m.cue) {
    const { kind, ...rest } = m.cue
    const extra = Object.entries(rest).map(([k, val]) => `${k}=${val}`).join(" ")
    return `${m.from}: [${kind}]${extra ? ` ${extra}` : ""}`
  }
  return `${m.from}: ${m.text ?? ""}`
}

/** Read the model's answer as one move or one message. Null when it is none of them. */
export function parseSeatAnswer(raw: string, mode: TalkMode): Omit<Decision, "meta"> | null {
  // The model may think aloud first; its answer is the last JSON object it wrote.
  let o: Record<string, unknown> | null = null
  for (const m of [...raw.matchAll(/\{[^{}]*\}/g)].reverse()) {
    try { o = JSON.parse(m[0]); break } catch { /* not JSON: try the one before */ }
  }
  if (!o) return null
  const stay: Action = { type: "stay" }
  if (typeof o.move === "string" && DIRS[o.move.toUpperCase()]) {
    const [dx, dy] = DIRS[o.move.toUpperCase()]
    return { action: { type: "move", dx, dy } }
  }
  if (typeof o.pass === "string" && o.pass) return { action: { type: "pass", to: o.pass } }
  if (o.shoot === true) return { action: { type: "shoot" } }
  if (o.stay === true) return { action: stay }
  if (mode === "cue" && typeof o.cue === "string" && (CUE_KINDS as readonly string[]).includes(o.cue)) return { action: stay, say: [{ cue: { kind: o.cue } }] }
  if (mode === "free-talk" && typeof o.say === "string" && o.say.trim()) return { action: stay, say: [{ text: o.say.trim().slice(0, 80) }] }
  return null
}

/** A team whose every seat is an agent. `agentFor` names the agent holding a seat. */
export function agentTeam(opts: { name: string; mode: TalkMode; call: SeatCall; agentFor: (playerId: string) => string }): TeamPolicy {
  const system = seatSystem(opts.mode)
  return {
    name: opts.name,
    seat: (playerId) => async (view): Promise<Decision> => {
      const agentId = opts.agentFor(playerId)
      const t0 = Date.now()
      const meta: SeatMeta = {}
      try {
        const r = await opts.call({ agentId, system, prompt: seatPrompt(view, agentId) })
        Object.assign(meta, { raw: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, node: r.node, billing: r.billing })
        const d = parseSeatAnswer(r.text, opts.mode)
        meta.ms = Date.now() - t0
        if (d) return { ...d, meta }
        meta.fallback = true
        meta.error = "unreadable answer"
      } catch (e) {
        meta.ms = Date.now() - t0
        meta.fallback = true
        meta.error = e instanceof Error ? e.message.slice(0, 300) : String(e)
      }
      return { action: { type: "stay" }, meta }
    },
  }
}
