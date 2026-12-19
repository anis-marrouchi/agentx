import { describe, it, expect } from "vitest"
import { ASSISTANT_ACTIONS, CARD_TTL_MS, ConfirmCards, actionAllowed, actionRow, type Viewer } from "../src/assistant/actions"

const OWNER: Viewer = { kind: "owner" }
const GUEST: Viewer = { kind: "guest", grantId: "g-1" }
const STOP = { node: "http://127.0.0.1:18800", task: "t-1", title: "Nightly report" }

function cards(start = 1_000) {
  let t = start
  const c = new ConfirmCards(() => t, "boot1")
  return { c, tick: (ms: number) => { t += ms } }
}

describe("assistant actions table (#2464 B1, C3)", () => {
  it("has only the reviewed rows", () => {
    expect(ASSISTANT_ACTIONS.map((r) => r.id)).toEqual(["task.stop", "task.followup"])
  })

  it("task.stop calls the Hub's own Stop route", () => {
    const row = actionRow("task.stop")!
    const p = row.parse(STOP)
    expect(p.ok).toBe(true)
    if (!p.ok) return
    const call = row.call(p.args)
    expect(call.path).toBe("/api/task/action?node=http%3A%2F%2F127.0.0.1%3A18800&task=t-1&kind=cancel")
    expect(row.card(p.args)).toBe('Stop the run "Nightly report"?')
  })

  it("task.followup card shows the full text that will be sent (C3)", () => {
    const row = actionRow("task.followup")!
    const text = "x".repeat(5000)
    const p = row.parse({ ...STOP, text })
    expect(p.ok).toBe(true)
    if (!p.ok) return
    expect(row.card(p.args)).toContain(text)
    expect(row.call(p.args).body).toEqual({ message: text })
  })

  it("refuses missing arguments", () => {
    expect(actionRow("task.stop")!.parse({ task: "t" }).ok).toBe(false)
    expect(actionRow("task.followup")!.parse(STOP).ok).toBe(false)
  })
})

describe("guest guard (C1)", () => {
  it("owner may run task rows, a guest may not", () => {
    expect(actionAllowed(OWNER, actionRow("task.stop")!).ok).toBe(true)
    expect(actionAllowed(GUEST, actionRow("task.stop")!)).toEqual({ ok: false, error: expect.stringMatching(/Not visible to you/) })
  })

  it("a guest gets no card for an owner-only run", () => {
    const { c } = cards()
    expect(c.create({ conversation: "app:a", rowId: "task.stop", args: STOP, viewer: GUEST }).ok).toBe(false)
  })

  it("a guest's card is refused even after Yes", () => {
    const { c } = cards()
    // A card made for a guest by any path other than create() (for example
    // a later row change) is still checked again on Yes.
    const made = c.create({ conversation: "app:a", rowId: "task.stop", args: STOP, viewer: OWNER })
    if (!made.ok) throw new Error(made.error)
    made.card.viewer = GUEST
    expect(c.answer(made.card.cardId, "app:a", true)).toEqual({ status: "refused", error: expect.any(String) })
  })

  it("unknown rows are refused", () => {
    const { c } = cards()
    expect(c.create({ conversation: "app:a", rowId: "shell.run", args: {}, viewer: OWNER })).toEqual({ ok: false, error: expect.stringMatching(/No such action/) })
  })
})

describe("one-time confirm cards (S6, C2)", () => {
  function make() {
    const k = cards()
    const made = k.c.create({ conversation: "app:a", rowId: "task.stop", args: STOP, viewer: OWNER })
    if (!made.ok) throw new Error(made.error)
    return { ...k, id: made.card.cardId }
  }

  it("Yes runs once; a second Yes runs nothing", () => {
    const { c, id } = make()
    expect(c.answer(id, "app:a", true).status).toBe("run")
    expect(c.answer(id, "app:a", true).status).toBe("already answered")
  })

  it("No answers declined and spends the card", () => {
    const { c, id } = make()
    expect(c.answer(id, "app:a", false).status).toBe("declined")
    expect(c.answer(id, "app:a", true).status).toBe("already answered")
  })

  it("an expired card refuses", () => {
    const { c, id, tick } = make()
    tick(CARD_TTL_MS + 1)
    expect(c.answer(id, "app:a", true).status).toBe("expired")
  })

  it("sweep hands back cards nobody answered", () => {
    const { c, id, tick } = make()
    tick(CARD_TTL_MS + 1)
    expect(c.sweep().map((x) => x.cardId)).toEqual([id])
    expect(c.answer(id, "app:a", true).status).toBe("already answered")
  })

  it("another conversation cannot answer the card", () => {
    const { c, id } = make()
    expect(c.answer(id, "app:b", true).status).toBe("unknown")
    expect(c.answer(id, "app:a", true).status).toBe("run")
  })

  it("after a restart an old card answers restarted (C2)", () => {
    const { id } = make()
    const after = new ConfirmCards(Date.now, "boot2")
    expect(after.answer(id, "app:a", true).status).toBe("restarted")
  })
})
