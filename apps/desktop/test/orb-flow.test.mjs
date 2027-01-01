// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import flow from "../dist/orb-flow.js"

const { orbTextAlwaysOf, mdSpans, mdPlain, withSpans, livePass, phrasesOf, readMs, readingOf, readingMs, newestPhrase, pageTokenOf, pickAgent, answerOf, askedOf, RECAP_MAX, LIVE_WORDS_CAP_MS, LIVE_WORDS_EVERY_MS, PHRASE_MAX, PHRASE_FLOOR_MS, PHRASE_FADE_MS, READ_WPM } = flow

test("C11: one rolling pass at a time, not too often, none past the 30 s cap", () => {
  assert.equal(LIVE_WORDS_CAP_MS, 30_000)
  assert.equal(livePass({ busy: false, recordedMs: 5_000, sinceLastMs: LIVE_WORDS_EVERY_MS }), "pass")
  assert.equal(livePass({ busy: true, recordedMs: 5_000, sinceLastMs: 10_000 }), "skip", "the last pass still runs")
  assert.equal(livePass({ busy: false, recordedMs: 5_000, sinceLastMs: 1_000 }), "skip", "too soon")
  assert.equal(livePass({ busy: false, recordedMs: 30_001, sinceLastMs: 10_000 }), "meter", "past the cap: the meter only")
})

test("C11: the orb page uses the same numbers as the rules", async () => {
  const { readFile } = await import("node:fs/promises")
  const page = await readFile(new URL("../resources/orb/orb.js", import.meta.url), "utf8")
  assert.match(page, new RegExp(`CAP_MS = ${LIVE_WORDS_CAP_MS}\\b`))
  assert.match(page, new RegExp(`EVERY_MS = ${LIVE_WORDS_EVERY_MS}\\b`))
})

const words = (t) => t.split(" ").filter(Boolean)
const long = "AgentX is restarting for an upgrade to version 0.319.0, which takes about three minutes; your message is kept. " +
  "When it is back, the agent reads it and answers here, in this same conversation, and you can also read it in the Hub. " +
  "Nothing else is needed from you. " +
  Array.from({ length: 70 }, (_, i) => `word${i}`).join(" ") + "."

test("#2597: the whole text comes back as phrases, nothing left out, nothing cut with …", () => {
  const ps = phrasesOf(long)
  assert.ok(ps.length > 3)
  assert.deepEqual(words(ps.join(" ")), words(long), "every word, in order, once")
  for (const p of ps) {
    assert.ok(p.length <= PHRASE_MAX, `fits the pill: ${p}`)
    assert.ok(!p.startsWith("…") && !p.endsWith("…"), "no … added")
  }
  assert.equal(ps.at(-1).endsWith("word69."), true)
})

test("#2597: phrases break at sentences, then clauses, then whole words", () => {
  assert.deepEqual(phrasesOf("  Done.  "), ["Done."])
  assert.deepEqual(phrasesOf(""), [])
  const two = "The first sentence is long enough to stand. The second one is long enough as well!"
  assert.deepEqual(phrasesOf(two), ["The first sentence is long enough to stand.", "The second one is long enough as well!"])
  const clauses = "This sentence goes on for a while about the machine and its disk, then it talks about the room the run needs; then the queue."
  const ps = phrasesOf(clauses, 70)
  assert.ok(ps[0].endsWith("disk,"), ps[0])
  assert.ok(ps.every((p) => p.length <= 70))
  const link = "See https://github.com/anis-marrouchi/agentx/issues/2597#issuecomment-1234567890-and-a-very-long-anchor-name-here"
  assert.deepEqual(words(phrasesOf(link, 40).join(" ")), words(link), "a long link stays whole")
})

test("#2597: a very short piece joins its neighbour, so the pill never flashes one word", () => {
  assert.deepEqual(phrasesOf("Okay. The agent is on it now and will answer soon."), ["Okay. The agent is on it now and will answer soon."])
})

test("#2597: each phrase stays for its words at reading speed, never under the floor", () => {
  assert.ok(READ_WPM >= 200 && READ_WPM <= 240)
  assert.equal(readMs("Done."), PHRASE_FLOOR_MS)
  const twenty = Array.from({ length: 20 }, () => "word").join(" ")
  assert.equal(readMs(twenty), Math.round((20 * 60_000) / READ_WPM))
  const r = readingOf(long)
  assert.deepEqual(r.map((p) => p.text), phrasesOf(long))
  assert.equal(readingMs(r), r.reduce((s, p) => s + p.ms, 0) + (r.length - 1) * PHRASE_FADE_MS)
  assert.equal(readingMs([]), 0)
})

test("#2597: live words show the newest phrase, whole, with no … in front", () => {
  assert.equal(newestPhrase("hello there"), "hello there")
  const n = newestPhrase(long)
  assert.ok(n.endsWith("word69.") && !n.startsWith("…"))
  assert.equal(newestPhrase(""), "")
})

test("#2597: the orb page fades with the same number as the rules", async () => {
  const { readFile } = await import("node:fs/promises")
  const page = await readFile(new URL("../resources/orb/orb.js", import.meta.url), "utf8")
  assert.match(page, new RegExp(`FADE_MS = ${PHRASE_FADE_MS}\\b`))
  const css = await readFile(new URL("../resources/orb/orb.css", import.meta.url), "utf8")
  assert.match(css, new RegExp(`transition: opacity ${PHRASE_FADE_MS}ms`))
  for (const m of css.matchAll(/\n([^\n{]*)\{[^}]*line-clamp/g)) assert.doesNotMatch(m[1], /pill-text|pill-asked|pill-hint/, "no clamp cuts the pill text")
})

test("the page token is read from window.AX_LOCAL_TOKEN, nothing else", () => {
  assert.equal(pageTokenOf('<script>window.AX_LOCAL_TOKEN = "abc\\"d";</script>'), 'abc"d')
  assert.equal(pageTokenOf("<html>no token</html>"), "")
  assert.equal(pageTokenOf("window.AX_LOCAL_TOKEN = 42"), "")
})

test("the orb talks to the chosen agent, or the node's first when it is gone", () => {
  const list = [{ id: "secretary", name: "Secretary" }, { id: "coder", name: "Coder" }, { name: "only-name" }, {}]
  assert.deepEqual(pickAgent(list, "coder"), { id: "coder", name: "Coder" })
  assert.deepEqual(pickAgent(list, "gone"), { id: "secretary", name: "Secretary" })
  assert.deepEqual(pickAgent(list, ""), { id: "secretary", name: "Secretary" })
  assert.deepEqual(pickAgent(list, "", "coder"), { id: "coder", name: "Coder" }, "the node's default agent")
  assert.deepEqual(pickAgent(list, "only-name"), { id: "only-name", name: "only-name" })
  assert.equal(pickAgent([], ""), null)
})

test("the answer is read only after the orb's own message", () => {
  const old = [{ role: "user", content: "hi" }, { role: "assistant", status: "done", content: "old answer" }]
  // The orb sent its message as the third one.
  assert.deepEqual(answerOf([...old, { role: "user", content: "now" }], 3), { kind: "working", partial: "" })
  assert.deepEqual(answerOf([...old, { role: "user" }, { role: "assistant", status: "pending", content: "Look" }], 3), { kind: "working", partial: "Look" })
  assert.deepEqual(answerOf([...old, { role: "user" }, { role: "assistant", status: "done", content: "New" }], 3), { kind: "done", text: "New" })
  assert.equal(answerOf([...old, { role: "user" }, { role: "assistant", status: "error", content: "boom" }], 3).kind, "failed")
  assert.equal(answerOf([...old, { role: "user" }, { role: "assistant", status: "done", content: "" }], 3).kind, "failed")
})

test("#2838: a pending turn carries what the agent is doing; notice and partial text stay", () => {
  const pending = (m) => answerOf([{ role: "user" }, { role: "assistant", status: "pending", content: "", ...m }], 0)
  assert.deepEqual(pending({ doing: "Searching the web" }), { kind: "working", partial: "", doing: "Searching the web" })
  assert.deepEqual(pending({ doing: "Reading a file", notice: "Waiting for room" }), { kind: "working", partial: "", notice: "Waiting for room", doing: "Reading a file" })
  assert.deepEqual(pending({ doing: "Reading a file", content: "Look" }), { kind: "working", partial: "Look", doing: "Reading a file" })
  // A finished row never reads as working, whatever it carried.
  assert.deepEqual(answerOf([{ role: "assistant", status: "done", content: "Done.", doing: "x" }], 0), { kind: "done", text: "Done." })
})

test("C11/S2: one speech-to-text pass at a time; a rolling one is dropped, the final one waits", async () => {
  const { oneAtATime } = flow
  const stt = oneAtATime()
  let release
  const order = []
  const rolling = stt.tryRun(() => new Promise((r) => (release = r)).then(() => order.push("rolling")))
  assert.ok(rolling)
  assert.equal(stt.busy(), true)
  assert.equal(stt.tryRun(async () => order.push("dropped")), undefined, "a second rolling pass is dropped")
  const final = stt.run(async () => order.push("final"))
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(order, [], "the final pass waits for the rolling one")
  release()
  await final
  assert.deepEqual(order, ["rolling", "final"])
  assert.equal(stt.busy(), false)
  await assert.rejects(stt.run(async () => { throw new Error("boom") }))
  assert.equal(stt.busy(), false, "a failed pass frees the gate")
  assert.ok(stt.tryRun(async () => 1))
})

// #2598: the server's plain lines reach the pill whole, calm apart from errors.
test("#2598: a pending row's notice and a queued answer read as calm notices", () => {
  const { answerOf: read } = flow
  const q = { role: "user", content: "hi" }
  assert.deepEqual(read([q, { role: "assistant", status: "pending", content: "", notice: "Not started yet: the machine is busy." }], 0),
    { kind: "working", partial: "", notice: "Not started yet: the machine is busy." })
  assert.deepEqual(read([q, { role: "assistant", status: "done", content: "I'm still working on your last request. Give me a moment.", notice: "I'm still working on your last request. Give me a moment." }], 0),
    { kind: "notice", text: "I'm still working on your last request. Give me a moment." })
  assert.deepEqual(read([q, { role: "assistant", status: "done", content: "Hello.", notice: null }], 0), { kind: "done", text: "Hello." })
  assert.equal(read([q, { role: "assistant", status: "error", content: "x" }], 0).kind, "failed")
})

test("#2598: a long failure reaches the pill whole, never head-chopped", () => {
  const long = "AgentX restarted before this could start. ".repeat(6).trim()
  const a = flow.answerOf([{ role: "assistant", status: "error", content: long }], 0)
  assert.equal(a.why, long)
})

test("#2598: dashboard failures are plain words, never a bare HTTP code", () => {
  const { failureNote } = flow
  const down = failureNote(0)
  assert.equal(down.tone, "error")
  assert.match(down.text, /try again/i)
  assert.equal(failureNote(401).title, "This app is not signed in")
  const up = failureNote(503, { error: "AgentX is upgrading, back in about 3 minutes. This message was not taken: send it again then.", notice: true })
  assert.deepEqual(up, { title: "AgentX is upgrading", text: "AgentX is upgrading, back in about 3 minutes. This message was not taken: send it again then.", tone: "notice" })
  const restart = failureNote(503, { error: "daemon is restarting; retry shortly" })
  assert.equal(restart.tone, "notice")
  assert.doesNotMatch(restart.text, /retry shortly/)
  const node = failureNote(502, { error: "could not reach the node", message: "ECONNREFUSED" })
  assert.equal(node.title, "The machine did not answer")
  assert.doesNotMatch(node.text, /ECONNREFUSED|HTTP/)
  assert.equal(failureNote(502, { error: "That machine refused this dashboard's token." }).text, "That machine refused this dashboard's token.")
  // Only a drain or restart is calm: a permanent 503 stays an error with its words.
  const perm = failureNote(503, { error: "assistant requires SQLite" })
  assert.deepEqual(perm, { title: "Not sent", text: "assistant requires SQLite", tone: "error" })
  assert.equal(failureNote(503, { error: "busy", restarting: true }).tone, "notice")
  // The dashboard's bare "HTTP 5xx" fallback never reaches the pill.
  for (const s of [500, 502, 503]) {
    const n = failureNote(s, { error: `HTTP ${s}` })
    assert.doesNotMatch(n.title + " " + n.text, /\bHTTP \d{3}\b/)
  }
  for (const s of [0, 400, 401, 404, 500, 502, 503]) assert.doesNotMatch(failureNote(s).text + failureNote(s).title, /^HTTP \d+$|\bHTTP \d{3}\b/)
})

test("#2597: with Reduce Motion, phrases change in place, without a fade or a blank gap", async () => {
  const { readFile } = await import("node:fs/promises")
  const css = await readFile(new URL("../resources/orb/orb.css", import.meta.url), "utf8")
  const m = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)
  assert.ok(m, "a reduced-motion block")
  const block = m[1]
  assert.match(block, /\.pill-text\s*\{\s*transition:\s*none;\s*\}/, "no fade between phrases")
  assert.match(block, /\.pill-text\.fading\s*\{\s*opacity:\s*1;\s*\}/, "the fading phrase stays visible: no blank gap")
  assert.doesNotMatch(block, /animation: (?!none)|transition: (?!none)/, "nothing else moves; the shape is there at once (orb-shape.test.mjs)")
})

test("the pill says when this Mac writes it down, slower, and never looks stuck (#2605 follow-up)", () => {
  const { writingNote, SLOW_STT_MS, FINAL_STT_LIMIT_MS, ROLLING_STT_LIMIT_MS } = flow
  assert.deepEqual(writingNote(null, 0), { text: "Writing it down…" })
  assert.deepEqual(writingNote("elevenlabs", 0), { text: "Writing it down…" })
  assert.equal(writingNote("mlx-whisper", 0).title, "Transcribing on this Mac, slower")
  assert.equal(writingNote("whisper", 0).title, "Transcribing on this Mac, slower")
  // Engine not known yet (or the cloud worked last time): a long wait says why.
  assert.equal(writingNote(null, SLOW_STT_MS).title, "Still writing it down…")
  assert.match(writingNote("elevenlabs", SLOW_STT_MS).text, /this Mac does it, slower/)
  // The local Whisper took ~56 s on a loaded Mac: the final pass outlasts it,
  // and gives up before the dashboard's 180 s.
  assert.ok(FINAL_STT_LIMIT_MS > 120_000 && FINAL_STT_LIMIT_MS < 180_000)
  assert.equal(ROLLING_STT_LIMIT_MS, 60_000)
})

// --- Markdown on the pill (#2722) ---

test("#2722: spans for bold, italics, code and http links; the marks are gone", () => {
  assert.deepEqual(mdSpans("Done: **Export** and *quoted* in `csv.ts`, see [the PR](https://example.com/pull/42)."), [
    { text: "Done: " }, { text: "Export", b: true }, { text: " and " }, { text: "quoted", i: true }, { text: " in " },
    { text: "csv.ts", code: true }, { text: ", see " }, { text: "the PR", link: "https://example.com/pull/42" }, { text: "." },
  ])
  assert.deepEqual(mdSpans("__bold__ _it_"), [{ text: "bold", b: true }, { text: " " }, { text: "it", i: true }])
  assert.deepEqual(mdSpans("***both*** done"), [{ text: "both", b: true, i: true }, { text: " done" }])
  assert.deepEqual(mdSpans("**bold *and it* end**"), [{ text: "bold ", b: true }, { text: "and it", b: true, i: true }, { text: " end", b: true }])
  assert.equal(mdPlain("***both*** done"), "both done")
})

test("#2722: what is not Markdown stays as it is", () => {
  assert.deepEqual(mdSpans("5 * 3 = 15, snake_case_name, a_b"), [{ text: "5 * 3 = 15, snake_case_name, a_b" }])
  assert.deepEqual(mdSpans("**never closed"), [{ text: "**never closed" }])
  assert.deepEqual(mdSpans("<script>alert(1)</script>"), [{ text: "<script>alert(1)</script>" }])
})

test("#2722: a link that is not http or https is its words only", () => {
  assert.deepEqual(mdSpans("[click](javascript:alert(1))"), [{ text: "click" }])
  assert.deepEqual(mdSpans("[wiki](https://e.com/a_(b))"), [{ text: "wiki", link: "https://e.com/a_(b)" }])
  assert.deepEqual(mdSpans("[mail](mailto:a@example.com)"), [{ text: "mail" }])
})

test("#2722: no stand-in character from the answer survives", () => {
  assert.equal(mdPlain("a\uE000\uE100b"), "ab")
})

test("#2722: headings, bullets and numbered items are their own phrases, without block marks", () => {
  const md = "## CSV export\n\n**Done so far:**\n\n- Added the **Export** button to the invoices table.\n- Wrote the CSV writer with quoted fields.\n\n1. Tests: 14 pass, 0 fail.\n\n```\nnpm test\n```"
  const ps = phrasesOf(md)
  for (const p of ps) assert.ok(!/^#|```/.test(p), p)
  assert.ok(ps.some((p) => p.includes("• Added the **Export** button")), ps.join(" | "))
  assert.ok(ps.some((p) => p.includes("1. Tests: 14 pass, 0 fail.")), ps.join(" | "))
  assert.deepEqual(phrasesOf("A line that wraps\nin the middle of a sentence."), ["A line that wraps in the middle of a sentence."])
  assert.deepEqual(phrasesOf("Steps:\n\n1. Added the Export button to the table.\n2. Wrote the CSV writer with quoted fields."), ["Steps: 1. Added the Export button to the table.", "2. Wrote the CSV writer with quoted fields."])
})

test("#2722: a phrase never shows half a mark: runs are closed and opened again", () => {
  const long = "**" + "This bold sentence keeps going, " + "and going on and on with more words, ".repeat(3) + "until it ends.**"
  const ps = phrasesOf(long, 60)
  assert.ok(ps.length > 1)
  for (const p of ps) {
    assert.ok(p.startsWith("**") && p.endsWith("**"), p)
    assert.ok(mdSpans(p).every((x) => x.b), "every word of every phrase is bold")
  }
  assert.equal(ps.map(mdPlain).join(" "), mdPlain(long))
})

test("#2722: a code span or a link is never cut, however long", () => {
  const md = "Run `npm run build --workspace apps/desktop --if-present` then open [the release notes page for this version](https://example.com/notes) now."
  for (const p of phrasesOf(md, 30)) {
    assert.equal((p.match(/`/g) || []).length % 2, 0, p)
    assert.ok(!/\[[^\]]*$/.test(p) && !/^[^\[]*\]\(/.test(p), p)
  }
})

test("#2722: reading time counts the words shown, not the marks", () => {
  assert.equal(readMs("**a** *b* `c` [d](https://example.com/x)"), readMs("a b c d"))
})

test("#2722: a view goes to the page with its text and phrases as spans", () => {
  const v = withSpans({ state: "speaking", title: "**Coder**", text: "**Hi**", phrases: [{ text: "*a*", ms: 1 }] })
  assert.equal(v.title, "**Coder**", "the title stays as it is")
  assert.deepEqual(v.spans, [{ text: "Hi", b: true }])
  assert.deepEqual(v.phrases, [{ text: "*a*", ms: 1, spans: [{ text: "a", i: true }] }])
  assert.deepEqual(withSpans({ state: "idle" }), { state: "idle" })
})

// --- What I asked (#2724 PR 2) ---

test("#2724: What I asked reads the orb's own question and its kept recap", () => {
  const old = [{ role: "user", content: "hi", recap: "hi" }, { role: "assistant", status: "done", content: "old answer" }]
  const words = "Look at the invoices table.\nTell me if the CSV export quotes every field."
  const now = [...old, { role: "user", content: words, recap: "Check the CSV export quotes every field" }, { role: "assistant", status: "done", content: "Yes." }]
  assert.deepEqual(askedOf(now, 2, words), { recap: "Check the CSV export quotes every field", words })
})

test("#2724: before the recap is made, a short request is its own and a long one shows its first line, clipped", () => {
  assert.deepEqual(askedOf([{ role: "user", content: "What is on today?" }], 0, ""), { recap: "What is on today?", words: "" })
  const words = "First line of it.\nAnd more below."
  assert.deepEqual(askedOf([{ role: "user", content: words }], 0, ""), { recap: "First line of it.", words })
  const one = "x ".repeat(60).trim()
  const a = askedOf([{ role: "user", content: one }], 0, "")
  assert.equal(a.recap.length, RECAP_MAX)
  assert.ok(a.recap.endsWith("…"))
  assert.equal(a.words, one)
})

test("#2724: the words the orb sent stand in when the read lacks the question; nothing asked, nothing shown", () => {
  assert.deepEqual(askedOf([], 0, "Hello there."), { recap: "Hello there.", words: "" })
  assert.equal(askedOf([], 0, "  "), null)
})

test("#2724: the orb keeps the daemon's recap length", async () => {
  const { readFile } = await import("node:fs/promises")
  const daemon = await readFile(new URL("../../../src/daemon/assistant-recap.ts", import.meta.url), "utf8")
  assert.equal(Number(/export const RECAP_MAX = (\d+)/.exec(daemon)[1]), RECAP_MAX)
})

test("#3576: orbTextAlwaysOf reads voice.orbTextAlways from the daemon's voice settings", () => {
  assert.equal(orbTextAlwaysOf({ general: { orbTextAlways: true } }), true)
  assert.equal(orbTextAlwaysOf({ general: { orbTextAlways: false } }), false)
  assert.equal(orbTextAlwaysOf({ general: {} }), null, "an older daemon: keep what the app had")
  assert.equal(orbTextAlwaysOf({ general: { orbTextAlways: "yes" } }), null)
  assert.equal(orbTextAlwaysOf(null), null)
})
