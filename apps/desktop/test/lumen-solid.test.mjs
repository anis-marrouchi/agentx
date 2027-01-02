// Solids (#3988): every value is worked out here and never taken from the agent, what lies behind is dashed, and a cut really opens the body.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import vm from "node:vm"
import { drawing } from "../resources/lumen/drawing.mjs"
import { AROUND, BAND, SOLIDS, solidOf, solidPart, valuesOf } from "../resources/lumen/solid-data.mjs"

const pen = { font: "", measureText: (t) => ({ width: t.length * parseFloat(pen.font) * 0.5 }) }
const context = vm.createContext({ document: { createElement: () => ({ getContext: () => pen }) } })
for (const file of ["code.js", "equation.js", "graph.js", "vary.js", "layered.js", "diagram.js", "mind.js", "turns.js", "touch.js", "pen.js", "solids.js", "geometry.js", "figure.js"]) vm.runInContext(fs.readFileSync(path.join(import.meta.dirname, "../resources/lumen", file), "utf8"), context)
const run = (code, vars) => { Object.assign(context, vars); return vm.runInContext(code, context) }

const words = Array.from({ length: 12 }, (_, i) => ({ at: i, to: i + 0.5 }))
const make = (d) => drawing({ kind: "solid", example: true, ...d, items: d.items.map((q, i) => ({ at: i, t: q.part, ...q })) }, words, 0, 11)
const lay = (d, t = 60) => { const O = context.figure(make(d), false); O.turn(t); return O }
const size = { sphere: { r: 3 }, cylinder: { r: 2, h: 5 }, cone: { r: 3, h: 4 }, cube: { a: 2 }, pyramid: { a: 6, h: 4 } }
const near = (a, b, by = 1e-9) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`)
/** The size of a flat shape on the drawing. */
const area = (P) => Math.abs(P.reduce((n, [x, y], i) => { const [u, v] = P[(i + 1) % P.length]; return n + x * v - u * y }, 0)) / 2

test("the values are right, also against a sum over thin slices", () => {
  const P = Math.PI
  near(valuesOf({ shape: "sphere", r: 3 }).surface, 36 * P); near(valuesOf({ shape: "cone", r: 3, h: 4 }).slant, 5); near(valuesOf({ shape: "pyramid", a: 6, h: 4 }).side, 15)
  const wide = { sphere: (z) => P * (9 - (z - 3) ** 2), cylinder: () => 4 * P, cone: (z) => P * (3 * (1 - z / 4)) ** 2, cube: () => 4, pyramid: (z) => (6 * (1 - z / 4)) ** 2 }
  for (const [shape, s] of Object.entries(size)) {
    const h = s.h ?? s.a ?? 2 * s.r, n = 4000
    let sum = 0
    for (let i = 0; i < n; i++) sum += wide[shape]((i + 0.5) * h / n) * h / n
    near(valuesOf({ shape, ...s }).volume, sum, 1e-3)
  }
})

test("a sphere has the same area as the side of the cylinder around it, and so has each slice", () => {
  const s = solidOf({ shape: "sphere", r: 3, around: "cylinder" }), v = valuesOf(s)
  near(v.side, v.surface); near(v.band, v.surface * (BAND[1] - BAND[0])); assert.equal(s.h, 6)
})

test("a size is always shown, what follows from it only when asked, and never a number the agent wrote", () => {
  const s = solidOf({ shape: "sphere", r: 3, unit: "cm" })
  const say = (q, of = s) => { const o = solidPart(q, of, new Set()); return [o.t, o.say] }
  assert.deepEqual(say({ part: "radius", t: "Radius" }), ["Radius", "= 3 cm"])
  assert.deepEqual(say({ part: "surface", t: "Area" }), ["Area", undefined])
  assert.deepEqual(say({ part: "surface", t: "Area = 99 cm²", value: true }), ["Area", "≈ 113.1 cm²"])
  assert.deepEqual(say({ part: "surface", t: "Area = 4πr²", value: true }), ["Area = 4πr²", "≈ 113.1 cm²"])
  assert.equal(say({ part: "radius", t: "Radius" }, solidOf({ shape: "sphere" }))[1], undefined)
})

test("what cannot be drawn is an error, so the words are shown", () => {
  for (const d of [{ shape: "torus" }, { shape: "toString" }, { shape: "cone", r: 2 }, { shape: "sphere", r: 0 }, { shape: "sphere", r: "x" }, { shape: "cone", r: 9, h: 1 }, { shape: "cube", a: 1, around: "cylinder" }]) assert.throws(() => solidOf(d), JSON.stringify(d))
  const s = solidOf({ shape: "sphere" })
  assert.throws(() => solidPart({ part: "slant" }, s, new Set())); assert.throws(() => solidPart({ part: "radius" }, s, new Set(["radius"])))
})

for (const [shape, { parts }] of Object.entries(SOLIDS)) test(`${shape}: every part is there, and the picture stays in its box while it turns`, () => {
  for (const few of [parts.slice(0, 4), parts.slice(-5)]) for (const t of [0.5, 9, 60, 63.7]) {
    const O = lay({ shape, ...size[shape], items: few.map((part) => ({ part })) }, t)
    if (t > 20) for (const i of few.keys()) assert.ok(O.some((o) => o.i === String(i)), `${few[i]} is not drawn`)
    for (const o of O) for (const [x, y] of o.P ?? (Array.isArray(o.area) ? o.area : [])) assert.ok(Math.abs(x) <= 700 && Math.abs(y) <= 330, `${shape} ${t}: ${x}, ${y}`)
    for (const o of O) for (const [x, y] of o.P ?? []) assert.ok(Number.isFinite(x) && Number.isFinite(y))
  }
})

test("names never lie on each other or on the body", () => {
  for (const [shape, { parts }] of Object.entries(SOLIDS)) {
    const O = lay({ shape, ...size[shape], unit: "cm", items: parts.slice(0, 6).map((part) => ({ part, t: "The long name of " + part, value: true })) })
    const B = O.filter((o) => o.name).map((o) => ({ n: o.T.join(" "), l: o.x - o.hw, r: o.x + o.hw, t: o.y - o.s * 0.56 * o.T.length, b: o.y + o.s * 0.56 * o.T.length })), xs = O.body.map((p) => p[0])
    assert.equal(B.length, Math.min(6, parts.length))
    for (const [i, a] of B.entries()) {
      assert.ok(a.r < Math.min(...xs) || a.l > Math.max(...xs), `${shape}: "${a.n}" is on the body`)
      for (const b of B.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `${shape}: "${a.n}" is on "${b.n}"`)
    }
  }
})

test("what lies behind is dashed: of a cube three edges, seen from a corner above", () => {
  const E = run("solidEye(.5, .36, 1, 1)", {}), runs = run("solidCurves(s, E).flatMap(c => solidRuns(c, E, 0))", { s: { shape: "cube", a: 2 }, E })
  assert.deepEqual([runs.filter((l) => l.hidden).length, runs.filter((l) => !l.hidden).length], [3, 9])
  const ring = run("solidCurves(s, E).slice(1, 2).flatMap(c => solidRuns(c, E, 0))", { s: { shape: "sphere", r: 1 }, E })
  assert.deepEqual([...ring].map((l) => l.hidden).sort(), [false, true])
})

test("a surface in colour covers as much as is seen of it", () => {
  const E = run("solidEye(.5, .36, 1, 3)", {}), pieces = run("solidSide(s, E, [0, 1], false)", { s: { shape: "sphere", r: 3 }, E })
  near([...pieces].reduce((n, p) => n + area(p), 0), 9 * Math.PI, 1.2)
})

test("a cut opens at its word: the front half goes, and the flat face can be touched", () => {
  const d = { shape: "cube", a: 2, items: [{ part: "edge" }, { part: "cut", t: "Inside" }] }
  const O = context.figure(make(d), false)
  const seen = (t) => { O.turn(t); return [...O].filter((o) => o.area && o.i === "1" && o.at <= t).length }
  assert.deepEqual([seen(0.9), seen(3), seen(60)], [0, 1, 1])
  O.turn(60)
  const face = [...O].find((o) => o.area && o.i === "1").area, mid = [0, 1].map((j) => face.reduce((n, p) => n + p[j], 0) / face.length)
  assert.equal(run("hitPart(O, d, p, 60, 0)", { O, d: make(d), p: mid })?.id, "1")
})

test("a hand that turned it is followed, and it then stands still", () => {
  const d = { shape: "cube", a: 2, items: [{ part: "edge" }] }, O = context.figure(make(d), false), at = (t) => { O.turn(t); return JSON.stringify(O.body) }
  assert.notEqual(at(20), at(21))
  const own = { turn: 1, tilt: 0.9, still: true }
  run("SOLID.view = () => own", { own })
  assert.equal(at(20), at(21)); const was = at(20); own.turn = 1.4; assert.notEqual(at(20), was)
  run("SOLID.view = () => SOLID.plain", {})
})

test("around a sphere its own parts stand on the cylinder", () => {
  const O = lay({ shape: "sphere", r: 3, around: "cylinder", items: AROUND.map((part) => ({ part, value: true })) })
  for (const i of AROUND.keys()) assert.ok(O.some((o) => o.i === String(i) && !o.T && !o.dot), AROUND[i])
})
