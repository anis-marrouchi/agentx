import { describe, expect, it } from "vitest"
import type { RawElement } from "../src/computer-use/candidates"
import type { Mark } from "../src/computer-use/annotate"
import { SaidThing, findSaid, saidAt, type SaidThingDeps } from "../src/computer-use/said-thing"

// What a talk names on the screen (#3942). A wrong mark is worse than none.

let id = 0
const el = (role: string, label: string, x = 100, y = 100, width = 80, height = 24): RawElement => ({ id: ++id, role, label, enabled: true, parent: 0, x, y, width, height })
const win = (label = "Notes") => el("AXWindow", label, 0, 25, 1440, 875)
const save = el("AXButton", "Save", 300, 200)
const box = (e: RawElement) => ({ x: e.x, y: e.y, width: e.width, height: e.height })

describe("a name in a line", () => {
  it("counts as whole words, in any case when it has more than one", () => {
    expect(saidAt("open the new folder menu", "New Folder")).toBe(9)
    expect(saidAt("open the new folders", "New Folder")).toBe(-1)
    expect(saidAt("Choose Save as… here", "Save as…")).toBe(7)
  })
  it("one word must be said as a name", () => {
    expect(saidAt("Press the save button.", "Save")).toBe(10)
    expect(saidAt("Now press Save.", "Save")).toBe(10)
    for (const line of ["You save a lot of time.", "Save a lot of time.", "It is saved."]) expect(saidAt(line, "Save"), line).toBe(-1)
  })
  it("never a very short or a very long one, nor one without letters", () => {
    for (const name of ["OK", "12", "+++", "word ".repeat(20)]) expect(saidAt(`Press the ${name} button`, name), name).toBe(-1)
  })
})

describe("the thing the line means", () => {
  it("is the one control of that name, and its text inside is the same thing", () => {
    expect(findSaid("Press the Save button.", [win(), save, el("AXStaticText", "Save", 310, 204, 40, 16)])).toEqual(box(save))
  })
  it("is the longest name that is said", () => {
    const as = el("AXMenuItem", "Save as", 300, 400)
    expect(findSaid("Now choose Save as from the list.", [win(), save, as])).toEqual(box(as))
  })
  it("is nothing when two things have the name, when it is a whole pane, or nothing is named", () => {
    expect(findSaid("Press the Save button.", [win(), save, el("AXButton", "Save", 900, 700)])).toBeNull()
    expect(findSaid("Look at the Save panel.", [win(), el("AXGroup", "Save", 0, 25, 1200, 800)])).toBeNull()
    expect(findSaid("It rains today.", [win(), save])).toBeNull()
  })
  it("is never the orb's own words", () => {
    expect(findSaid("Press the Save button.", [win("AgentX orb"), save])).toBeNull()
  })
})

function rig(over: Partial<SaidThingDeps> = {}) {
  const r = { drawn: [] as Mark[], cleared: [] as string[], logs: [] as string[], reads: 0, clock: 0 }
  const marks = { draw: async (m: Mark[]) => (r.drawn.push(...m), { ids: m.map((x) => x.id) }), clear: (id: string) => void r.cleared.push(id) }
  const said = new SaidThing({
    mayRead: async () => "Notes",
    read: async () => (r.reads++, { app: "Notes", window: "Notes", elements: [win(), save] }),
    marks: () => marks as never,
    log: (m) => r.logs.push(m),
    now: () => r.clock,
    ...over,
  })
  return Object.assign(r, { said })
}

describe("the mark", () => {
  it("is drawn with its line, moves with the next, and goes when the voice stops", async () => {
    const r = rig()
    expect(await r.said.show("Press the Save button.")).toEqual(box(save))
    expect(r.drawn).toMatchObject([{ kind: "focus", rect: box(save) }])
    expect(await r.said.show("That is all.")).toBeNull()
    expect(r.cleared).toHaveLength(1)
    await r.said.show("")
    expect(r.cleared).toHaveLength(1)
    expect(r.reads).toBe(2)
  })
  it("reads nothing in a private app, and uses nothing from an app that was not checked", async () => {
    const shut = rig({ mayRead: async () => null })
    expect(await shut.said.show("Press the Save button.")).toBeNull()
    expect(shut.reads).toBe(0)
    const other = rig({ read: async () => ({ app: "Passwords", window: "Vault", elements: [win(), save] }) })
    expect(await other.said.show("Press the Save button.")).toBeNull()
    const secret = rig({ mayRead: async () => "Safari", read: async () => ({ app: "Safari", window: "Bank — Private Browsing", elements: [win(), save] }) })
    expect(await secret.said.show("Press the Save button.")).toBeNull()
    expect([...other.drawn, ...secret.drawn]).toEqual([])
  })
  it("is not drawn for a line that has passed", async () => {
    let done: (v: string) => void = () => {}
    let first = true
    const r = rig({ mayRead: () => (first ? ((first = false), new Promise((ok) => (done = ok))) : Promise.resolve("Notes")) })
    const old = r.said.show("Press the Save button.")
    await r.said.show("")
    done("Notes")
    expect(await old).toBeNull()
    expect(r.drawn).toEqual([])
  })
  it("is left out where an agent points itself, for as long as that counts", async () => {
    const r = rig()
    const there = { x: 1, y: 2, width: 3, height: 4 }
    r.said.pointed(there)
    expect(await r.said.show("Press the Save button.")).toEqual(there)
    expect([r.drawn.length, r.reads]).toEqual([0, 0])
    r.clock = 10_000
    expect(r.said.pointedNow()).toBeNull()
    expect(await r.said.show("Press the Save button.")).toEqual(box(save))
  })
  it("a read that fails is logged without the words", async () => {
    const r = rig({ read: async () => { throw new Error("no permission") } })
    expect(await r.said.show("Press the Save button.")).toBeNull()
    expect(r.logs).toHaveLength(1)
    expect(r.logs[0]).not.toContain("Save")
  })
})
