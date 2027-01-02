// A variation table worked out from its formula (resources/lumen/vary-data.mjs), and as drawing.mjs takes it (#3988).
import { test } from "node:test"
import assert from "node:assert/strict"
import { drawing } from "../resources/lumen/drawing.mjs"
import { varyTable } from "../resources/lumen/vary-data.mjs"

const shown = (t) => ({ places: t.places.map((p) => [p.x.text, p.v.text]), runs: t.runs })
const W = [{ at: 0 }, { at: 1 }, { at: 2 }]

test("a cubic goes up, down and up, with its values at the turns", () => {
  assert.deepEqual(shown(varyTable("x^3-3*x", [-3, 3])), { places: [["−3", "−18"], ["−1", "2"], ["1", "−2"], ["3", "18"]], runs: [1, -1, 1] })
})

test("a turn exactly on a sample is found, and a slope that touches zero without turning is not a turn", () => {
  assert.deepEqual(shown(varyTable("x^2-4", [-3, 3])), { places: [["−3", "5"], ["0", "−4"], ["3", "5"]], runs: [-1, 1] })
  assert.deepEqual(shown(varyTable("x^3", [-2, 2])), { places: [["−2", "−8"], ["2", "8"]], runs: [1] })
})

test("a gap, a flat formula, too many turns and a formula that is not allowed are refused whole", () => {
  for (const [f, x] of [["1/x", [-1, 1]], ["3", [0, 1]], ["sin(x)", [0, 20]], ["tan(x)", [0, 1]], ["x", [1, 1]]]) assert.throws(() => varyTable(f, x), f)
})

test("drawing.mjs keeps the table and each row once", () => {
  const d = drawing({ kind: "vary", example: true, f: "x^2-4*x+3", x: [0, 5], items: [{ row: "x", at: 0 }, { row: "f", at: 1 }] }, W, 0, 2)
  assert.deepEqual(d.items.map((q) => [q.row, q.at]), [["x", 0], ["f", 1]])
  assert.equal(d.vary.places.length, 3)
  assert.throws(() => drawing({ kind: "vary", example: true, f: "x^2", x: [-1, 1], items: [{ row: "x", at: 0 }, { row: "x", at: 1 }] }, W, 0, 2))
  assert.throws(() => drawing({ kind: "vary", example: true, f: "x^2", x: [-1, 1], items: [{ row: "y", at: 0 }] }, W, 0, 2))
})
