import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { readCard, saveCard, type DecisionCard } from "../src/approvals/cards"
import { checkinTick, type CheckinSettings } from "../src/approvals/checkin"
import {
  DEFAULT_HELPER_SETTINGS, earlierMatch, helperLogPath, planFor, runHelperPass, staleCards, todaysPlans, type HelperSettings,
} from "../src/approvals/helper"
import { daemonConfigSchema } from "../src/daemon/config"
import { DESK_TRIAGE_SEAT, deskTriageQuestions, toDeskClass } from "../src/decisions/seats/desk-triage"

// The decision helper in shadow (#2499 part 4). What must hold:
//   - only cards that waited too long, or expire soon, are looked at
//   - client, money, production and public cards are never decided (C4),
//     nor popup-only ones, nor any card the seat could not class
//   - "decide" needs minMatches earlier owner answers of the same kind,
//     all the same; expiry and helper answers do not count
//   - ideas and minor items with no match are parked, or discarded when
//     the card's silence default is discard
//   - shadow: the pass writes plans to helper.jsonl and changes no card
//   - it runs as a step of the check-in pass, only when switched on

const H = 3_600_000
const NOW = Date.parse("2026-12-09T10:00:00.000Z")
const S: HelperSettings = { ...DEFAULT_HELPER_SETTINGS, enabled: true }
const SURE = { kind: "business" as const, probability: 0.95 }

let n = 0
function card(over: Partial<DecisionCard> = {}): DecisionCard {
  n++
  return {
    id: `2026-12-0${(n % 8) + 1}-card-${n}`, title: `Card ${n}`, ask: "Start the docs review this week?", recommend: "Yes",
    if_silent: "keep", expires: new Date(NOW + 72 * H).toISOString(), raised_by: "pm-agent",
    created_at: new Date(NOW - 30 * H).toISOString(), status: "pending", ...over,
  }
}
const answered = (verdict: "yes" | "no", daysAgo: number, over: Partial<DecisionCard> = {}) =>
  card({ status: "decided", verdict, decided_by: "operator", decided_at: new Date(NOW - daysAgo * 24 * H).toISOString(), ...over })

describe("staleCards", () => {
  it("takes pending cards that waited past staleHours or expire within it", () => {
    const old = card()
    const fresh = card({ created_at: new Date(NOW - 2 * H).toISOString() })
    const expiring = card({ created_at: new Date(NOW - 2 * H).toISOString(), expires: new Date(NOW + 5 * H).toISOString() })
    const done = answered("yes", 1)
    expect(staleCards([fresh, old, expiring, done], NOW, S).map((c) => c.id)).toEqual([old.id, expiring.id])
  })
})

describe("earlierMatch", () => {
  it("needs every earlier owner answer of the same kind to agree", () => {
    const c = card()
    expect(earlierMatch(c, [answered("yes", 1), answered("yes", 3)])?.cards).toHaveLength(2)
    expect(earlierMatch(c, [answered("yes", 1), answered("no", 3)])).toBeNull()
  })

  it("does not count expiry or helper answers, or another raiser", () => {
    const c = card()
    const history = [
      answered("yes", 1, { decided_by: "expiry" }),
      answered("yes", 2, { decided_by: "helper:secretary" }),
      answered("yes", 3, { raised_by: "marketing-agent" }),
    ]
    expect(earlierMatch(c, history)).toBeNull()
  })

  it("matches on the same source link across raisers", () => {
    const c = card({ source: "https://github.com/x/y/issues/1" })
    const m = earlierMatch(c, [answered("no", 1, { raised_by: "coder-agent", source: "https://github.com/x/y/issues/1" })])
    expect(m?.verdict).toBe("no")
  })

  it("drops a choice the card does not offer", () => {
    const c = card({ choices: ["Thu", "Sun"] })
    expect(earlierMatch(c, [answered("yes", 1, { choice: "Mon" }), answered("yes", 2, { choice: "Mon" })])).toBeNull()
    expect(earlierMatch(c, [answered("yes", 1, { choice: "Thu" }), answered("yes", 2, { choice: "Thu" })])?.choice).toBe("Thu")
  })
})

describe("planFor", () => {
  const two = [answered("yes", 1), answered("yes", 4)]

  it("would decide with two matching answers, held 4 h, naming the dates", () => {
    const p = planFor(card(), SURE, two, S, NOW)
    expect(p).toMatchObject({ action: "decide", verdict: "yes", mode: "shadow", hold_until: new Date(NOW + 4 * H).toISOString() })
    expect(p.why).toBe("Based on your answers on 2026-12-08, 2026-12-05.")
    expect(p.based_on).toHaveLength(2)
  })

  it.each(["client", "money", "production", "public"] as const)("never decides a %s card (C4)", (kind) => {
    expect(planFor(card(), { kind, probability: 0.99 }, two, S, NOW).action).toBe("leave")
  })

  it("leaves popup-only cards, unclassed cards and unsure classes", () => {
    expect(planFor(card({ popup_only: true }), SURE, two, S, NOW).action).toBe("leave")
    expect(planFor(card(), null, two, S, NOW).why).toMatch(/Not classed/)
    expect(planFor(card(), { kind: "business", probability: 0.6 }, two, S, NOW).why).toMatch(/Not sure/)
  })

  it("leaves a card with only one earlier answer", () => {
    expect(planFor(card(), SURE, [answered("yes", 1)], S, NOW)).toMatchObject({ action: "leave", why: "Only 1 earlier answer of this kind." })
  })

  it("parks an idea with no match, discards one that would be discarded on expiry", () => {
    const idea = { kind: "idea" as const, probability: 0.95 }
    expect(planFor(card(), idea, [], S, NOW).action).toBe("park")
    expect(planFor(card({ if_silent: "discard" }), idea, [], S, NOW).action).toBe("discard")
    expect(planFor(card(), SURE, [], S, NOW).action).toBe("leave")
  })
})

describe("runHelperPass (shadow)", () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "agentx-helper-")) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it("writes plans to helper.jsonl and changes no card", async () => {
    const waiting = card()
    for (const c of [waiting, answered("yes", 1), answered("yes", 2)]) saveCard(root, c)
    const before = readFileSync(join(root, ".agentx", "approvals", `${waiting.id}.json`), "utf8")
    const plans = await runHelperPass({ root, settings: S, classify: async () => SURE, log: () => {}, now: NOW })
    expect(plans.map((p) => p.action)).toEqual(["decide"])
    expect(readFileSync(join(root, ".agentx", "approvals", `${waiting.id}.json`), "utf8")).toBe(before)
    expect(readCard(root, waiting.id)?.status).toBe("pending")
    expect(readFileSync(helperLogPath(root), "utf8").trim().split("\n")).toHaveLength(1)
    expect(todaysPlans(root, NOW).map((p) => p.card)).toEqual([waiting.id])
  })

  it("a classifier that throws leaves the card for the owner", async () => {
    saveCard(root, card())
    const plans = await runHelperPass({ root, settings: S, classify: async () => { throw new Error("down") }, log: () => {}, now: NOW })
    expect(plans[0]).toMatchObject({ action: "leave" })
  })

  it("runs as a step of the check-in pass only when switched on", async () => {
    saveCard(root, card())
    const settings: CheckinSettings = {
      enabled: true, times: [], dailyAt: "09:00", timezone: "UTC", lists: [], dueWithinHours: 24, maxAsksPerPass: 5, composeTimeoutSeconds: 60,
    }
    const base = { root, source: { listOpen: async () => [], complete: async () => {} }, hasAgent: () => true, ask: async () => "", log: () => {}, now: NOW, classify: async () => SURE }
    await checkinTick({ ...base, settings }, "daily")
    expect(todaysPlans(root, NOW)).toHaveLength(0)
    await checkinTick({ ...base, settings: { ...settings, helper: S } }, "daily")
    expect(todaysPlans(root, NOW)).toHaveLength(1)
  })
})

describe("config and seat", () => {
  it("is off by default, with the design's numbers", () => {
    const h = daemonConfigSchema.parse({ node: { id: "n", name: "n" } }).approvals.checkin.helper
    expect(h).toEqual({ enabled: false, staleHours: 24, minMatches: 2, minConfidence: 0.9, maxPerPass: 20 })
  })

  it("the seat names its classes and reads its answer", () => {
    expect(DESK_TRIAGE_SEAT).toBe("desk-triage")
    expect(Object.keys(deskTriageQuestions.kind.criteria)).toContain("public")
    expect(toDeskClass(null)).toBeNull()
  })
})
