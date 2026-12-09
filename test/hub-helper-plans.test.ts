import { describe, expect, it } from "vitest"
import { helperRows, wouldWord, type HelperPlanView } from "../src/hub/helper-plans"

const plan = (o: Partial<HelperPlanView>): HelperPlanView => ({
  at: "2026-12-09T08:00:00Z", card: "c1", title: "Post the weekly recap", raised_by: "content-agent",
  action: "decide", why: "Based on your answers on 2 Dec, 5 Dec", mode: "shadow", ...o,
})

describe("wouldWord", () => {
  it("names the answer, the choice and the other actions in plain words", () => {
    expect(wouldWord({ action: "decide", verdict: "yes", choice: "Publish" })).toBe("Would answer yes: Publish")
    expect(wouldWord({ action: "decide", verdict: "yes" })).toBe("Would answer yes")
    expect(wouldWord({ action: "decide", verdict: "no" })).toBe("Would answer no")
    expect(wouldWord({ action: "park" })).toBe("Would put off for later")
    expect(wouldWord({ action: "discard" })).toBe("Would drop")
    expect(wouldWord({ action: "leave" })).toBe("Left for you")
  })
})

describe("helperRows", () => {
  it("is empty for a reply without plans or with a bad value", () => {
    expect(helperRows(undefined)).toEqual([])
    expect(helperRows({ not: "a list" })).toEqual([])
    expect(helperRows([null, { action: "decide" }])).toEqual([])
  })

  it("shows only plans that act, keyed as the list's cards", () => {
    const rows = helperRows([
      plan({ card: "a", verdict: "yes" }),
      plan({ card: "b", action: "park", why: "A small idea with no earlier answer" }),
      plan({ card: "c", action: "discard" }),
      plan({ card: "d", action: "leave", why: "About money: never decided alone" }),
    ])
    expect(rows.map((r) => r.key).sort()).toEqual(["card:a", "card:b", "card:c"])
    expect(rows.find((r) => r.key === "card:b")).toMatchObject({ would: "Would put off for later", why: "A small idea with no earlier answer", agent: "content-agent" })
  })

  it("drops plans for items no longer on the list", () => {
    const rows = helperRows([plan({ card: "a" }), plan({ card: "gone" })], new Set(["card:a"]))
    expect(rows.map((r) => r.key)).toEqual(["card:a"])
  })

  it("puts the newest plan first", () => {
    const rows = helperRows([plan({ card: "old", at: "2026-12-09T06:00:00Z" }), plan({ card: "new", at: "2026-12-09T12:00:00Z" })])
    expect(rows.map((r) => r.key)).toEqual(["card:new", "card:old"])
  })
})
