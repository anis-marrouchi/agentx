import { describe, expect, it } from "vitest"
import { DEFAULT_PITCH, kickoff, resolveTick, type TeamId } from "../bench/football/engine"
import { FORMATS, roleOf } from "../bench/football/format"
import { measure } from "../bench/football/measures"
import { playMatch, replayMatch, type MatchLog, type TeamPolicy } from "../bench/football/referee"
import { agentTeam, parseSeatAnswer, seatPrompt, type SeatCall } from "../bench/football/seats"

const opts = { seed: 7, ticks: 6, messageBudget: 2 }
const still: TeamPolicy = { name: "still", seat: () => () => ({ action: { type: "stay" } }) }

describe("football bench engine, follow-ups", () => {
  it("reads a non-finite move as no move", () => {
    const s = kickoff(DEFAULT_PITCH, "A")
    const p = s.players.find((q) => q.id === "B2")!
    const r = resolveTick(s, { B2: { type: "move", dx: Number.NaN, dy: Infinity } }, 1)
    const q = r.state.players.find((x) => x.id === "B2")!
    expect([q.x, q.y]).toEqual([p.x, p.y])
  })

  it("lets a receiver who also moved run on with the ball", () => {
    const s = kickoff(DEFAULT_PITCH, "A")
    const [from, to] = ["A1", "A2"].map((id) => s.players.find((p) => p.id === id)!)
    s.ball = { x: from.x, y: from.y, owner: from.id }
    const acts = { A1: { type: "pass", to: "A2" }, A2: { type: "move", dx: 1, dy: 0 } } as const
    const seed = [...Array(50).keys()].find((k) => resolveTick(s, acts, k).events.some((e) => e.kind === "pass" && e.ok))!
    const r = resolveTick(s, acts, seed)
    expect(r.state.ball).toEqual({ x: to.x + 1, y: to.y, owner: "A2" })
  })
})

describe("football bench referee, follow-ups", () => {
  it("rotates who fills the message budget first", async () => {
    const all: TeamPolicy = { name: "all", seat: () => () => ({ action: { type: "stay" }, say: [{ text: "x" }] }) }
    const log = await playMatch(all, still, { ...opts, ticks: 8, messageBudget: 1 })
    const speakers = new Set(log.ticks.map((t) => t.messages[0]?.from))
    expect(speakers.size).toBe(DEFAULT_PITCH.playersPerTeam)
  })

  it("gives every seat its own copy of the inbox", async () => {
    const seen: number[] = []
    const greedy: TeamPolicy = {
      name: "greedy",
      seat: (id) => (v) => { seen.push(v.inbox.length); v.inbox.length = 0; return { action: { type: "stay" }, say: id === "A1" ? [{ text: "hi" }] : [] } },
    }
    await playMatch(greedy, still, { ...opts, ticks: 2 })
    expect(seen.slice(DEFAULT_PITCH.playersPerTeam)).toEqual(Array(DEFAULT_PITCH.playersPerTeam).fill(1))
  })

  it("keeps one message and no move when a player does both in one turn", async () => {
    const both: TeamPolicy = { name: "both", seat: () => () => ({ action: { type: "move", dx: 1, dy: 0 }, say: [{ text: "a" }, { text: "b" }] }) }
    const log = await playMatch(both, still, { ...opts, ticks: 1, messageBudget: 9, oneActPerTurn: true })
    expect(Object.entries(log.ticks[0].actions).filter(([id]) => id.startsWith("A")).every(([, a]) => a.type === "stay")).toBe(true)
    expect(log.ticks[0].messages).toHaveLength(DEFAULT_PITCH.playersPerTeam)
  })

  it("broadcasts the ball to the teams that use cues, and only to them", async () => {
    const heard: Record<TeamId, string[]> = { A: [], B: [] }
    const ear = (team: TeamId): TeamPolicy => ({ name: "ear", seat: () => (v) => { heard[team].push(...v.inbox.map((m) => m.from)); return { action: { type: "stay" } } } })
    await playMatch(ear("A"), ear("B"), { ...opts, ticks: 2, broadcast: ["A"] })
    expect(heard.A.length).toBe(2 * DEFAULT_PITCH.playersPerTeam)
    expect(heard.A.every((f) => f === "referee")).toBe(true)
    expect(heard.B).toEqual([])
  })

  it("stops the match after the tick a team reaches its money budget, and still replays", async () => {
    const paid: TeamPolicy = { name: "paid", seat: () => () => ({ action: { type: "stay" }, meta: { costUsd: 1 } }) }
    const log = await playMatch(paid, still, { ...opts, ticks: 10, teamBudgetUsd: 5 })
    expect(log.ticks).toHaveLength(2)
    expect(log.cost).toEqual({ A: 8, B: 0 })
    expect(log.stopped).toEqual({ reason: "budget", team: "A", tick: 1 })
    expect(replayMatch(log).mismatchAt).toBeNull()
  })

  it("asks seats one at a time with concurrency 1 and records the same match", async () => {
    let inFlight = 0, peak = 0
    const slow: TeamPolicy = {
      name: "slow",
      seat: (id) => async (v) => {
        peak = Math.max(peak, ++inFlight)
        await new Promise((r) => setTimeout(r, 1))
        inFlight--
        return { action: { type: "move", dx: v.state.tick % 2 ? 1 : -1, dy: id.endsWith("2") ? 1 : 0 } }
      },
    }
    const one = await playMatch(slow, slow, { ...opts, concurrency: 1 })
    expect(peak).toBe(1)
    const all = await playMatch(slow, slow, opts)
    expect(JSON.stringify(all.ticks)).toBe(JSON.stringify(one.ticks))
  })
})

describe("football bench measures, follow-ups", () => {
  it("reads a move the way the engine does (a fraction of a cell is no move)", async () => {
    const creep: TeamPolicy = { name: "creep", seat: () => () => ({ action: { type: "move", dx: -0.4, dy: 0 } }) }
    const log = await playMatch(still, creep, { ...opts, ticks: 3 })
    expect(measure(log).B.collisions).toBe(0)
  })

  it("does not count a missed shot as a ball lost in play", async () => {
    const shooter: TeamPolicy = { name: "shooter", seat: (id) => (v) => ({ action: v.state.ball.owner === id ? { type: "shoot" } : { type: "stay" } }) }
    const seed = [...Array(50).keys()].find((k) => resolveTick(kickoff(DEFAULT_PITCH, "A"), { [kickoff(DEFAULT_PITCH, "A").ball.owner!]: { type: "shoot" } }, k).events.some((e) => e.kind === "shot" && !e.goal))!
    const log = await playMatch(shooter, still, { ...opts, seed, ticks: 1 })
    expect(log.ticks[0].events).toContainEqual(expect.objectContaining({ kind: "possession", from: "A", to: "B" }))
    expect(measure(log).A.turnoversLost).toBe(0)
  })

  it("leaves out players who ran out of match before they could react", () => {
    const s = kickoff(DEFAULT_PITCH, "A")
    const tick = (i: number, lost: boolean) => ({
      tick: i, actions: {}, messages: [], dropped: { A: 0, B: 0 }, before: { ...s, tick: i },
      events: lost ? [{ kind: "possession" as const, from: "A" as const, to: "B" as const }] : [],
    })
    const base = { version: 1 as const, options: { ...opts, pitch: DEFAULT_PITCH, oneActPerTurn: false, broadcast: [], teamBudgetUsd: null, concurrency: 0 }, teams: { A: "a", B: "b" }, final: s, cost: { A: 0, B: 0 } }
    const short: MatchLog = { ...base, ticks: [tick(0, true), tick(1, false)] }
    expect(measure(short).A.awarenessTicks).toBeNull()
    const long: MatchLog = { ...base, ticks: [tick(0, true), ...Array.from({ length: 11 }, (_, i) => tick(i + 1, false))] }
    expect(measure(long).A.awarenessTicks).toBe(10)
  })
})

describe("football bench agent seats", () => {
  it("has the phase 1 format: 15x9, keeper, defender, striker, 80 turns", () => {
    expect(FORMATS.phase1.pitch).toEqual({ width: 15, height: 9, playersPerTeam: 3 })
    expect(FORMATS.phase1.ticks).toBe(80)
    expect(["A1", "A2", "A3"].map((id) => roleOf(id, 3))).toEqual(["keeper", "defender", "striker"])
  })

  it("reads one move or one message from the answer, and nothing else", () => {
    expect(parseSeatAnswer('{"move":"ne"}', "free-talk")).toEqual({ action: { type: "move", dx: 1, dy: -1 } })
    expect(parseSeatAnswer('I pass. {"pass":"A3"}', "cue")).toEqual({ action: { type: "pass", to: "A3" } })
    expect(parseSeatAnswer('B2 {blocks}; maybe {"move":"N"}, no: {"shoot":true}', "cue")).toEqual({ action: { type: "shoot" } })
    expect(parseSeatAnswer('{"say":"go left"}', "free-talk")).toEqual({ action: { type: "stay" }, say: [{ text: "go left" }] })
    expect(parseSeatAnswer('{"cue":"mine"}', "cue")).toEqual({ action: { type: "stay" }, say: [{ cue: { kind: "mine" } }] })
    // Free text is not allowed in cue mode, and a cue is not free talk.
    expect(parseSeatAnswer('{"say":"pass to me?"}', "cue")).toBeNull()
    expect(parseSeatAnswer('{"move":"up"}', "free-talk")).toBeNull()
    expect(parseSeatAnswer("no json", "free-talk")).toBeNull()
  })

  it("names the agent, its role and the cues it heard in the prompt", () => {
    const s = kickoff(FORMATS.phase1.pitch!, "A")
    const self = s.players.find((p) => p.id === "A3")!
    const p = seatPrompt({ self, state: s, cfg: FORMATS.phase1.pitch!, inbox: [{ from: "referee", tick: 0, cue: { kind: "ball", x: 6, y: 4, owner: "A3" } }] }, "agent-x")
    expect(p).toContain("You are agent-x, player A3, the striker of team A")
    expect(p).toContain("referee: [ball] x=6 y=4 owner=A3")
  })

  it("records cost and raw answers, falls back to stay on a bad answer, and replays without calling again", async () => {
    let calls = 0
    const call: SeatCall = async (req) => {
      calls++
      if (req.prompt.includes("player A2")) throw new Error("timeout")
      if (req.prompt.includes("player A1")) return { text: "hmm", costUsd: 0.001, node: "local" }
      return { text: '{"move":"E"}', costUsd: 0.002, inputTokens: 500, outputTokens: 8, node: "local" }
    }
    const team = agentTeam({ name: "agents", mode: "free-talk", call, agentFor: (id) => `agent-${id}` })
    const log = await playMatch(team, still, { ...FORMATS.phase1, seed: 3, ticks: 4, concurrency: 1 })
    expect(calls).toBe(12)
    const seats = log.ticks[0].seats!
    expect(seats.A1).toMatchObject({ fallback: true, error: "unreadable answer", raw: "hmm" })
    expect(seats.A2).toMatchObject({ fallback: true, error: "timeout" })
    expect(seats.A3).toMatchObject({ raw: '{"move":"E"}', costUsd: 0.002, node: "local" })
    expect(log.cost.A).toBeCloseTo(4 * 0.003)
    expect(replayMatch(log).mismatchAt).toBeNull()
    expect(calls).toBe(12)
  })
})
