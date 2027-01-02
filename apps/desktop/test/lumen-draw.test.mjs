// A drawing on words that are being said (resources/lumen/spoken-draw.mjs).
import { test } from "node:test"
import assert from "node:assert/strict"
import { find, keep, withDrawings } from "../resources/lumen/spoken-draw.mjs"
import { plain } from "../resources/lumen/split.mjs"
import { drawing } from "../resources/lumen/drawing.mjs"

/** A spoken line as the page keeps it: word scenes, half a second a word from `at`. */
function line(text, n = 0, at = 0) {
  return plain(text).places.map((p) => ({
    n,
    set: p.set,
    lines: p.say.map((l) => l.split(" ").map((t) => ({ t, at, to: (at += 0.5) }))),
  }))
}
const steps = (...items) => ({ kind: "steps", items: items.map(([t, at]) => ({ t, at })) })
const drawnIn = (places) => places.filter((p) => p.draw)
const textOf = (places) => places.flatMap((p) => p.lines.flat().map((w) => w.t)).join(" ")

test("a cue is found by its word, a phrase, or the second time it is said", () => {
  const words = ["first", "plant", "the", "seed", "then", "the", "water"]
  assert.equal(find(words, "Seed,"), 3)
  assert.equal(find(words, "the water"), 5)
  assert.equal(find(words, "the#2"), 5)
  assert.equal(find(words, "the", 4), 5)
  assert.equal(find(words, "sun"), -1)
  assert.equal(find(words, ""), -1)
  assert.equal(find(words, undefined), -1)
})

test("each part comes with its word and no word of the answer is lost", () => {
  const text = "It is simple. You plant the seed, water it, and wait for the flower."
  const places = withDrawings(line(text), keep(steps(["Plant", "plant"], ["Water", "water"], ["Flower", "flower."])))
  const [p] = drawnIn(places)
  assert.equal(textOf(places), text)
  assert.deepEqual(p.draw.items.map((q) => q.at), [2, 3.5, 6.5])
  assert.ok(p.lines.every((r) => r.length <= 6))
  assert.equal(places[0].draw, undefined) // the sentence before it stays words
})

test("a mark of the agent comes with its own word, and one whose word is not said is not shown", () => {
  const raw = { ...steps(["Plant", "plant"], ["Water", "water"]), marks: [{ circle: "Water", at: "here" }, { point: "Plant", at: "nowhere" }] }
  const draws = keep(raw), text = "Plant it and water it well, and look just here now."
  const early = drawnIn(withDrawings(line("Plant it and water it well."), keep(raw), 1))[0].draw
  assert.deepEqual(early.marks, [], "it waits for its word")
  const d = drawnIn(withDrawings(line(text), draws, 0, true))[0].draw
  assert.deepEqual(d.marks.map((m) => [m.ids, m.at]), [[["1"], 4.5]])
  assert.deepEqual(d.items.map((q) => q.at), [0, 1.5])
})

test("the same drawing once more is all there at once, with only the marks still to come", () => {
  const raw = { ...steps(["Plant", "plant"], ["Water", "water"]), still: 1, marks: [{ circle: "Water", at: "this" }] }
  const places = withDrawings(line("Good question. You mean this one, it needs water each day.", 0, 20), keep(raw), 0, true), d = drawnIn(places)[0].draw
  assert.ok(d.items.every((q) => q.at < 15))
  assert.equal(d.marks[0].at, 22)
  const wrong = keep({ ...raw, marks: [{ circle: "Sun", at: "this" }] })
  assert.equal(drawnIn(withDrawings(line("You mean this one."), wrong, 0, true)).length, 0)
  assert.match(wrong[0].failed, /no part/)
})

test("a part whose word is not said comes with the one before it", () => {
  const places = withDrawings(line("Plant the seed and wait for the flower."), keep(steps(["Plant", "plant"], ["Soil", "earth"], ["Flower", "flower"])))
  assert.deepEqual(drawnIn(places)[0].draw.items.map((q) => q.at), [0, 0, 3.5])
})

test("a diagram changes at its spoken words, and the same one later starts as it stood (#3995)", () => {
  const raw = { kind: "diagram", type: "mind", items: [{ id: "p", t: "Plan", at: "plan" }, { id: "f", t: "Food", at: "food", closed: true }, { t: "Apples", in: "f", at: "food" }] }
  const open = { open: "Food", at: "inside" }, d = drawnIn(withDrawings(line("The plan has food and inside it there are apples."), keep({ ...raw, change: [open] }), 0, true))[0].draw
  assert.deepEqual(d.states.map((s) => [s.at, s.items.length]), [[-1e9, 2], [2.5, 3]])
  const again = keep({ ...raw, still: 1, change: [{ ...open, done: 1 }, { add: { t: "Milk", in: "f" }, at: "milk" }] })
  const e = drawnIn(withDrawings(line("And now we put milk next to them.", 0, 20), again, 0, true))[0].draw
  assert.deepEqual(e.states.map((s) => [s.at, s.items.length]), [[-1e9, 3], [22, 4]])
})

test("a part of a line still to come waits, and stays once it is shown", () => {
  const draws = keep(steps(["Plant", "plant"], ["Flower", "flower"]))
  const first = line("Plant the seed.")
  assert.ok(drawnIn(withDrawings(first, draws, 0.1))[0].draw.items[1].at > 1e6)
  const both = [...first, ...line("Then comes the flower.", 1, 2)]
  assert.equal(drawnIn(withDrawings(both, draws, 3.6))[0].draw.items[1].at, 3.5)
  // the line turns out slower: what is on the screen does not go away again
  const slower = [...first, ...line("Then comes the flower.", 1, 4)]
  assert.equal(drawnIn(withDrawings(slower, draws, 3.7))[0].draw.items[1].at, 3.5)
})

test("in the pause after a line a part still waits, and comes at its word in the next line", () => {
  const draws = keep(steps(["Plant", "plant"], ["Water", "water"]))
  const first = line("Plant the seed.")
  const pause = drawnIn(withDrawings(first, draws, 2.2, false))[0].draw.items
  assert.ok(pause[0].at <= 2.2 && pause[1].at > 1e6)
  const both = [...first, ...line("Then water it every day.", 1, 2.5)]
  assert.equal(drawnIn(withDrawings(both, draws, 2.6))[0].draw.items[1].at, 3)
})

test("a late drawing waits for the next line, and is given up only when the talk is over", () => {
  const late = () => keep(steps(["Plant", "plant"], ["Water", "water"]), 0, 0.4)
  const first = line("Plant the seed.")
  const draws = late()
  assert.equal(drawnIn(withDrawings(first, draws, 0.4)).length, 0)
  assert.equal(draws[0].failed, undefined)
  const both = [...first, ...line("Then water it every day.", 1, 2.5)]
  const [p] = drawnIn(withDrawings(both, draws, 2.51)) // the line has just begun
  assert.equal(p.draw.items[1].at, 3)
  const alone = late()
  assert.equal(drawnIn(withDrawings(first, alone, 1.6, true)).length, 0)
  assert.match(alone[0].failed, /after its words/)
})

test("at the end of the talk a waiting part is shown", () => {
  const places = withDrawings(line("Plant the seed."), keep(steps(["Plant", "plant"], ["Flower", "flower"])), 1, true)
  assert.ok(drawnIn(places)[0].draw.items[1].at <= 1.5)
})

test("a drawing that comes after its words starts with the next scene", () => {
  const text = "Plant the seed. Water it every day. Wait for the flower."
  const draws = keep(steps(["Plant", "plant"], ["Water", "water"], ["Flower", "flower"]), 0, 1)
  const places = withDrawings(line(text), draws, 1)
  const i = places.findIndex((p) => p.draw)
  assert.equal(i, 1)
  assert.ok(places[1].draw.items[0].at >= places[1].lines[0][0].at)
})

test("a drawing that comes when everything is said is dropped with a reason", () => {
  const draws = keep(steps(["Plant", "plant"], ["Water", "water"]), 0, 9)
  const places = withDrawings(line("Plant and water."), draws, 9, true)
  assert.equal(drawnIn(places).length, 0)
  assert.match(draws[0].failed, /after its words/)
})

test("a drawing that is not valid leaves the words as they were", () => {
  const before = line("Plant the seed and water it.")
  for (const raw of [{ kind: "steps" }, { kind: "nothing", items: [{ t: "a", at: "plant" }] }, { kind: "bars", items: [{ t: "a", at: "plant", v: "x" }, { t: "b", at: "seed", v: 1 }] }, null, "x"]) {
    const draws = keep(raw)
    assert.deepEqual(withDrawings(before, draws), before)
  }
})

test("two drawings each keep their own words", () => {
  const text = "Plant the seed and water it. Prices went from ten to twenty."
  const bars = { kind: "bars", example: true, items: [{ t: "Before", v: 10, at: "ten" }, { t: "Now", v: 20, at: "twenty" }] }
  const places = withDrawings(line(text), keep([steps(["Plant", "plant"], ["Water", "water"]), bars]))
  assert.deepEqual(drawnIn(places).map((p) => p.draw.kind), ["steps", "bars"])
  assert.equal(drawnIn(places)[1].draw.example, 1)
  assert.equal(textOf(places), text)
})

test("a drawing of a later line does not take the same word of an earlier one", () => {
  const both = [...line("The seed is small."), ...line("The seed needs water.", 1, 2)]
  const places = withDrawings(both, keep(steps(["Seed", "seed"], ["Water", "water"]), 1))
  assert.equal(places[0].draw, undefined)
  assert.equal(drawnIn(places)[0].draw.items[0].at, 2.5)
})

test("a drawing to play with keeps its model and its limits, and stays to the end of the answer (#3980)", () => {
  const live = { kind: "live", model: "hill", example: true, set: { height: 99 }, ask: "a".repeat(200), items: [{ part: "hill", t: "Hill", at: "hill" }, { part: "ball", t: "Ball", at: "ball" }] }
  const [d] = drawnIn(withDrawings(line("This hill has a ball on it. Then we talk about something else."), keep(live))).map((p) => p.draw)
  assert.deepEqual([d.kind, d.model, d.set.height, d.ask.length], ["live", "hill", 2.2, 60])
  const places = withDrawings(line("This hill has a ball on it. Then we talk about something else."), keep(live))
  assert.ok(places.at(-1).draw, "it does not go away while they play")
  for (const model of ["rocket", "constructor", undefined]) assert.throws(() => drawing({ ...live, model }, [{ at: 0 }], 0, 1), /no such model/)
})

test("a drawing to play with ends when the next drawing starts (#3980)", () => {
  const live = { kind: "live", model: "hill", example: true, items: [{ part: "hill", t: "Hill", at: "hill" }] }
  const next = { kind: "steps", items: [{ t: "Push", at: "push" }, { t: "Roll", at: "roll" }] }
  const places = withDrawings(line("This hill has a ball on it. We wait a while here. First you push it, then it starts to roll."), keep([live, next]))
  const kinds = places.map((p) => p.draw?.kind)
  const start = kinds.indexOf("steps")
  assert.deepEqual(drawnIn(places).map((p) => p.draw.kind), ["live", "steps"])
  assert.ok(start > 0 && !kinds.slice(start).includes("live"), kinds.join())
})
