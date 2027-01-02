// A diagram that changes while they talk about it (#3995): its states (change.mjs) and "the same one, now changed" (sent.mjs).
import { test } from "node:test"
import assert from "node:assert/strict"
import { drawing } from "../resources/lumen/drawing.mjs"
import { partsOf } from "../resources/lumen/parts.mjs"
import { Sent } from "../resources/lumen/sent.mjs"

const words = Array.from({ length: 30 }, (_, i) => ({ at: i, to: i + 0.5 }))
const make = (d, change, done) => drawing({ ...d, items: d.items.map((q) => ({ at: 0, ...q })), change: change.map((c, i) => ({ at: 10 + i, ...(done ? { done: 1 } : {}), ...c })) }, words, 0, 29)
const MIND = { kind: "diagram", type: "mind", items: [{ id: "p", t: "Plan" }, { id: "f", t: "Food", closed: true }, { id: "w", t: "Work" }, { id: "a", t: "Apples", in: "f" }, { id: "b", t: "Bread", in: "f" }, { id: "m", t: "Mail", in: "w" }] }
const SHOP = { kind: "diagram", type: "class", items: [{ id: "o", t: "Order", has: ["total: number", "paidAt: Date"], does: ["pay()"] }, { id: "l", t: "OrderLine" }, { id: "c", t: "Customer" }], links: [{ from: "o", to: "l", how: "owns" }] }
/** What is on the screen in the last state: the names of the boxes. */
const seen = (d) => d.states.at(-1).items.map((q) => q.t + (q.more ? ` +${q.more}` : ""))
const why = (d) => (d.missed ?? []).map((m) => m.why)

test("a diagram that only stands there stays as it was", () => {
  const d = drawing({ ...SHOP, items: SHOP.items.map((q) => ({ ...q, at: 0 })) }, words, 0, 29)
  assert.equal(d.states, undefined)
})

test("branches open and close, and a closed one counts all that is inside", () => {
  assert.deepEqual(seen(make(MIND, [])), ["Plan", "Food +2", "Work", "Mail"])
  const d = make(MIND, [{ open: "Food" }, { close: "Plan" }, { open: "Plan" }])
  assert.deepEqual(d.states.map((s) => s.items.length), [4, 6, 1, 6])
  assert.deepEqual(d.states.map((s) => s.at).slice(1), [10, 11, 12])
  assert.equal(d.states[2].items[0].more, 5)
})

test("what is added gets a new number, and the others keep theirs", () => {
  const d = make(MIND, [{ add: { t: "Milk", in: "Food" } }, { remove: "Bread" }, { add: { t: "Tea", in: "Food" } }])
  assert.deepEqual(d.items.map((q) => q.t), ["Plan", "Food", "Work", "Apples", "Bread", "Mail", "Milk", "Tea"])
  assert.ok(!seen(d).includes("Bread") && seen(d).includes("Milk") && seen(d).includes("Tea"))
  assert.equal(partsOf(d).find((p) => p.name === "Bread").gone, 1)
})

test("a box goes with its links, and a removed line of a box leaves the numbers of the others", () => {
  const d = make(SHOP, [{ remove: "total: number" }, { remove: "OrderLine" }])
  assert.deepEqual(d.states[1].items[0].m, [1, 2])
  assert.deepEqual([seen(d), d.states.at(-1).links], [["Order", "Customer"], []])
  assert.equal(d.links[0].gone, 1)
})

test("a box takes a new name and new lines, and is still found by its old name", () => {
  const d = make(SHOP, [{ set: "Order", t: "Invoice", has: ["paidAt: Date", "number: string"] }, { set: "Order", key: true }])
  const box = d.states.at(-1).items[0]
  assert.deepEqual([box.t, box.has, box.does, box.key, why(d)], ["Invoice", ["paidAt: Date", "number: string"], ["pay()"], 1, []])
})

test("the view goes near a part, and back when something outside of it is spoken about", () => {
  assert.deepEqual(seen(make(SHOP, [{ zoom: "Order" }])), ["Order", "OrderLine"])
  assert.deepEqual(seen(make(SHOP, [{ zoom: "Order" }, { zoom: "all" }])).length, 3)
  assert.deepEqual(seen(make(SHOP, [{ zoom: "Order" }, { select: "Customer" }])).length, 3)
  assert.deepEqual(seen(make(MIND, [{ zoom: "Food" }])), ["Food", "Apples", "Bread"])
})

test("a part to light is opened first, and is named by its id", () => {
  const d = make(MIND, [{ select: ["Apples", "Work"] }])
  assert.deepEqual(d.picks.map((p) => p.ids), [["3", "2"]])
  assert.ok(seen(d).includes("Apples"))
})

test("a change that is not possible is left out with its reason, and the rest is made", () => {
  const d = make(MIND, [{ open: "Cinema" }, { remove: "Plan" }, { open: "Mail" }, { add: { id: "p", t: "Twice" } }, { add: { t: "Film", in: "Cinema" } }, { dance: "Plan" }, { open: "Food" }])
  assert.equal(why(d).length, 6)
  assert.deepEqual(d.missed.map((m) => m.n), [0, 1, 2, 3, 4, 5])
  assert.ok(seen(d).includes("Bread"))
  const many = make({ ...SHOP, items: Array.from({ length: 8 }, (_, i) => ({ t: `Box ${i}` })), links: [] }, [{ add: { t: "Ninth" } }])
  assert.deepEqual(why(many), ["too many boxes"])
  const deep = make({ ...MIND, items: Array.from({ length: 5 }, (_, i) => ({ t: `L${i}`, ...(i ? { in: `L${i - 1}` } : {}) })) }, [{ add: { t: "Under", in: "L4" } }])
  assert.deepEqual(why(deep), ["a branch too deep"])
})

test("changes of an answer before this one are how it stands, with no time of their own", () => {
  const d = make(MIND, [{ open: "Food" }, { select: "Bread" }], true)
  assert.equal(d.states.length, 1)
  assert.equal(d.picks, undefined)
  assert.ok(seen(d).includes("Bread"))
})

const raw = { ...MIND, items: MIND.items.map((q) => ({ ...q, at: "plan" })) }
test("the same diagram again keeps its number, what was changed before, and its new changes", () => {
  const sent = new Sent(), { no } = sent.number(raw)
  const one = sent.number({ kind: "same", change: [{ open: "Food", at: "food" }] })
  assert.deepEqual([one.no, one.still, one.change], [no, 1, [{ open: "Food", at: "food" }]])
  const two = sent.number({ kind: "same", marks: [{ point: "Bread", at: "bread" }], change: [{ add: { t: "Milk", in: "Food" }, at: "milk" }] })
  assert.deepEqual(two.change.map((c) => !!c.done), [true, false])
  assert.match(sent.words(no, [{ id: "6" }], "touched"), /Milk/)
  assert.match(sent.words(no, [{ id: "6" }], "selected"), /^You lit/)
})

test("only a diagram changes: nothing is left of a change of another drawing", () => {
  const sent = new Sent(); sent.number({ kind: "steps", items: [{ t: "A", at: "a" }, { t: "B", at: "b" }] })
  assert.equal(sent.number({ kind: "same", change: [{ open: "A", at: "a" }] }), null)
})

test("a name too long to draw in full still holds its branches and takes changes", () => {
  const long = "Everything we still have to settle with the landlord"
  const d = make({ kind: "diagram", type: "mind", items: [{ t: "Move" }, { t: long }, { t: "Keys", in: long }] }, [{ close: long }, { add: { t: "Rent", in: long } }])
  assert.deepEqual(why(d), [])
  assert.ok(d.items[1].t.length <= 34)
  assert.deepEqual([d.items[2].in, d.items[3].in], [1, 1])
})

test("more changes than are kept are left out with a reason", () => {
  const d = make(MIND, Array.from({ length: 83 }, (_, i) => ({ [i % 2 ? "open" : "close"]: "Food" })))
  assert.deepEqual(d.missed, [{ n: 80, why: "more than 80 changes" }])
})
