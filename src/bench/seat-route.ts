// POST /mesh/bench/seat (#2567): a mesh peer asks this node to make one
// football bench seat call for its team. Off unless `bench.seatRoute` is
// on, behind the mesh token like every other /mesh POST. It takes only the
// seat shape, makes one call at a time, and refuses a team once its spend
// in that match reaches the budget, whatever the caller's referee thinks.

import type { SeatCall } from "./seat-call"

export interface SeatRouteSettings {
  seatRoute: boolean
  teamBudgetUsd: number
}

export interface SeatRouteResult { status: number; body: Record<string, unknown> }

const MATCH_ID = /^[A-Za-z0-9_-]{1,64}$/
const AGENT_ID = /^[A-Za-z0-9_.-]{1,64}$/
const FIELDS = new Set(["matchId", "team", "agentId", "system", "prompt"])
const MAX_SYSTEM = 4_000
const MAX_PROMPT = 8_000
/** Ledgers kept; the oldest match is dropped past this. */
const MAX_LEDGERS = 200

interface SeatBody { matchId: string; team: "A" | "B"; agentId: string; system: string; prompt: string }

export function parseSeatBody(body: unknown): SeatBody | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body must be a JSON object"
  const b = body as Record<string, unknown>
  const extra = Object.keys(b).filter((k) => !FIELDS.has(k))
  if (extra.length) return `unknown field(s): ${extra.join(", ")}`
  if (typeof b.matchId !== "string" || !MATCH_ID.test(b.matchId)) return "matchId: 1-64 of A-Z a-z 0-9 _ -"
  if (b.team !== "A" && b.team !== "B") return 'team: "A" or "B"'
  if (typeof b.agentId !== "string" || !AGENT_ID.test(b.agentId)) return "agentId: 1-64 of A-Z a-z 0-9 _ . -"
  if (typeof b.system !== "string" || !b.system || b.system.length > MAX_SYSTEM) return `system: 1-${MAX_SYSTEM} characters`
  if (typeof b.prompt !== "string" || !b.prompt || b.prompt.length > MAX_PROMPT) return `prompt: 1-${MAX_PROMPT} characters`
  return { matchId: b.matchId, team: b.team, agentId: b.agentId, system: b.system, prompt: b.prompt }
}

export function createSeatRoute(deps: { settings: () => SeatRouteSettings; call: SeatCall; log?: (line: string) => void }) {
  const spent = new Map<string, number>()
  let queue: Promise<unknown> = Promise.resolve()

  async function handle(body: unknown): Promise<SeatRouteResult> {
    const s = deps.settings()
    if (!s.seatRoute) return { status: 404, body: { error: "bench seat route is off on this node (bench.seatRoute)" } }
    const seat = parseSeatBody(body)
    if (typeof seat === "string") return { status: 400, body: { error: seat } }

    const key = `${seat.matchId}:${seat.team}`
    if ((spent.get(key) ?? 0) >= s.teamBudgetUsd) {
      return { status: 402, body: { error: `team ${seat.team} reached the $${s.teamBudgetUsd} budget for match ${seat.matchId}`, teamSpentUsd: spent.get(key) } }
    }
    // One call at a time on this node: each is a CLI process.
    const run = queue.then(async () => {
      // Re-check: calls queued behind the one that crossed the budget stop too.
      const before = spent.get(key) ?? 0
      if (before >= s.teamBudgetUsd) return { refused: true as const, before }
      return { refused: false as const, reply: await deps.call({ agentId: seat.agentId, system: seat.system, prompt: seat.prompt }) }
    })
    queue = run.catch(() => undefined)
    try {
      const r = await run
      if (r.refused) return { status: 402, body: { error: `team ${seat.team} reached the $${s.teamBudgetUsd} budget for match ${seat.matchId}`, teamSpentUsd: r.before } }
      const reply = r.reply
      if (!spent.has(key) && spent.size >= MAX_LEDGERS) spent.delete(spent.keys().next().value!)
      const total = (spent.get(key) ?? 0) + (reply.costUsd ?? 0)
      spent.set(key, total)
      deps.log?.(`[bench-seat] match=${seat.matchId} team=${seat.team} agent=${seat.agentId} billing=${reply.billing ?? "unknown"} cost=$${(reply.costUsd ?? 0).toFixed(4)} team=$${total.toFixed(4)}`)
      return {
        status: 200,
        body: {
          text: reply.text,
          node: reply.node,
          usage: { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, costUsd: reply.costUsd, billing: reply.billing, teamSpentUsd: total },
        },
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      deps.log?.(`[bench-seat] match=${seat.matchId} team=${seat.team} agent=${seat.agentId} call failed: ${msg.slice(0, 200)}`)
      return { status: 502, body: { error: msg.slice(0, 300) } }
    }
  }

  return { handle }
}
