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

const change = (over = {}) => ({ what: "change", forge: "github", project: "acme/shop", number: 14, title: "Prices with tax", url: "https://github.com/acme/shop/pull/14", state: "open", files: 3, added: 40, removed: 9, checks: { passed: 4, failed: 0, running: 1 }, blocks: { why: "review", by: "sam" }, read: READ, ...over })

const tested = (over = {}) => ({ what: "test", forge: "gitlab", project: "acme/shop", number: 15, title: "Basket, prices with tax", url: "https://git.example.com/acme/shop/-/issues/15", result: "passed", done: 4, steps: 5, tested: { at: READ - 2 * HOUR, by: "sam" }, owners: ["robin"], proves: { number: 12, title: "Show prices with tax" }, read: READ, ...over })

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
  assert.deepEqual([c.rows.owner[1], c.rows.progress[1], c.share, c.state, c.mark, c.rows.last[1]], ["No one yet", "No checklist", null, "Closed", "tick", "Changed · now"])
  assert.equal(cardFacts(facts({ owners: ["a", "b", "c", "d"] }), "en").rows.owner[1], "a, b and 2 more")
  assert.equal(cardFacts(facts(), "fr").rows.progress[1], "2 sur 3 faits")
  assert.match(cardFacts(facts(), "ar").rows.progress[1], /أُنجز/)
  assert.equal(ago(3 * 864e5, "en"), "3 days ago")
})

test("the words of a pull or merge request", () => {
  const c = cardFacts(change(), "en")
  assert.deepEqual(c.rows, { changes: ["Changes", "3 files · lines: 40 added, 9 removed"], checks: ["Checks", "4 of 5 passed"], blocks: ["Blocked by", "A review · sam"] })
  assert.deepEqual([c.place, c.bar, c.share, c.mark], ["GitHub · acme/shop · Pull request 14", "checks", 0.8, "ring"])
  const lab = cardFacts(change({ forge: "gitlab", files: 1000, over: true, added: undefined, removed: undefined, checks: { passed: 3, failed: 2, running: 0 } }), "en")
  assert.deepEqual([lab.place, lab.rows.changes[1], lab.rows.checks[1], lab.share], ["GitLab · acme/shop · Merge request 14", "Over 1000 files", "2 of 5 failed", null])
  assert.deepEqual([null, { passed: 0, failed: 0, running: 0 }].map((checks) => cardFacts(change({ checks }), "en").rows.checks[1]), ["Not known", "None has run"])
  const ended = (state, by) => { const e = cardFacts(change({ state, ended: { at: READ - 2 * HOUR, by } }), "en"); return [e.mark, ...e.rows.blocks] }
  assert.deepEqual([ended("merged", "sam"), ended("closed")], [["tick", "Merged", "sam · 2 hours ago"], ["cross", "Closed", "2 hours ago"]])
  assert.deepEqual([cardFacts(change(), "ar").state, cardFacts(facts(), "ar").state], ["مفتوح", "مفتوحة"])
  for (const lang of ["fr", "ar"]) for (const why of ["none", "draft", "conflicts", "behind", "changes", "failed", "running", "review", "threads", "rules", "unknown"]) assert.ok(cardFacts(change({ blocks: { why } }), lang).rows.blocks[1])
})

test("the words of a test", () => {
  const c = cardFacts(tested(), "en")
  assert.deepEqual(c.rows, { steps: ["Steps", "4 of 5 done"], tester: ["Tested by", "sam · 2 hours ago"], proves: ["Proves", "#12 · Show prices with tax"] })
  assert.deepEqual([c.place, c.state, c.mark, c.bar, c.share], ["GitLab · acme/shop · Test 15", "Passed", "tick", "steps", 0.8])
  const of = (over) => { const t = cardFacts(tested(over), "en"); return [t.state, t.mark, t.rows.steps[1], t.rows.tester[1], t.rows.proves[1]] }
  assert.deepEqual(of({ result: "none", done: 0, tested: undefined, proves: { number: 12 } }), ["No result yet", "ring", "5 steps", "No one yet · given to robin", "#12"])
  assert.deepEqual(of({ result: "failed", done: 0, steps: 0, tested: undefined, proves: undefined }), ["Failed", "cross", "None written", "Not known", "No issue named"])
  assert.equal(of({ result: "none", owners: [] })[3], "No one yet")
  assert.equal(of({ proves: { number: 12, title: "x".repeat(90) } })[4].length, 50)
  for (const lang of ["fr", "ar"]) for (const result of ["passed", "failed", "none"]) assert.ok(cardFacts(tested({ result }), lang).state)
})

test("a row of the other kind of card is refused", () => {
  assert.throws(() => lay(change(), { rows: ["owner"] }))
  assert.throws(() => lay(facts(), { rows: ["checks"] }))
  assert.ok(lay(change(), { rows: ["title", "blocks"] }).length)
})

test("a card nobody filled in, or with a wrong fact, is refused", () => {
  for (const bad of [undefined, {}, facts({ what: "song" }), facts({ url: "javascript:alert(1)" }), facts({ title: " " }), facts({ done: 4 }), facts({ total: 2.5 }), facts({ read: undefined }), facts({ moved: null }), change({ state: "odd" }), change({ blocks: { why: "toString" } }), change({ checks: { passed: -1, failed: 0, running: 0 } }), change({ files: "3" }), tested({ result: "maybe" }), tested({ done: 6 }), tested({ proves: { number: "12" } })]) assert.throws(() => cardFacts(bad, "en"))
})

for (const rtl of [false, true]) test(`a long card stays inside the window with nothing on top of anything${rtl ? ", from the right" : ""}`, () => {
  const long = facts({ title: "Show the price with tax on every page of the shop and in the basket, for people who buy as a company and", project: "a-long-group-name/with-a-long-project-name", owners: ["a-person-with-a-long-name", "another-person-with-one"], done: 12, total: 14 })
  const wide = change({ title: long.title, project: long.project, files: 1234, added: 123456, removed: 98765, checks: { passed: 120, failed: 0, running: 3 }, blocks: { why: "behind", by: "a-person-with-a-long-name" } })
  const proof = tested({ title: long.title, project: long.project, done: 12, steps: 16, tested: { at: READ - 3 * 864e5, by: "a-person-with-a-long-name" }, proves: { number: 12345, title: long.title } })
  const waits = tested({ title: long.title, project: long.project, result: "none", tested: undefined, owners: long.owners })
  const work = list({ project: long.project, items: [1, 2, 3].map((n) => ({ ref: `a-long-project-name#1234${n}`, title: long.title, by: long.owners[0] })), working: 100, over: true, waits: { blocked: 100, hold: 145, review: 143 }, waitsOver: true })
  for (const card of [long, wide, proof, waits, work]) {
  const B = lay(card, { rows: ["title"], rtl, lang: rtl ? "ar" : "en" }).filter((o) => o.T).map(box)
  // the line with the source stands under every drawing, lower than the drawing itself
  for (const b of B) assert.ok(b.l >= -701 && b.r <= 701 && b.t >= -301 && b.b <= (b.at === 0.4 && b.name.includes("10:24") ? 340 : 301), `${b.name} ${JSON.stringify(b)}`)
  for (const [i, a] of B.entries()) for (const b of B.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t + 1 || b.b <= a.t + 1, `"${a.name}" is on "${b.name}"`)
  }
})

test("the card is there from its first word, and a row that is spoken about waits for its word", () => {
  const B = lay(facts(), { rows: ["owner", "last"] }).filter((o) => o.T).map(box), at = (name) => B.find((b) => b.name === name).at
  assert.equal(at("Show prices with tax"), 0)
  assert.equal(at("Last move"), 1)
  assert.ok(at("Checklist") < 1)
})

const list = (over = {}) => ({ what: "list", forge: "gitlab", project: "acme/shop", url: "https://git.example.com/acme/shop", of: "issues", working: 4, items: [{ ref: "#2", title: "Prices with tax", by: "Robin" }, { ref: "#3", title: "New basket" }], waits: { blocked: 1, hold: 2, review: 0 }, read: READ, ...over })
const listWords = (c, lang = "en") => { const f = cardFacts(c, lang); return [f.title, f.rows.waits[1]] }

test("a list says how many are in work, whose they are, and apart from them what waits", () => {
  assert.deepEqual(listWords(list()), ["4 issues being worked on now", "3 · 1 blocked, 2 on hold"])
  assert.deepEqual(cardFacts(list(), "en").work, [["Robin", "#2 · Prices with tax"], ["No one yet", "#3 · New basket"]])
  assert.deepEqual(listWords(list({ of: "requests", working: 1, forge: "github", waits: { blocked: 0, hold: 0, review: 0 } })), ["1 open pull request", "Nothing"])
  assert.equal(listWords(list({ of: "requests", working: 100, over: true }))[0], "100+ open merge requests")
  assert.equal(listWords(list({ of: "requests", working: 0, items: [] }))[0], "Nothing is being worked on now")
  assert.deepEqual(listWords(list(), "fr"), ["4 tickets en cours", "3 · 1 bloqué, 2 en pause"])
  for (const bad of [{ of: "songs" }, { items: null }, { working: -1 }, { waits: {} }, { url: "javascript:alert(1)" }]) assert.throws(() => cardFacts(list(bad), "en"))
  const B = lay(list(), { rows: ["title", "work", "waits"] }).filter((o) => o.T).map(box), at = (name) => B.find((b) => b.name === name).at
  assert.ok(at("4 issues being worked on now") < at("Robin") && at("Robin") < at("No one yet") && at("No one yet") < at("Waiting"))
})
