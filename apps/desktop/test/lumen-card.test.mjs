// A card of an issue: the words that stand on it (resources/lumen/card-data.mjs) and where card.js puts them (#3982).
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { ago, cardFacts } from "../resources/lumen/card-data.mjs"
import { drawing } from "../resources/lumen/drawing.mjs"

const HOUR = 36e5, READ = 1e12
const facts = (over = {}) => ({ what: "issue", forge: "github", project: "acme/shop", number: 12, title: "Show prices with tax", url: "https://github.com/acme/shop/issues/12", state: "open", owners: ["robin"], done: 2, total: 3, moved: { at: READ - 2 * HOUR, by: "sam" }, read: READ, ...over })

const pen = { font: "", measureText: (t) => ({ width: t.length * parseFloat(pen.font) * 0.5 }) }
const context = vm.createContext({ document: { createElement: () => ({ getContext: () => pen }) } })
for (const file of ["code.js", "equation.js", "graph.js", "vary.js", "card.js", "figure.js"]) vm.runInContext(fs.readFileSync(path.join(import.meta.dirname, "../resources/lumen", file), "utf8"), context)
const words = Array.from({ length: 6 }, (_, i) => ({ at: i }))
const lay = (card, { rows = ["title", "progress"], lang = "en", rtl = false } = {}) => context.figure(drawing({ kind: "card", ref: card.url, lang, card, source: "github.com · 10:24", items: rows.map((row, at) => ({ row, at })) }, words, 0, 5), rtl)
const box = (o) => { const w = Math.max(...o.T.map((t) => t.length)) * o.s * 0.25, h = (o.s * 1.12 * o.T.length) / 2; return { l: o.x - w, r: o.x + w, t: o.y - h, b: o.y + h, name: o.T.join(" "), at: o.at } }

test("the words of a card, and the same ones for GitLab", () => {
  const c = cardFacts(facts(), "en")
  assert.deepEqual(c.rows, { owner: ["Owner", "robin"], progress: ["Checklist", "2 of 3 done"], last: ["Last move", "Comment by sam · 2 hours ago"] })
  assert.equal(c.place, "GitHub · acme/shop · Issue 12")
  const lab = cardFacts(facts({ forge: "gitlab" }), "en")
  assert.deepEqual({ ...lab, place: c.place }, c)
  assert.equal(lab.place, "GitLab · acme/shop · Issue 12")
})

test("no owner, no checklist, many owners and a closed issue are said in plain words", () => {
  const c = cardFacts(facts({ owners: [], done: 0, total: 0, state: "closed", moved: { at: READ } }), "en")
  assert.deepEqual([c.rows.owner[1], c.rows.progress[1], c.share, c.state, c.rows.last[1]], ["No one yet", "No checklist", null, "Closed", "Changed · now"])
  assert.equal(cardFacts(facts({ owners: ["a", "b", "c", "d"] }), "en").rows.owner[1], "a, b and 2 more")
  assert.equal(cardFacts(facts(), "fr").rows.progress[1], "2 sur 3 faits")
  assert.match(cardFacts(facts(), "ar").rows.progress[1], /أُنجز/)
  assert.equal(ago(3 * 864e5, "en"), "3 days ago")
})

test("a card nobody filled in, or with a wrong fact, is refused", () => {
  for (const bad of [undefined, {}, facts({ what: "song" }), facts({ url: "javascript:alert(1)" }), facts({ title: " " }), facts({ done: 4 }), facts({ total: 2.5 }), facts({ read: undefined }), facts({ moved: null })]) assert.throws(() => cardFacts(bad, "en"))
})

for (const rtl of [false, true]) test(`a long card stays inside the window with nothing on top of anything${rtl ? ", from the right" : ""}`, () => {
  const long = facts({ title: "Show the price with tax on every page of the shop and in the basket, for people who buy as a company and", project: "a-long-group-name/with-a-long-project-name", owners: ["a-person-with-a-long-name", "another-person-with-one"], done: 12, total: 14 })
  const B = lay(long, { rtl, lang: rtl ? "ar" : "en" }).filter((o) => o.T).map(box)
  // the line with the source stands under every drawing, lower than the drawing itself
  for (const b of B) assert.ok(b.l >= -701 && b.r <= 701 && b.t >= -301 && b.b <= (b.at === 0.4 && b.name.includes("10:24") ? 340 : 301), `${b.name} ${JSON.stringify(b)}`)
  for (const [i, a] of B.entries()) for (const b of B.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t + 1 || b.b <= a.t + 1, `"${a.name}" is on "${b.name}"`)
})

test("the card is there from its first word, and a row that is spoken about waits for its word", () => {
  const B = lay(facts(), { rows: ["owner", "last"] }).filter((o) => o.T).map(box), at = (name) => B.find((b) => b.name === name).at
  assert.equal(at("Show prices with tax"), 0)
  assert.equal(at("Last move"), 1)
  assert.ok(at("Checklist") < 1)
})
