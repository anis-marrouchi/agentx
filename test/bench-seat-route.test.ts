import { describe, expect, it } from "vitest"
import { createSeatRoute, parseSeatBody } from "../src/bench/seat-route"
import type { SeatCall } from "../src/bench/seat-call"
import { playMatch, MAX_FALLBACK_SHARE, type TeamPolicy } from "../bench/football/referee"
import { agentTeam, meshSeatCall } from "../bench/football/seats"

const seat = { matchId: "m1", team: "B", agentId: "atlas", system: "sys", prompt: "turn 0" }
const on = () => ({ seatRoute: true, teamBudgetUsd: 10 })

function stubCall(costUsd: number, calls: { n: number; inFlight: number; maxInFlight: number }): SeatCall {
  return async () => {
    calls.n++
    calls.inFlight++
    calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight)
    await new Promise((r) => setTimeout(r, 5))
    calls.inFlight--
    return { text: '{"stay":true}', inputTokens: 10, outputTokens: 2, costUsd, node: "clawd", billing: "subscription" }
  }
}

const counter = () => ({ n: 0, inFlight: 0, maxInFlight: 0 })

describe("POST /mesh/bench/seat", () => {
  it("is off unless bench.seatRoute is on, and makes no call", async () => {
    const calls = counter()
    const route = createSeatRoute({ settings: () => ({ seatRoute: false, teamBudgetUsd: 10 }), call: stubCall(0.01, calls) })
    const r = await route.handle(seat)
    expect(r.status).toBe(404)
    expect(calls.n).toBe(0)
  })

  it("takes only the seat shape", () => {
    expect(parseSeatBody({ ...seat, tools: ["Bash"] })).toMatch(/unknown field/)
    expect(parseSeatBody({ ...seat, team: "C" })).toMatch(/team/)
    expect(parseSeatBody({ ...seat, matchId: "../x" })).toMatch(/matchId/)
    expect(parseSeatBody({ ...seat, prompt: "x".repeat(8_001) })).toMatch(/prompt/)
    expect(parseSeatBody(seat)).toEqual(seat)
  })

  it("answers with the text, usage and billing mode", async () => {
    const route = createSeatRoute({ settings: on, call: stubCall(0.002, counter()) })
    const r = await route.handle(seat)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ text: '{"stay":true}', node: "clawd", usage: { costUsd: 0.002, billing: "subscription", teamSpentUsd: 0.002 } })
  })

  it("refuses a team once its spend in the match reaches the budget, and keeps the other team and match open", async () => {
    const calls = counter()
    const route = createSeatRoute({ settings: () => ({ seatRoute: true, teamBudgetUsd: 1 }), call: stubCall(0.6, calls) })
    expect((await route.handle(seat)).status).toBe(200)
    expect((await route.handle(seat)).status).toBe(200) // 1.2 spent: over from here
    const refused = await route.handle(seat)
    expect(refused.status).toBe(402)
    expect(String(refused.body.error)).toMatch(/budget/)
    expect(calls.n).toBe(2)
    expect((await route.handle({ ...seat, team: "A" })).status).toBe(200)
    expect((await route.handle({ ...seat, matchId: "m2" })).status).toBe(200)
  })

  it("refuses calls that were queued behind the one that crossed the budget", async () => {
    const calls = counter()
    const route = createSeatRoute({ settings: () => ({ seatRoute: true, teamBudgetUsd: 1 }), call: stubCall(1, calls) })
    const rs = await Promise.all([route.handle(seat), route.handle(seat), route.handle(seat)])
    expect(rs.map((r) => r.status)).toEqual([200, 402, 402])
    expect(calls.n).toBe(1)
  })

  it("makes one call at a time", async () => {
    const calls = counter()
    const route = createSeatRoute({ settings: on, call: stubCall(0.001, calls) })
    await Promise.all(Array.from({ length: 5 }, () => route.handle(seat)))
    expect(calls.n).toBe(5)
    expect(calls.maxInFlight).toBe(1)
  })

  it("answers 502 when the call fails, and the next call still runs", async () => {
    let first = true
    const route = createSeatRoute({
      settings: on,
      call: async () => {
        if (first) { first = false; throw new Error("claude -p failed: boom") }
        return { text: "{}", node: "clawd" }
      },
    })
    expect((await route.handle(seat)).status).toBe(502)
    expect((await route.handle(seat)).status).toBe(200)
  })
})

describe("mesh seat call", () => {
  it("sends the seat shape with the mesh token and reads usage back", async () => {
    let sent: { url: string; init: RequestInit } | null = null
    const call = meshSeatCall({
      url: "http://peer:4200/", token: "t0k", peer: "clawd", matchId: "m1", team: "B",
      fetch: (async (url: string, init: RequestInit) => {
        sent = { url, init }
        return new Response(JSON.stringify({ text: '{"shoot":true}', usage: { costUsd: 0.003, billing: "subscription" } }), { status: 200 })
      }) as unknown as typeof fetch,
    })
    const r = await call({ agentId: "atlas", system: "s", prompt: "p" })
    expect(sent!.url).toBe("http://peer:4200/mesh/bench/seat")
    expect((sent!.init.headers as Record<string, string>).Authorization).toBe("Bearer t0k")
    expect(JSON.parse(String(sent!.init.body))).toEqual({ matchId: "m1", team: "B", agentId: "atlas", system: "s", prompt: "p" })
    expect(r).toMatchObject({ text: '{"shoot":true}', costUsd: 0.003, billing: "subscription", node: "clawd" })
  })

  it("turns the peer's budget refusal into a fallback stay", async () => {
    const call = meshSeatCall({
      url: "http://peer:4200", peer: "clawd", matchId: "m1", team: "B",
      fetch: (async () => new Response(JSON.stringify({ error: "team B reached the $10 budget" }), { status: 402 })) as unknown as typeof fetch,
    })
    const team = agentTeam({ name: "clawd", mode: "cue", call, agentFor: () => "atlas" })
    const still: TeamPolicy = { name: "still", seat: () => () => ({ action: { type: "stay" } }) }
    const log = await playMatch(still, team, { seed: 1, ticks: 2, messageBudget: 1 })
    const metas = Object.values(log.ticks[0].seats ?? {})
    expect(metas.every((m) => m.fallback && /402/.test(m.error ?? ""))).toBe(true)
  })
})

describe("fallback count", () => {
  const still: TeamPolicy = { name: "still", seat: () => () => ({ action: { type: "stay" } }) }

  it("counts seat turns and fallbacks per team and marks the match invalid over the share", async () => {
    let n = 0
    // Every 5th call fails: 20% > 10%.
    const flaky: SeatCall = async () => { if (++n % 5 === 0) throw new Error("timeout"); return { text: '{"stay":true}', node: "local" } }
    const log = await playMatch(still, agentTeam({ name: "flaky", mode: "cue", call: flaky, agentFor: () => "a" }), { seed: 1, ticks: 5, messageBudget: 1 })
    expect(log.fallbacks!.B.turns).toBe(log.ticks.length * 4)
    expect(log.fallbacks!.B.fallbacks / log.fallbacks!.B.turns).toBeGreaterThan(MAX_FALLBACK_SHARE)
    expect(log.fallbacks!.A).toEqual({ turns: 0, fallbacks: 0 })
    expect(log.invalid).toEqual({ reason: "fallbacks", teams: ["B"] })
  })

  it("leaves a clean agent match valid, and a scripted match without the count", async () => {
    const ok: SeatCall = async () => ({ text: '{"stay":true}', node: "local" })
    const log = await playMatch(still, agentTeam({ name: "ok", mode: "cue", call: ok, agentFor: () => "a" }), { seed: 1, ticks: 3, messageBudget: 1 })
    expect(log.invalid).toBeUndefined()
    expect(log.fallbacks!.B.fallbacks).toBe(0)
    expect((await playMatch(still, still, { seed: 1, ticks: 3, messageBudget: 1 })).fallbacks).toBeUndefined()
  })
})
