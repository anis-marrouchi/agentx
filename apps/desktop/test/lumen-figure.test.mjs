// How Lumen lays out a drawing (resources/lumen/figure.js): its names stay inside their shapes and never on top of each other.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { drawing } from "../resources/lumen/drawing.mjs"
import { branches, formula } from "../resources/lumen/graph-data.mjs"
import { HEIGHT, Hill, nameAt } from "../resources/lumen/hill.mjs"
import { outlines, setMath } from "../resources/lumen/math.mjs"

// A canvas that only measures: every letter is half as wide as it is high.
const pen = { font: "", measureText: (t) => ({ width: t.length * parseFloat(pen.font) * 0.5 }) }
const context = vm.createContext({ document: { createElement: () => ({ getContext: () => pen }) } })
for (const file of ["code.js", "equation.js", "graph.js", "vary.js", "layered.js", "diagram.js", "mind.js", "turns.js", "touch.js", "pen.js", "solids.js", "geometry.js", "figure.js"]) vm.runInContext(fs.readFileSync(path.join(import.meta.dirname, "../resources/lumen", file), "utf8"), context)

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
  assert.deepEqual(at([8, 6], "(x-3)*(x-5)*(x-8)+5"), [8, 5]) // back inside: that part is drawn too
  assert.deepEqual(at([5.71, 7.41], "x^2/2.8", "x*0.1"), [5.71, 7.41]) // nor onto a line farther away
  assert.deepEqual(at([2, 3], "x^2/1.6"), [2, 2.5]) // still moved onto a line that is there
})

// --- code (#3978) ---
const CODE = ["total = 0", "for p in prices:", "    total += p", "print(total)"]
const code = (items, more = {}) => lay({ kind: "code", lang: "python", code: CODE, items, ...more })
const panel = (O) => O.find((o) => o.code)
/** What stands on the canvas at second t: [{s, x, y, a}]. */
function written(O, t) {
  const out = [], c = new Proxy({ globalAlpha: 1, fillText(s, x, y) { if (this.globalAlpha > 0.01) out.push({ s, x, y, a: this.globalAlpha }) } }, { get: (o, k) => k in o ? o[k] : () => {} })
  context.paintCode(c, panel(O), t, 1)
  return out
}
const row = (O, t, i) => { const K = panel(O).code, y = K.mid(i) + K.s * 0.34; return written(O, t).filter((w) => Math.abs(w.y - y) < 1).sort((a, b) => a.x - b.x).map((w) => w.s).join("") }

test("code stands there whole from the first step, with its spaces", () => {
  const O = code([{ line: 1 }, { line: 3 }])
  assert.deepEqual(CODE.map((_, i) => row(O, 1, i)), CODE)
})

test("the highlight glides to the line or to the part of a line of its step", () => {
  const O = code([{ line: 1 }, { line: 3, part: "+= p" }]), K = panel(O).code, letter = K.s * 0.5, at = (t) => context.codeMark(K.marks, t)
  assert.ok(at(0.9).y < K.mid(0) && at(0.9).w === K.w - 20)
  const half = at(1.2), there = at(2)
  assert.ok(half.y > at(0.9).y && half.y < there.y)
  assert.ok(Math.abs(there.x + 7 - (K.tx + 10 * letter)) < 0.01 && Math.abs(there.w - 14 - 4 * letter) < 0.01)
  assert.ok(there.y < K.mid(2) && there.y + there.h > K.mid(2))
})

test("a part is found as a word of its own before it is found inside another word", () => {
  assert.equal(context.codePart("max(x)", "x"), 4)
  assert.equal(context.codePart("prefix", "fix"), 3)
})

test("a line turns into its new text, and later parts are looked for there", () => {
  const O = code([{ line: 3 }, { line: 3, to: "    total += p * 2" }, { line: 3, part: "* 2" }])
  assert.equal(row(O, 0.9, 2), CODE[2])
  assert.equal(row(O, 1.6, 2), "    total += p * 2")
  const swap = code([{ line: 1, to: "count = 0" }])
  assert.match(row(swap, 0.25, 0), /total/)
  assert.match(row(swap, 0.25, 0), /count/)
  assert.equal(row(swap, 1, 0), "count = 0")
})

test("a note and a value go when the next step comes, output stays and keeps its last three lines", () => {
  const O = code([{ line: 1, note: "Start", val: "total = 0" }, { line: 4, out: "1\n2" }, { line: 4, out: "3\n4" }]), has = (t, s) => written(O, t).some((w) => w.s === s)
  assert.ok(has(0.9, "total = 0") && !has(1.6, "total = 0"))
  assert.equal(O.find((o) => o.T?.[0] === "Start").off, 1)
  assert.ok(has(1.5, "1") && !has(0.9, "1"))
  assert.ok(!has(2.5, "1") && has(2.5, "2") && has(2.5, "4"))
})

test("the longest code stays inside the drawing, with its notes beside it", () => {
  const O = code([{ line: 1, note: "A note that is long enough", val: "x".repeat(44) }, { line: 10, note: "Another long note stands here", val: "x = 1", out: "1\n2\n3" }], { code: Array(10).fill("x".repeat(44)) }), K = panel(O).code
  assert.ok(K.x >= -700.01 && K.y >= -300 && K.y + K.h <= 300)
  for (const b of names(O).filter((b) => b.name !== "Example")) assert.ok(b.l >= K.x + K.w && b.r <= 701 && b.t >= -300 && b.b <= 300, b.name)
  for (const v of K.vals) assert.ok(v.x - v.w / 2 >= K.x + K.w && v.x + v.w / 2 <= 701 && v.y >= -300 && v.y + v.h <= 300, v.t)
})

test("steps whose words come in another order still build on each other", () => {
  const O = context.figure(drawing({ kind: "code", code: CODE, items: [{ line: 1, at: 5 }, { line: 2, at: 2 }, { line: 3, at: 7 }] }, words, 0, 11), false)
  assert.deepEqual([...panel(O).code.marks.map((m) => m.at)], [5, 5, 7])
})

test("colours never change the text, and a comment is one in its own language only", () => {
  const colours = (t, lang) => { const P = context.codePieces(t, lang); assert.equal(P.map((p) => p.s).join(""), t); return Object.fromEntries(P.map((p) => [p.s.trim(), p.c])) }
  assert.equal(colours("x = 7 // 2  # half", "python")["# half"], "dim")
  assert.equal(colours("x = 7 // 2  # half", "python")["2"], "number")
  assert.equal(colours("run(1) // now", "js")["// now"], "dim")
  assert.equal(colours("run(1) // now", "js").run, "call")
  assert.equal(colours('say("if")', "js")['"if"'], "string")
  assert.equal(colours("SELECT name FROM shops -- all", "sql").SELECT, "word")
  for (const lang of ["", "html", "sh", "nonsense"]) for (const t of ["", "  ", "it's <b>bold</b> $5 `a", 'f"{x}" + \'\\\'\'', "اسم = 'تونس' # مدينة"]) colours(t, lang)
})

test("the names on a hill stay apart where the page puts them, on the lowest and the highest hill (#3980)", () => {
  const O = lay({ kind: "live", model: "hill", items: [{ part: "hill", t: "The steep green hill" }, { part: "ball", t: "Heavy ball" }, { part: "edge", t: "The edge" }, { part: "ground", t: "The ground" }] })
  for (const h of HEIGHT) {
    const hill = new Hill(h)
    apart(names(O.flatMap((o) => { const by = o.part ? nameAt(hill, o.part) : [0, 0]; return by ? [{ ...o, x: o.x + by[0], y: o.y + by[1] }] : [] })))
  }
})

// --- math (#3978) ---
const math = (items) => context.figure(drawing(setMath({ kind: "math", items: items.map((q, i) => ({ at: i, ...(typeof q === "string" ? { tex: q } : q) })) }), words, 0, 11), false)
const sheet = (O) => O.find((o) => o.math).math

test("fractions, roots, powers, sums and matrices are set as outlines", () => {
  for (const tex of ["\\frac{1}{2}", "\\sqrt[3]{x}", "x^{2}", "\\sum_{k=1}^{n} k", "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}", "\\int_0^1 x\\,dx", "a \\le b \\Rightarrow \\pi \\ne 3"]) {
    const o = outlines(tex)
    assert.ok(o.shapes.length && o.w > 0 && o.up > 0, tex)
    assert.ok(o.shapes.every((g) => /^M/.test(g.d) && g.m.every(Number.isFinite)), tex)
  }
})

test("what cannot be set says why, and the drawing is left out", () => {
  for (const tex of ["\\nonsense", "\\frac{1", "\\text{مرحبا}", "\\hl 2", "", "x".repeat(161), undefined]) assert.throws(() => math([{ tex }]), /math|brace/, String(tex))
  assert.throws(() => drawing({ kind: "math", items: [{ tex: "x", at: 0 }] }, words, 0, 11), /not set/)
  assert.throws(() => math(Array(6).fill(0).map((_, i) => `\\frac{\\frac{1}{2}}{\\frac{3}{${i}}}`)), /too large/)
})

test("marking a part moves nothing: only the highlight goes on", () => {
  const plain = (o) => o.shapes.map(({ d, m }) => ({ d, m }))
  for (const [a, b] of [["2x+3=11", "2x\\hl{+3}=11"], ["a\\cdot b", "a\\cdot\\hl{b}"], ["x^{12}", "x^\\hl{12}"], ["\\sqrt{b^2-4ac}", "\\sqrt{b^2\\hl{-4ac}}"]]) assert.deepEqual(plain(outlines(b)), plain(outlines(a)), b)
  const M = sheet(math(["\\hl{x} + 1 = 2", "x + \\hl{1} = 2", "x = \\hl{1}"]))
  assert.deepEqual([M.rows.length, ...M.marks.map((m) => m.row)], [2, 0, 0, 1])
  const at = (t) => context.equationLight(M.marks, t)[0].x
  assert.ok(at(0.9) < at(1.2) && at(1.2) < at(1.9))
})

test("the lines of a calculation stand with their = under each other", () => {
  const M = sheet(math(["2x + 3 = 11", "2x = 8", "x = 4"]))
  assert.equal(new Set(M.rows.map((r) => (r.x + r.all[0].set.eq * M.s).toFixed(3))).size, 1)
  assert.ok(M.rows.every((r, i) => !i || r.y > M.rows[i - 1].y))
})

test("the widest and the highest calculation stay inside the drawing, with their notes beside them", () => {
  for (const tex of [["x".repeat(36) + " = 1", "x = 2"], ["\\frac{1}{2} = 1", "\\frac{1}{3} = 1", "\\frac{1}{4} = 1", "\\frac{1}{5} = 1"]]) {
    const O = math(tex.map((t) => ({ tex: t, note: "A note that is long enough here" }))), { rows, s } = sheet(O), right = Math.max(...rows.map((r) => r.x + r.w * s))
    for (const r of rows) assert.ok(r.x >= -700.01 && r.y - r.up * s >= -300 && r.y + r.down * s <= 300)
    for (const b of names(O)) assert.ok(b.l >= right && b.r <= 701 && b.t >= -300 && b.b <= 300, b.name)
  }
})

// --- Graphs (#3988): graph-data.mjs works the places out, graph.js lays them out ---
const graph = (items, more = {}) => ({ kind: "curve", x: [-3, 3], y: [-5, 5], xl: "x", yl: "y", items, ...more })
const parts = (items, more) => drawing({ example: true, ...graph(items, more), items: items.map((q, i) => ({ at: i, ...q })) }, words, 0, 11).items
const said = (items, more) => parts(items, more).at(-1)
const spots = (items, more) => said(items, more).spots.map(([x, y, say]) => [+x.toFixed(3), +y.toFixed(3), say.text])

test("a graph has every branch of its curve, up to its exact ends", () => {
  const two = branches(formula("1/x"), [-4, 4], [-5, 5])
  assert.equal(two.length, 2)
  assert.ok(Math.abs(two[0].at(-1)[1] + 5) < 1e-3 && Math.abs(two[1][0][1] - 5) < 1e-3)
  assert.equal(branches(formula("sin(x)/cos(x)"), [-4, 4], [-5, 5]).length, 3)
  assert.equal(branches(formula("sqrt(x)"), [-4, 4], [0, 5])[0][0][0], 0)
  // a steep curve is still one line
  assert.equal(branches(formula("x^9"), [-1, 1], [-1, 1]).length, 1)
  // a step is not joined by a wall
  assert.equal(branches(formula("abs(x)/x"), [-3.1, 3], [-2, 2]).length, 2)
})

test("marked places are worked out, not guessed", () => {
  const f = { f: "x^3-3*x" }
  assert.deepEqual(spots([f, { mark: "root" }]), [[-1.732, 0, "−1.73"], [0, 0, "0"], [1.732, 0, "1.73"]])
  assert.deepEqual(spots([f, { mark: "highest" }]), [[-1, 2, "(−1, 2)"]])
  assert.deepEqual(spots([f, { mark: "lowest" }]), [[1, -2, "(1, −2)"]])
  assert.deepEqual(spots([{ f: "x^2" }, { f: "x+2" }, { mark: "meet" }]), [[-1, 1, "(−1, 1)"], [2, 4, "(2, 4)"]])
  // a curve that only touches the axis, and one that begins on it
  assert.deepEqual(spots([{ f: "(x-1)^2" }, { mark: "root" }]), [[1, 0, "1"]])
  assert.deepEqual(spots([{ f: "sqrt(x)" }, { mark: "root" }]), [[0, 0, "0"]])
  // 1/x jumps over the axis
  assert.deepEqual(said([{ f: "1/x" }, { mark: "root" }]).spots, undefined)
})

test("slope and area get their value, and none where there is none", () => {
  assert.equal(said([{ f: "x^2" }, { tangent: 1 }]).say.text, "2")
  assert.equal(said([{ f: "abs(x)" }, { tangent: 0 }]).touch, undefined)
  const bow = { f: "4*x-x^2" }, axes = { x: [-1, 5], y: [-3, 5] }
  assert.deepEqual(said([bow, { area: [0, 4] }], axes).say, { about: true, text: "10.67" })
  assert.deepEqual(said([bow, { f: "x" }, { area: [0, 3], between: true }], axes).say, { about: false, text: "4.5" })
  // partly under the axis, or cut off by the drawing: shaded, without a size that would be wrong
  for (const q of [[bow, { area: [0, 5] }], [{ f: "3*x" }, { area: [0, 4] }]]) {
    assert.ok(said(q, axes).shape)
    assert.equal(said(q, axes).say, undefined)
  }
})

test("a part with no place draws nothing, keeps its word, and the rest stays", () => {
  for (const q of [{ mark: "root" }, { asymptote: "x = 9" }, { tangent: 9 }]) {
    const O = lay(graph([{ f: "x^2+1", t: "Bow" }, { ...q, t: "Nowhere" }])), all = parts([{ f: "x^2+1" }, q])
    assert.equal(all.length, 2)
    assert.ok(names(O).some((b) => b.name === "Bow") && !names(O).some((b) => b.name === "Nowhere"))
  }
})

test("names in a full graph stay apart, inside the window and off the lines", () => {
  for (const [items, more] of [
    [[{ f: "x^3-3*x", t: "Curve" }, { mark: "root" }, { mark: "highest", t: "Top" }, { mark: "lowest", t: "Bottom" }, { tangent: 0, t: "Slope =" }]],
    [[{ f: "4*x-x^2", t: "Bow" }, { f: "x", t: "Line" }, { mark: "meet" }, { area: [0, 3], between: true, t: "Area =" }], { x: [0, 5], y: [0, 5] }],
    [[{ f: "1/(x-1)+2", t: "Curve" }, { asymptote: "x = 1", t: "x = 1" }, { asymptote: "y = 2", t: "y = 2" }], { x: [-4, 6], y: [-6, 8] }],
  ]) {
    const O = lay(graph(items, more)), B = names(O), own = B.filter((b) => !["x", "y", "Example"].includes(b.name))
    apart(B)
    // thin lines that lead to a name end at it; every other line stays out of it
    const lines = O.filter((o) => o.P && !(o.w < 0.4)).flatMap((o) => o.P.slice(1).flatMap((p, i) => Array.from({ length: 20 }, (_, k) => [o.P[i][0] + (p[0] - o.P[i][0]) * k / 20, o.P[i][1] + (p[1] - o.P[i][1]) * k / 20])))
    for (const b of own) {
      assert.ok(b.l >= -700 && b.r <= 791 && b.t >= -330 && b.b <= 251, JSON.stringify(b))
      assert.ok(!lines.some(([x, y]) => x > b.l && x < b.r && y > b.t && y < b.b), `a line runs through "${b.name}"`)
    }
  }
})

test("a name that ends in = gets its value, and about is said as about", () => {
  const all = names(lay(graph([{ f: "4*x-x^2", t: "Bow" }, { mark: "highest", t: "Top =" }, { area: [0, 4], t: "Area =" }], { x: [-1, 5], y: [-3, 5] }))).map((b) => b.name)
  assert.ok(all.includes("Top = (2, 4)") && all.includes("Area ≈ 10.67"), all.join(" | "))
})

test("curves keep their colours on dark and on light, the fourth has the colour of the words", () => {
  const colour = (S, i) => { context.S = S; return vm.runInContext(`graphColour(S, ${i})`, context) }
  const dark = { ink: "#fafaf9", key: "#fafaf9" }, light = { ink: "#2c4ba0", key: "#2c4ba0" }
  for (const S of [dark, light]) {
    assert.equal(new Set([0, 1, 2, 3].map((i) => colour(S, i))).size, 4)
    assert.equal(colour(S, 3), S.ink)
  }
  assert.notEqual(colour(dark, 0), colour(light, 0))
})

test("the numbers on the axes are round and few", () => {
  for (const [a, b] of [[0, 1], [-3, 3], [0, 37], [0, 2500000], [-0.02, 0.05]]) {
    const all = [...vm.runInContext(`ticks([${a}, ${b}])`, context)]
    assert.ok(all.length >= 3 && all.length <= 12 && all.every((v) => v >= a - 1e-9 && v <= b + 1e-9), all.join())
  }
})

test("a graph kept from before still draws", () => {
  const O = context.figure({ kind: "curve", x: [0, 2], y: [0, 2], items: [{ t: "Old", at: 1, dur: 1, pts: [[0, 0], [1, 1], [2, 2]] }, { t: "Here", at: 2, p: [1, 1] }] }, false)
  assert.ok(names(O).some((b) => b.name === "Old") && O.some((o) => o.dot))
})

test("a variation table marks a rounded turn and a rounded value with ≈, and a whole one not", () => {
  const rows = [{ row: "x" }, { row: "f" }], shown = (f, x) => [...lay({ kind: "vary", f, x, items: rows }).filter((o) => o.T).map((o) => o.T[0])]
  assert.deepEqual(shown("sin(x)", [0, 6]), ["x", "f(x)", "0", "≈ 1.57", "≈ 4.71", "6", "0", "1", "−1", "≈ −0.28", "Example"])
  assert.deepEqual(shown("x^3-3*x", [-3, 3]), ["x", "f(x)", "−3", "−1", "1", "3", "−18", "2", "−2", "18", "Example"])
})

// --- diagrams (#3995) ---
const inside = (O) => { for (const o of O) for (const [x, y] of o.P ?? []) assert.ok(Math.abs(x) <= 721 && y >= -321 && y <= 301, `a line leaves the drawing at ${x}, ${y}`); for (const b of names(O).filter((b) => !["Example", "مثال"].includes(b.name))) assert.ok(b.l >= -721 && b.r <= 721 && b.t >= -321 && b.b <= 301, `"${b.name}" leaves the drawing`) }
const classes = (items, links = []) => ({ kind: "diagram", type: "class", items, links })
const layout = (d, rtl = false) => JSON.parse(JSON.stringify(context.diagramLayout(drawing({ ...d, items: d.items.map((q, i) => ({ at: i, ...q })) }, words, 0, 11), rtl)))
/** The same numbers on every run. */
const dice = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647
function someClasses(seed) {
  const next = dice(seed), pick = (L) => L[Math.floor(next() * L.length)], n = 1 + Math.floor(next() * 8)
  const items = Array.from({ length: n }, (_, i) => ({ id: String(i), t: pick(["Order", "OrderLine", "Payment provider", "AbstractInvoiceRepository", "Box"]), has: Array.from({ length: Math.floor(next() * 4) }, () => pick(["id: UUID", "quantity: number", "a rather long property: string"])), does: Array.from({ length: Math.floor(next() * 3) }, () => pick(["pay()", "charge(amount: Money)"])) }))
  const links = Array.from({ length: Math.floor(next() * 12) }, () => ({ from: String(Math.floor(next() * n)), to: String(Math.floor(next() * n)), how: pick(["is a", "implements", "owns", "has", "uses"]), ...(next() > 0.5 ? { t: pick(["1..*", "pays with"]) } : {}) }))
  return classes(items, links)
}

test("class diagrams of any size: no box on another, everything inside, no line that can go around runs through a box", () => {
  let through = 0, all = 0
  for (let seed = 1; seed <= 120; seed++) {
    const d = someClasses(seed), { P, lines } = layout(d, seed % 2 === 0)
    for (const [i, a] of P.entries()) for (const b of P.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `seed ${seed}: two boxes meet`)
    inside(lay(d))
    for (const L of lines) {
      all++
      if (L.some(([x, y], i) => i && P.some((q) => { const [u, v] = L[i - 1]; return Math.max(x, u) > q.x + 1 && Math.min(x, u) < q.x + q.w - 1 && Math.max(y, v) > q.y + 1 && Math.min(y, v) < q.y + q.h - 1 }))) through++
    }
  }
  assert.ok(through <= all * 0.01, `${through} of ${all} lines run through a box`)
})

test("a link joins its two boxes, straight where they stand side by side, and one to itself runs outside", () => {
  const on = ([x, y], q) => (Math.abs(x - q.x) < 1 || Math.abs(x - q.x - q.w) < 1) && y >= q.y - 1 && y <= q.y + q.h + 1 || (Math.abs(y - q.y) < 1 || Math.abs(y - q.y - q.h) < 1) && x >= q.x - 1 && x <= q.x + q.w + 1
  const { P, lines } = layout(classes([{ id: "a", t: "Order", has: ["total: number", "paidAt: Date"] }, { id: "b", t: "OrderLine" }], [{ from: "a", to: "b", how: "owns", t: "1..*" }, { from: "a", to: "a", how: "has" }]))
  assert.equal(lines[0].length, 2)
  assert.ok(on(lines[0][0], P[0]) && on(lines[0][1], P[1]))
  assert.ok(lines[1].length > 3 && on(lines[1][0], P[0]) && on(lines[1].at(-1), P[0]))
})

test("an Arabic class diagram begins at the right", () => {
  const d = classes([{ id: "a", t: "الطلب", has: ["المجموع", "التاريخ", "الحالة", "الزبون", "العنوان", "الدفع"] }, { id: "b", t: "السطر" }], [{ from: "a", to: "b", how: "owns" }])
  assert.ok(layout(d).P[0].x < layout(d).P[1].x && layout(d, true).P[0].x > layout(d, true).P[1].x)
})

test("a sequence keeps its messages in order and its words apart, up to the largest", () => {
  for (let n = 2; n <= 6; n++) for (let m = 1; m <= 12; m++) {
    const next = dice(n * 100 + m), links = Array.from({ length: m }, () => ({ from: String(Math.floor(next() * n)), to: String(Math.floor(next() * n)), t: ["createOrder(cart)", "ok", "ask for the approval"][Math.floor(next() * 3)], ...(next() > 0.5 ? { how: "reply" } : {}) }))
    const d = { kind: "diagram", type: "sequence", items: Array.from({ length: n }, (_, i) => ({ id: String(i), t: ["Customer", "Web shop", "Payment provider"][i % 3] + (i > 2 ? " B" : "") })), links }
    const O = lay(d), rows = layout(d).rows.map((r) => r.y)
    assert.deepEqual(rows, [...rows].sort((a, b) => a - b))
    inside(O)
    apart(names(O).filter((b) => b.name !== "Example"))
  }
})

test("a line comes with its word, never before the two boxes it joins", () => {
  const d = drawing(classes([{ id: "a", t: "A", at: 1 }, { id: "b", t: "B", at: 6 }], [{ from: "a", to: "b", how: "uses", at: 2 }, { from: "a", to: "b", how: "has", at: 9 }]), words, 0, 11)
  assert.deepEqual(d.links.map((l) => l.at), [6.3, 9])
})

// --- mind maps and changes (#3995, part 2) ---
const mind = (items, change) => ({ kind: "diagram", type: "mind", items, ...(change ? { change } : {}) })
function someMind(seed) {
  const next = dice(seed), n = 2 + Math.floor(next() * 23), deep = [0]
  const items = [{ id: "0", t: "The plan for this year" }]
  while (items.length < n) { const on = Math.floor(next() * items.length); if (deep[on] >= 4) continue; deep.push(deep[on] + 1); items.push({ id: String(items.length), in: String(on), t: ["Food", "A longer name here", "Work and travel", "Rest", "Money for the whole family"][Math.floor(next() * 5)], ...(next() > 0.85 ? { closed: true } : {}) }) }
  return mind(items.map((q, i) => q.closed && !items.some((k) => k.in === String(i)) ? { ...q, closed: undefined } : q))
}
const on = (O, t) => O.filter((o) => o.at <= t && !(o.off && o.off + 0.4 <= t))
const nameOf = (O, name) => O.find((o) => o.T?.join(" ") === name && !o.off)

test("mind maps of any size: every name apart from the others, everything inside", () => {
  for (let seed = 1; seed <= 150; seed++) for (const rtl of [false, true]) {
    const d = someMind(seed), O = context.figure(drawing({ example: true, ...d, items: d.items.map((q, i) => ({ at: i, ...q })) }, words, 0, 11), rtl)
    O.turn(30); inside(O); apart(names(O).filter((b) => !["Example", "مثال"].includes(b.name)))
  }
})

test("a mind map has its first branches on both sides, and begins at the right in Arabic", () => {
  const d = drawing(mind([{ t: "Plan", at: 0 }, { t: "Food", at: 1 }, { t: "Work", at: 2 }, { t: "Fruit", in: "Food", at: 3 }]), words, 0, 11)
  const x = (rtl, name) => nameOf(context.figure(d, rtl), name).x
  assert.ok(x(false, "Fruit") > x(false, "Food") && x(false, "Food") > x(false, "Plan") && x(false, "Work") < x(false, "Plan"))
  assert.ok(x(true, "Food") < x(true, "Plan") && x(true, "Work") > x(true, "Plan"))
})

test("a closed branch says how much is inside; open, its branches come and the others glide", () => {
  const d = drawing(mind([{ t: "Plan", at: 0 }, { t: "Food", at: 1 }, { t: "Work", closed: true, at: 2 }, { t: "Mail", in: "Work", at: 2 }, { t: "Calls", in: "Work", at: 2 }], [{ open: "Work", at: 6 }]), words, 0, 11)
  const O = context.figure(d, false), at = (t) => { O.turn(t); return on(O, t) }, plan = (t) => nameOf(at(t), "Plan").x
  assert.ok(nameOf(at(5), "+2") && !nameOf(at(5), "Mail"))
  const [before, halfway, after] = [plan(5.9), plan(6.35), plan(7)]
  assert.ok(Math.abs(before - after) > 10 && halfway > Math.min(before, after) && halfway < Math.max(before, after), `${before} ${halfway} ${after}`)
  assert.ok(nameOf(at(8), "Mail") && !nameOf(at(8), "+2"))
  assert.ok(Math.abs(plan(5) - before) < 0.01, "going back shows it as it was")
})

const shop = [{ id: "a", t: "Order", has: ["total: number"], does: ["pay()"], at: 0 }, { id: "b", t: "OrderLine", at: 1 }]
const shopLinks = [{ from: "a", to: "b", how: "owns", t: "1..*", at: 2 }]
test("a class diagram that changes keeps the ids of its parts, in the same array", () => {
  const d = drawing({ ...classes(shop, shopLinks), change: [{ add: { id: "c", t: "Product", has: ["price"] }, links: [{ from: "b", to: "c", how: "uses" }], at: 4 }, { set: "a", has: ["id", "total: number"], at: 6 }, { remove: "b", at: 9 }] }, words, 0, 11)
  const O = context.figure(d, false), ids = (t) => { O.turn(t); return [...new Set(on(O, t).map((o) => o.i).filter(Boolean))].sort() }
  assert.deepEqual(ids(3.5), ["0", "0.0", "0.1", "1", "l0"])
  assert.deepEqual(ids(5.8), ["0", "0.0", "0.1", "1", "2", "2.0", "l0", "l1"])
  assert.deepEqual(ids(8.5), ["0", "0.0", "0.1", "0.2", "1", "2", "2.0", "l0", "l1"])
  assert.equal(nameOf(O, "total: number").i, "0.0")
  assert.deepEqual(ids(11), ["0", "0.0", "0.1", "0.2", "2", "2.0"])
  assert.equal(O.filter((o) => o.life != null).length, 0)
})

test("every state of a changing diagram is whole and inside, also in the middle of two changes", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const next = dice(seed), d = seed % 2 ? someMind(seed) : someClasses(seed), name = () => d.items[Math.floor(next() * d.items.length)].id
    const change = Array.from({ length: 6 }, (_, i) => ({ ...[() => ({ open: name() }), () => ({ close: name() }), () => ({ zoom: next() > 0.5 ? name() : "all" }), () => ({ remove: name() }), () => ({ set: name(), t: "New name" }), () => ({ add: { id: `n${i}`, t: "Something new" } })][Math.floor(next() * 6)](), at: 4 + i * 0.4 }))
    const r = drawing({ ...d, change, example: true, items: d.items.map((q) => ({ ...q, at: 0 })), links: (d.links ?? []).map((q) => ({ ...q, at: 1 })) }, words, 0, 11), O = context.figure(r, false)
    for (let t = 0; t < 9; t += 0.15) { O.turn(t); for (const o of O) { assert.ok(!o.T || [o.x, o.y, o.s].every(Number.isFinite)); for (const p of o.P ?? o.area ?? []) assert.ok(p.every(Number.isFinite)) } }
    inside(O); assert.ok(O.every((o) => !o.was || o.at <= 9 + 5))
  }
})

test("a mark stands on the state it was said in, and goes with it", () => {
  const d = drawing({ ...classes(shop, shopLinks), marks: [{ point: "OrderLine", at: 4 }, { point: "Order", at: 8 }], change: [{ zoom: "a", at: 5 }, { close: "a", at: 6 }] }, words, 0, 11), O = context.figure(d, false)
  const marks = (t) => { O.turn(t); return on(O, t).filter((o) => o.mark) }
  assert.deepEqual([4.5, 7, 9].map((t) => marks(t).length > 0), [true, false, true])
})
