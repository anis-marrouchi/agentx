// Plane geometry (#3988): every point and value is worked out from what was given, what does not fit together is refused, and the names stay readable.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import vm from "node:vm"
import { drawing } from "../resources/lumen/drawing.mjs"
import { angleAt, geometryOf, geometryPart, solveTriangle } from "../resources/lumen/geometry-data.mjs"
import { partsOf } from "../resources/lumen/parts.mjs"

const pen = { font: "", measureText: (t) => ({ width: t.length * parseFloat(pen.font) * 0.5 }) }
const context = vm.createContext({ document: { createElement: () => ({ getContext: () => pen }) } })
for (const file of ["code.js", "equation.js", "graph.js", "vary.js", "layered.js", "diagram.js", "mind.js", "turns.js", "touch.js", "pen.js", "solids.js", "geometry.js", "figure.js"]) vm.runInContext(fs.readFileSync(path.join(import.meta.dirname, "../resources/lumen", file), "utf8"), context)
const run = (code, vars) => { Object.assign(context, vars); return vm.runInContext(code, context) }

const words = Array.from({ length: 12 }, (_, i) => ({ at: i, to: i + 0.5 }))
const make = (d) => drawing({ kind: "geometry", example: true, ...d, items: d.items.map((q, i) => ({ at: i, t: "Part " + i, ...q })) }, words, 0, 11)
const near = (a, b, by = 1e-9) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`)
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const say = (o, q) => geometryPart({ t: "x", value: true, ...q }, o, new Set()).say
const right = { shape: "triangle", given: { AB: 4, BC: 3, B: 90 }, unit: "cm" }

test("a triangle is found from any three sizes that fix it", () => {
  const want = { AB: 4, BC: 3, CA: 5, A: Math.asin(0.6) * 180 / Math.PI, B: 90, C: Math.asin(0.8) * 180 / Math.PI }
  for (const keys of [["AB", "BC", "CA"], ["AB", "BC", "B"], ["AB", "A", "B"], ["CA", "A", "B"], ["AB", "CA", "B"], ["BC", "A", "C"]]) {
    const { P } = geometryOf({ shape: "triangle", given: Object.fromEntries(keys.map((k) => [k, want[k]])) })
    for (const k of ["AB", "BC", "CA"]) near(far(P[k[0]], P[k[1]]), want[k], 1e-6)
    near(angleAt(P.C, P.A, P.B), want.A, 1e-6)
  }
})

test("further points are where geometry puts them", () => {
  const { P } = geometryOf({ shape: "triangle", given: { AB: 7, BC: 6, CA: 5 }, points: [{ name: "M", mid: "AB" }, { name: "H", foot: "C", on: "AB" }, { name: "D", bisect: "C", on: "AB" }, { name: "U", around: "ABC" }, { name: "I", inside: "ABC" }, { name: "N", mid: "BC" }, { name: "S", cross: ["CM", "AN"] }] })
  near(angleAt(P.C, P.H, P.B), 90, 1e-9); near(far(P.A, P.M), 3.5)
  near(far(P.A, P.D) / far(P.D, P.B), 5 / 6) // a line that halves an angle cuts the other side as the sides beside it
  near(far(P.U, P.A), far(P.U, P.B)); near(far(P.U, P.A), far(P.U, P.C))
  near(angleAt(P.I, P.A, P.B), angleAt(P.C, P.A, P.I)); near(far(P.C, P.S) / far(P.S, P.M), 2) // the medians cut each other two to one
})

test("the values are the exact ones, and only shown when given or asked for", () => {
  const o = geometryOf({ ...right, points: [{ name: "H", foot: "B", on: "AC" }] })
  assert.deepEqual([say(o, { line: "AC" }), say(o, { line: "BH" }), say(o, { area: "ABC" }), say(o, { angle: "A" }), say(o, { angle: "B" })], ["= 5 cm", "= 2.4 cm", "= 6 cm²", "≈ 36.87°", "= 90°"])
  assert.deepEqual([say(o, { line: "BA", value: false }), say(o, { line: "AC", value: false })], ["= 4 cm", undefined])
  const ring = geometryOf({ shape: "circle", given: { r: 5 }, points: [{ name: "A", round: 180 }, { name: "B", round: 0 }, { name: "C", round: 65 }] })
  assert.deepEqual([say(ring, { angle: "ACB" }), say(ring, { line: "OC", value: false }), say(ring, { area: "O" })], ["= 90°", "= 5", "≈ 78.54"])
  assert.equal(geometryPart({ line: "AC", t: "Long = 99 cm", value: true }, o, new Set()).t, "Long")
})

test("a figure in general shows no length it does not have", () => {
  const o = geometryOf({ shape: "triangle" })
  for (const q of [{ line: "AB" }, { angle: "A" }, { area: "ABC" }]) assert.equal(say(o, q), undefined)
  assert.equal(say(geometryOf({ shape: "equilateral" }), { angle: "A" }), "= 60°")
})

test("what does not fit together is an error, so the words are shown", () => {
  const sizes = [{ AB: 1, BC: 2, CA: 9 }, { A: 100, B: 90 }, { AB: 5, BC: 4, A: 40 }, { AB: 3, BC: 4, CA: 5, B: 60 }, { AB: 3, BC: 4 }, { AB: 100, BC: 1, B: 90 }, { AD: 3 }, { AB: 3, BA: 3 }, { AB: "x" }]
  for (const given of sizes) assert.throws(() => geometryOf({ shape: "triangle", given }), /geometry: /, JSON.stringify(given))
  for (const d of [{ shape: "toString" }, { shape: "square", given: { AB: 2, BC: 3 } }, { shape: "parallelogram", given: { AB: 2, BC: 3 } }, { shape: "points" }, { ...right, names: "AAB" }, { ...right, points: [{ name: "A", mid: "BC" }] }, { ...right, points: [{ name: "X", cross: ["AB", "BA"] }] }, { ...right, points: [{ name: "X", xy: [1, 1] }] }]) assert.throws(() => geometryOf(d), /geometry: /, JSON.stringify(d))
  const o = geometryOf(right)
  for (const q of [{ equal: ["AB", "BC"] }, { equal: ["A", "B"] }, { line: "AX" }, { line: "AA" }, { area: "AB" }, {}, { line: "AB", angle: "B" }]) assert.throws(() => geometryPart({ t: "x", ...q }, o, new Set()), /geometry: /, JSON.stringify(q))
  assert.throws(() => make({ ...right, items: [{ circle: "A" }] }), /geometry: /)
  assert.throws(() => geometryPart({ line: "BA" }, o, new Set(["lineAB"])))
})

const SCENES = {
  pythagoras: { ...right, points: [{ name: "H", foot: "B", on: "AC" }], items: [{ angle: "B" }, { line: "AB", t: "Side" }, { line: "BC", t: "Side" }, { line: "AC", t: "Long side", value: true }, { line: "BH", t: "Height", value: true, dash: true }] },
  isosceles: { shape: "isosceles", given: { C: 50 }, points: [{ name: "M", mid: "AB" }], items: [{ equal: ["CA", "CB"], t: "Equal sides" }, { equal: ["A", "B"], t: "Equal angles", value: true }, { line: "CM", t: "Middle line" }, { angle: "CMA", t: "90°" }] },
  thales: { shape: "circle", given: { r: 5 }, unit: "cm", points: [{ name: "A", round: 180 }, { name: "B", round: 0 }, { name: "C", round: 65 }], items: [{ point: "O", t: "Centre" }, { line: "OB", t: "Radius" }, { line: "CA", t: "To A" }, { line: "CB", t: "To B" }, { angle: "ACB", t: "Always", value: true }, { area: "O", t: "Area πr²", value: true }] },
  centres: { shape: "triangle", given: { AB: 7, BC: 6, CA: 5 }, points: [{ name: "U", around: "ABC" }, { name: "I", inside: "ABC" }], items: [{ circle: "U", through: "A", t: "Around it" }, { circle: "I", touch: "AB", t: "Inside" }, { point: "U", t: "Centre" }, { point: "I", t: "Centre" }] },
  four: { shape: "parallelogram", given: { AB: 7, DA: 4, A: 60 }, unit: "m", points: [{ name: "H", foot: "D", on: "AB" }], items: [{ area: "ABCD", t: "Area", value: true }, { line: "AB", t: "Base" }, { line: "DH", t: "Height", value: true }, { angle: "DHB", t: "90°" }, { line: "AD", t: "Side" }] },
  full: { shape: "triangle", given: { AB: 8, BC: 7, CA: 6 }, unit: "cm", points: [{ name: "M", mid: "BC" }, { name: "H", foot: "C", on: "AB" }, { name: "D", bisect: "B", on: "CA" }], items: [{ line: "AB", t: "The longest side" }, { line: "BC", t: "The middle side" }, { line: "CA", t: "The shortest side" }, { line: "CH", t: "Height", value: true }, { line: "AM", t: "Middle line", value: true }, { angle: "ABD", t: "Half angle", value: true }, { angle: "A", t: "Angle", value: true }, { line: "BD", t: "Halves the angle" }] },
}
const boxes = (O) => [...O].filter((o) => o.T).map((o) => ({ n: o.T.join(" "), l: o.x - o.hw, r: o.x + o.hw, t: o.y - o.s * 0.5 * o.T.length, b: o.y + o.s * 0.5 * o.T.length }))

for (const [name, d] of Object.entries(SCENES)) test(`${name}: in its box, no name on another name or on a line, and each part can be touched`, () => {
  const draw = make(d), O = context.figure(draw, false), B = boxes(O).filter((b) => b.n !== "Example"), points = [...O].flatMap((o) => (o.P && o.w > 0.5 ? [...run("dense(P, 8)", { P: o.P })] : []))
  for (const o of O) for (const [x, y] of o.P ?? (Array.isArray(o.area) ? o.area : [])) assert.ok(Math.abs(x) <= 700 && Math.abs(y) <= 330, `${x}, ${y}`)
  for (const [i, a] of B.entries()) {
    assert.ok(a.l >= -700 && a.r <= 700 && a.t >= -330 && a.b <= 330, `"${a.n}" leaves the box`)
    for (const b of B.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `"${a.n}" is on "${b.n}"`)
    const on = points.filter(([x, y]) => x > a.l && x < a.r && y > a.t + 8 && y < a.b - 8).length
    assert.ok(on <= 1, `"${a.n}" is on a line (${on})`)
  }
  for (const p of partsOf(draw)) assert.ok([...run("placesOf(O, d, id)", { O, d: draw, id: p.id })].some(([l, t, r, b]) => run("hitPart(O, d, p, 60, 0)", { O, d: draw, p: [(l + r) / 2, (t + b) / 2] })?.id === p.id), `${p.name} can be touched`)
})

test("the picture is true: lengths and angles on it are those of the figure, and a right angle has a square", () => {
  const O = [...context.figure(make(SCENES.pythagoras), false)], line = (i) => { const P = O.find((o) => o.P && o.i === String(i) && o.w > 0.85).P; return far(P[0], P.at(-1)) }
  near(line(1) / line(2), 4 / 3); near(line(3) / line(2), 5 / 3)
  assert.equal(O.find((o) => o.P && o.i === "0").P.length, 3)
})

test("the size of an angle stands by its own angle, not by another one", () => {
  const O = [...context.figure(make(SCENES.isosceles), false)], me = boxes(O).find((b) => b.n === "90°"), marks = (i, n) => O.filter((o) => o.i === i && o.P?.length === n).flatMap((o) => [...o.P])
  const gap = (P) => Math.min(...P.map(([x, y]) => Math.hypot(Math.max(me.l - x, 0, x - me.r), Math.max(me.t - y, 0, y - me.b))))
  const square = marks("3", 3), arcs = marks("1", 25), led = O.filter((o) => o.i === "3" && o.P && o.P.length !== 3)
  assert.ok(square.length && arcs.length)
  assert.ok(led.length || gap(square) < gap(arcs), `square ${gap(square)}, arcs ${gap(arcs)}`)
  assert.ok(gap(arcs) > 15, `beside an arc that is not its own: ${gap(arcs)}`)
})

test("equal lines get the same number of ticks, and a second pair one more", () => {
  const O = [...context.figure(make({ shape: "parallelogram", items: [{ equal: ["AB", "CD"] }, { equal: ["BC", "DA"] }] }), false)], count = (i) => O.filter((o) => o.P?.length === 2 && o.i === String(i) && o.k).length
  assert.deepEqual([count(0), count(1)], [2, 4])
})

test("a point comes with the first part that uses it", () => {
  const O = [...context.figure(make(SCENES.isosceles), false)], at = (c) => O.find((o) => o.T?.[0] === c).at
  assert.ok(at("A") < 0.1); assert.equal(at("M"), O.find((o) => o.i === "2").at)
})

test("the person can name a part by its letters, also the other way round", () => {
  const P = partsOf(make(SCENES.pythagoras))
  assert.deepEqual(P.map((p) => p.about), ["the right angle ABC", "the line AB", "the line BC", "the line AC", "the line BH"])
  assert.equal(P[3].value, "5 cm")
})
