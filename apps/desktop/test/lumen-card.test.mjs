// What stands on a card: its front, its back, the rows one level down, and how an agent opens and turns it (#3982, #4012).
import { test } from "node:test"
import assert from "node:assert/strict"
import { ago, cardFacts } from "../resources/lumen/card-data.mjs"
import { drawing } from "../resources/lumen/drawing.mjs"
import { chosen, partNamed, partsOf, partWords } from "../resources/lumen/parts.mjs"

const HOUR = 36e5, READ = 1e12
const facts = (over = {}) => ({ what: "issue", forge: "github", project: "acme/shop", number: 12, title: "Show prices with tax", url: "https://github.com/acme/shop/issues/12", state: "open", owners: ["robin"], done: 2, total: 3, moved: { at: READ - 2 * HOUR, by: "sam" }, read: READ, ...over })

const change = (over = {}) => ({ what: "change", forge: "github", project: "acme/shop", number: 14, title: "Prices with tax", url: "https://github.com/acme/shop/pull/14", state: "open", files: 3, added: 40, removed: 9, checks: { passed: 4, failed: 0, running: 1 }, blocks: { why: "review", by: "sam" }, read: READ, ...over })

const tested = (over = {}) => ({ what: "test", forge: "gitlab", project: "acme/shop", number: 15, title: "Basket, prices with tax", url: "https://git.example.com/acme/shop/-/issues/15", result: "passed", done: 4, steps: 5, tested: { at: READ - 2 * HOUR, by: "sam" }, owners: ["robin"], proves: { number: 12, title: "Show prices with tax" }, read: READ, ...over })

const words = Array.from({ length: 6 }, (_, i) => ({ at: i }))
const lay = (card, { rows = ["title"], lang = "en", marks } = {}) => drawing({ kind: "card", ref: card.url, lang, card, marks, source: "github.com · 10:24", items: rows.map((row, at) => ({ row, at })) }, words, 0, 5)
const front = (c) => Object.fromEntries(c.front.map((r) => [r.row, [r.k, r.v]]))
const down = (c, row) => c.front.find((r) => r.id === row).kids?.map((r) => [r.k, r.v])

test("the words of a card, and the same ones for GitLab", () => {
  const c = cardFacts(facts(), "en")
  assert.deepEqual(front(c), { owner: ["Owner", "robin"], progress: ["Checklist", "2 of 3 done"], last: ["Last move", "Comment by sam · 2 hours ago"] })
  assert.equal(c.place, "GitHub · acme/shop · Issue #12")
  const lab = cardFacts(facts({ forge: "gitlab" }), "en")
  assert.deepEqual(lab.front, c.front)
  assert.equal(lab.place, "GitLab · acme/shop · Issue #12")
})

test("no owner, no checklist, many owners and a closed issue are said in plain words", () => {
  const c = cardFacts(facts({ owners: [], done: 0, total: 0, state: "closed", moved: { at: READ } }), "en")
  assert.deepEqual([front(c).owner[1], front(c).progress[1], c.state, c.mark, front(c).last[1]], ["No one yet", "No checklist", "Closed", "success", "Changed · now"])
  assert.equal(front(cardFacts(facts({ owners: ["a", "b", "c", "d"] }), "en")).owner[1], "a, b and 2 more")
  assert.equal(front(cardFacts(facts(), "fr")).progress[1], "2 sur 3 faits")
  assert.match(front(cardFacts(facts(), "ar")).progress[1], /أُنجز/)
  assert.equal(ago(3 * 864e5, "en"), "3 days ago")
})

test("the words of a pull or merge request", () => {
  const c = cardFacts(change(), "en")
  assert.deepEqual(front(c), { changes: ["Changes", "3 files · lines: 40 added, 9 removed"], checks: ["Checks", "4 of 5 passed"], blocks: ["Blocked by", "A review · sam"] })
  assert.deepEqual([c.place, c.mark], ["GitHub · acme/shop · Pull request #14", "open"])
  const lab = cardFacts(change({ forge: "gitlab", files: 1000, over: true, added: undefined, removed: undefined, checks: { passed: 3, failed: 2, running: 0 } }), "en")
  assert.deepEqual([lab.place, front(lab).changes[1], front(lab).checks[1]], ["GitLab · acme/shop · Merge request !14", "Over 1000 files", "2 of 5 failed"])
  assert.deepEqual([null, { passed: 0, failed: 0, running: 0 }].map((checks) => front(cardFacts(change({ checks }), "en")).checks[1]), ["Not known", "None has run"])
  const ended = (state, by) => { const e = cardFacts(change({ state, ended: { at: READ - 2 * HOUR, by } }), "en"); return [e.mark, ...front(e).blocks] }
  assert.deepEqual([ended("merged", "sam"), ended("closed")], [["merged", "Merged", "sam · 2 hours ago"], ["closed", "Closed", "2 hours ago"]])
  assert.deepEqual([cardFacts(change(), "ar").state, cardFacts(facts(), "ar").state], ["مفتوح", "مفتوحة"])
  for (const lang of ["fr", "ar"]) for (const why of ["none", "draft", "conflicts", "behind", "changes", "failed", "running", "review", "threads", "rules", "unknown"]) assert.ok(front(cardFacts(change({ blocks: { why } }), lang)).blocks[1])
})

test("the words of a test", () => {
  const c = cardFacts(tested(), "en")
  assert.deepEqual(front(c), { steps: ["Steps", "4 of 5 done"], tester: ["Tested by", "sam · 2 hours ago"], proves: ["Proves", "#12 · Show prices with tax"] })
  assert.deepEqual([c.place, c.state, c.mark], ["GitLab · acme/shop · Test #15", "Passed", "success"])
  const of = (over) => { const t = cardFacts(tested(over), "en"); return [t.state, t.mark, front(t).steps[1], front(t).tester[1], front(t).proves[1]] }
  assert.deepEqual(of({ result: "none", done: 0, tested: undefined, proves: { number: 12 } }), ["No result yet", "open", "5 steps", "No one yet · given to robin", "#12"])
  assert.deepEqual(of({ result: "failed", done: 0, steps: 0, tested: undefined, proves: undefined }), ["Failed", "failure", "None written", "Not known", "No issue named"])
  assert.equal(of({ result: "none", owners: [] })[3], "No one yet")
  for (const lang of ["fr", "ar"]) for (const result of ["passed", "failed", "none"]) assert.ok(cardFacts(tested({ result }), lang).state)
})

test("a row of the other kind of card is refused", () => {
  assert.throws(() => lay(change(), { rows: ["owner"] }))
  assert.throws(() => lay(facts(), { rows: ["checks"] }))
  assert.ok(lay(change(), { rows: ["title", "blocks"] }).items.length)
})

test("a card nobody filled in, or with a wrong fact, is refused", () => {
  for (const bad of [undefined, {}, facts({ what: "song" }), facts({ url: "javascript:alert(1)" }), facts({ title: " " }), facts({ done: 4 }), facts({ total: 2.5 }), facts({ read: undefined }), facts({ moved: null }), change({ state: "odd" }), change({ blocks: { why: "toString" } }), change({ checks: { passed: -1, failed: 0, running: 0 } }), change({ files: "3" }), tested({ result: "maybe" }), tested({ done: 6 }), tested({ proves: { number: "12" } })]) assert.throws(() => cardFacts(bad, "en"))
})

test("a row opens into what is behind it, failed checks come first, and the back has the facts", () => {
  const c = cardFacts(change({ checks: { passed: 3, failed: 2, running: 0 } }), "en")
  assert.deepEqual(c.front.map((r) => r.row), ["checks", "changes", "blocks"])
  assert.deepEqual([down(c, "checks"), down(c, "changes"), down(c, "blocks")], [[["Failed", "2"], ["Passed", "3"]], [["Files", "3"], ["Lines added", "+40"], ["Lines removed", "−9"]], undefined])
  assert.deepEqual(c.back.map((r) => [r.k, r.v]), [["Project", "acme/shop"], ["Kind", "Pull request"], ["Number", "#14"], ["Site", "GitHub"]])
  assert.equal(down(cardFacts(change({ checks: null, added: undefined }), "en"), "checks"), undefined, "what is not known does not open")
  assert.deepEqual(down(cardFacts(facts({ owners: ["a", "b", "c"] }), "en"), "owner").map(([n]) => n), ["a", "b", "c"])
  for (const lang of ["en", "fr", "ar"]) for (const card of [facts(), change(), tested(), list()]) {
    const ids = partsOf(lay(card, { lang })).map((p) => p.id), { say } = cardFacts(card, lang)
    assert.equal(new Set(ids).size, ids.length, "every id once")
    assert.ok(["more", "ask", "turn", "up", "back"].every((k) => say[k]))
  }
})

test("an agent opens a row and turns the card over, and a mark that names nothing is left out", () => {
  const d = lay(change(), { marks: [{ open: "checks", at: 1 }, { open: "Checks > Passed", at: 2 }, { turn: "back", at: 3 }, { turn: "round", at: 3 }, { open: "songs", at: 3 }, { point: "Site", at: 4 }] })
  assert.deepEqual(d.marks.map((m) => [m.how, m.ids, m.side, m.at]), [["open", ["checks"], undefined, 1], ["open", ["checks.1"], undefined, 2], ["turn", [], "back", 3], ["point", ["back.3"], undefined, 4]])
  const bars = drawing({ kind: "bars", example: true, marks: [{ turn: "back", at: 1 }, { open: "Bus", at: 1 }], items: [{ t: "Bus", v: 1, at: 0 }, { t: "Bike", v: 2, at: 1 }] }, words, 0, 5)
  assert.equal(bars.marks, undefined, "only a card opens and turns")
})

test("the agent hears which row was asked about, and where it stands", () => {
  const d = lay(change())
  assert.match(partWords(d, chosen(d, [{ id: "checks.1" }])), /touched this part of the drawing: "Passed": 4 \(in Checks\)\./)
  assert.equal(partNamed(d, "checks").id, "checks")
})

const list = (over = {}) => ({ what: "list", forge: "gitlab", project: "acme/shop", url: "https://git.example.com/acme/shop", of: "issues", working: 4, items: [{ ref: "#2", title: "Prices with tax", by: "Robin" }, { ref: "#3", title: "New basket" }], waits: { blocked: 1, hold: 2, review: 0 }, read: READ, ...over })
const listWords = (c, lang = "en") => { const f = cardFacts(c, lang); return [f.title, front(f).waits[1]] }

test("a list says how many are in work, whose they are, and apart from them what waits", () => {
  assert.deepEqual(listWords(list()), ["4 issues being worked on now", "3 · 1 blocked, 2 on hold"])
  assert.deepEqual(cardFacts(list(), "en").front.slice(0, 2).map((r) => [r.v, r.k]), [["Robin", "#2 · Prices with tax"], ["No one yet", "#3 · New basket"]])
  assert.deepEqual([down(cardFacts(list(), "en"), "waits"), down(cardFacts(list(), "en"), "work0")], [[["Blocked", "1"], ["On hold", "2"]], [["Title", "Prices with tax"], ["Number", "#2"], ["Owner", "Robin"]]])
  assert.deepEqual(listWords(list({ of: "requests", working: 1, forge: "github", waits: { blocked: 0, hold: 0, review: 0 } })), ["1 open pull request", "Nothing"])
  assert.equal(listWords(list({ of: "requests", working: 100, over: true }))[0], "100+ open merge requests")
  assert.equal(listWords(list({ of: "requests", working: 0, items: [] }))[0], "Nothing is being worked on now")
  assert.deepEqual(listWords(list(), "fr"), ["4 tickets en cours", "3 · 1 bloqué, 2 en pause"])
  for (const bad of [{ of: "songs" }, { items: null }, { working: -1 }, { waits: {} }, { url: "javascript:alert(1)" }]) assert.throws(() => cardFacts(list(bad), "en"))
})
