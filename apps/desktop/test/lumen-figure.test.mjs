// How Lumen lays out a drawing (resources/lumen/figure.js): its names stay inside their shapes and never on top of each other.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { drawing } from "../resources/lumen/drawing.mjs"

// A canvas that only measures: every letter is half as wide as it is high.
const pen = { font: "", measureText: (t) => ({ width: t.length * parseFloat(pen.font) * 0.5 }) }
const context = vm.createContext({ document: { createElement: () => ({ getContext: () => pen }) } })
vm.runInContext(fs.readFileSync(path.join(import.meta.dirname, "../resources/lumen/figure.js"), "utf8"), context)

const words = Array.from({ length: 12 }, (_, i) => ({ at: i }))
const lay = (d) => context.figure(drawing({ example: true, ...d, items: d.items.map((q, i) => ({ at: i, ...q })) }, words, 0, 11), false)
const box = (o) => { const w = Math.max(...o.T.map((t) => t.length)) * o.s * 0.25, h = (o.s * 1.12 * o.T.length) / 2; return { l: o.x - w, r: o.x + w, t: o.y - h, b: o.y + h, name: o.T.join(" ") } }
const names = (O) => O.filter((o) => o.T).map(box)
const apart = (B) => { for (const [i, a] of B.entries()) for (const b of B.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `"${a.name}" is on "${b.name}"`) }

const LONG = ["Real value minus prediction", "Square them: 1, 4 and 16", "Add up all of them", "Divide by how many", "That is the mean error"]
for (const n of [2, 3, 4, 5]) test(`${n} steps: every name fits in its circle`, () => {
  const O = lay({ kind: "steps", items: LONG.slice(0, n).map((t) => ({ t })) }), rings = O.filter((o) => o.P?.length === 57), B = names(O)
  assert.equal(rings.length, n)
  apart(B)
  for (const [i, ring] of rings.entries()) {
    const at = (k) => [Math.min(...ring.P.map((p) => p[k])), Math.max(...ring.P.map((p) => p[k]))], [l, r] = at(0), [t, b] = at(1)
    assert.ok(B[i].l >= l && B[i].r <= r && B[i].t >= t && B[i].b <= b, B[i].name)
  }
})

test("long names of bars, two sides, a check list and a tree stay apart", () => {
  apart(names(lay({ kind: "bars", items: LONG.map((t, i) => ({ t, v: 40 - i, say: "about 40 dinars, 35%" })) })))
  apart(names(lay({ kind: "versus", items: LONG.map((t, i) => ({ t, side: i % 2 })) })))
  apart(names(lay({ kind: "check", items: LONG.map((t) => ({ t, ok: true })) })))
  apart(names(lay({ kind: "tree", items: LONG.slice(0, 4).map((t) => ({ t })) })))
})

test("lines that end close together keep their names apart and in their order", () => {
  const O = lay({ kind: "curve", x: [0, 10], y: [0, 10], xl: "Complexity", yl: "Error", items: [{ t: "Total error", f: "4+x*0.1" }, { t: "Variance", f: "3.9+x*0.05" }, { t: "Bias", f: "3.7+x*0.01" }, { t: "Here", p: [5, 4.5] }] })
  const B = names(O), y = (t) => B.find((b) => b.name === t).t
  apart(B)
  assert.ok(y("Total error") < y("Variance") && y("Variance") < y("Bias"))
})

const curve = (items) => names(lay({ kind: "curve", x: [0, 10], y: [0, 10], xl: "Years", yl: "Error", items }))

test("names of lines that all end low stay above the words and inside the window", () => {
  const B = curve([["Fast decay", "9*exp(-x)"], ["Quite fast", "9*exp(-x/1.5)"], ["Slower", "9*exp(-x/2)"], ["Slowest decay", "9*exp(-x/2.2)"]].map(([t, f]) => ({ t, f })))
  apart(B)
  for (const b of B.filter((b) => !["Years", "Error", "Example"].includes(b.name))) assert.ok(b.b <= 251 && b.r <= 791, b.name)
})

test("lines that leave at the top keep their names near their own ends", () => {
  const B = curve([["Line", "x"], ["Square", "x^2"], ["Cube", "x^3"], ["Exponential", "exp(x)"]].map(([t, f]) => ({ t, f }))), x = (t) => B.find((b) => b.name === t).l
  apart(B)
  for (const t of ["Square", "Cube", "Exponential"]) assert.ok(x(t) < 0, t)
  assert.ok(x("Line") > 0)
})

test("no name of a curve covers another, wherever its point is", () => {
  const F = ["x", "x^2", "exp(x)", "9*exp(-x)", "9*exp(-x/2)", "4+x*0.1", "3.9+x*0.05", "10-x", "log(x+1)"]
  for (let i = 0; i < 400; i++) {
    const lines = [0, 1, 2].slice(0, 1 + (i % 3)).map((k) => ({ t: ["Total error", "Cube", "Exponential"][k], f: F[(i * 7 + k * 4) % F.length] }))
    apart(curve([...lines, { t: "Best point", p: [(i * 37) % 101 / 10, (i * 53) % 97 / 10] }]))
  }
})

test("a curve may use abs", () => {
  assert.ok(lay({ kind: "curve", x: [-2, 2], y: [0, 2], items: [{ t: "abs", f: "abs(x)" }] }).some((o) => o.P?.length > 100))
})

test("names stand in the order of their line ends, also when the lower line is sent first", () => {
  for (let low = 1; low < 9; low += 0.5) for (const gap of [0.1, 0.2, 0.4, 0.8]) {
    const B = curve([{ t: "Lower", f: `${low}+x*0` }, { t: "Upper", f: `${low + gap}+x*0` }]), y = (t) => B.find((b) => b.name === t).b
    assert.ok(y("Upper") < y("Lower"), `${low} and ${low + gap}`)
  }
})

test("a point stays where it was sent when its line has already left the drawing", () => {
  const at = (p, ...F) => drawing({ kind: "curve", x: [0, 10], y: [0, 10], items: [...F.map((f) => ({ f })), { t: "Here", p }] }, words, 0, 11).items.at(-1).p
  assert.deepEqual(at([5.71, 7.41], "x^2/1.6"), [5.71, 7.41])
  assert.deepEqual(at([9, 7], "(x-5)^2*2"), [9, 7]) // out at the top on the right side
  assert.deepEqual(at([8, 6], "(x-3)*(x-5)*(x-8)+5"), [8, 6]) // back inside, but only its first part is drawn
  assert.deepEqual(at([5.71, 7.41], "x^2/2.8", "x*0.1"), [5.71, 7.41]) // nor onto a line farther away
  assert.deepEqual(at([2, 3], "x^2/1.6"), [2, 2.5]) // still moved onto a line that is there
})
