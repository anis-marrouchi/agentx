// The orb rides out a restart (#2731): the retry rules in src/orb-retry.ts.
// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import retry from "../dist/orb-retry.js"

const { awayKind, awayNote, backoffMs, errorCode, gaveUpNote, retryChoice, untilBack, BACK_CAP_MS, BACK_MAX_GAP_MS } = retry

const fetchFailed = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) })

test("the wait between tries grows, then stays at 15 s; the cap is 5 minutes", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(backoffMs), [2_000, 4_000, 8_000, 15_000, 15_000, 15_000])
  assert.equal(BACK_MAX_GAP_MS, 15_000)
  assert.equal(BACK_CAP_MS, 5 * 60_000)
})

test("errorCode reads Node's fetch failure, a timeout and a stop", () => {
  assert.equal(errorCode(fetchFailed("ECONNREFUSED")), "ECONNREFUSED")
  assert.equal(errorCode(fetchFailed("ECONNRESET")), "ECONNRESET")
  assert.equal(errorCode(Object.assign(new Error("t"), { name: "TimeoutError" })), "TIMEOUT")
  assert.equal(errorCode(Object.assign(new Error("a"), { name: "AbortError" })), "ABORT")
  assert.equal(errorCode(new Error("plain")), "UNKNOWN")
  assert.equal(errorCode(null), "UNKNOWN")
})

test("awayKind: a refused connection never reached AgentX; a reset may have", () => {
  assert.equal(awayKind({ status: 0, code: "ECONNREFUSED" }), "never-reached")
  assert.equal(awayKind({ status: 0, code: "ECONNRESET" }), "unsure")
  assert.equal(awayKind({ status: 0, code: "UND_ERR_SOCKET" }), "unsure")
  assert.equal(awayKind({ status: 0, code: "TIMEOUT" }), null, "slow is not away")
  assert.equal(awayKind({ status: 0, code: "ABORT" }), null)
})

test("awayKind: the daemon's drain and the upgrade line are a restart; other 503s are not", () => {
  assert.equal(awayKind({ status: 503, body: { error: "daemon is restarting; retry shortly" } }), "restarting")
  assert.equal(awayKind({ status: 503, body: { error: "AgentX is upgrading, back in about 3 minutes.", notice: true, restarting: true } }), "restarting")
  assert.equal(awayKind({ status: 503, body: {} }), "restarting", "a bare 503")
  assert.equal(awayKind({ status: 503, body: { error: "the assistant needs SQLite" } }), null)
  assert.equal(awayKind({ status: 500, body: { error: "boom" } }), null)
  assert.equal(awayKind({ status: 401, body: {} }), null)
})

test("awayKind: the dashboard's 502 says with `code` whether its node was reached", () => {
  assert.equal(awayKind({ status: 502, body: { error: "could not reach the node", code: "ECONNREFUSED" } }), "never-reached")
  assert.equal(awayKind({ status: 502, body: { error: "could not reach the node", code: "ECONNRESET" } }), "unsure")
  assert.equal(awayKind({ status: 502, body: { error: "could not reach the node" } }), "unsure", "an older dashboard: no code")
  assert.equal(awayKind({ status: 502, body: { error: "That machine refused this dashboard's token." } }), null)
})

test("retryChoice: never twice unless it cannot have been taken, does no harm, or was checked", () => {
  const refused = { status: 0, code: "ECONNREFUSED" }
  const reset = { status: 0, code: "ECONNRESET" }
  const draining = { status: 503, body: { error: "daemon is restarting; retry shortly" } }
  assert.equal(retryChoice(refused, { idempotent: false }), "resend")
  assert.equal(retryChoice(draining, { idempotent: false }), "resend")
  assert.equal(retryChoice(reset, { idempotent: false }), "stop", "may have been taken: not sent twice")
  assert.equal(retryChoice(reset, { idempotent: false, canCheck: true }), "check")
  assert.equal(retryChoice(reset, { idempotent: true }), "resend", "a read or a transcription is safe twice")
  assert.equal(retryChoice({ status: 400, body: { error: "message required" } }, { idempotent: true }), "stop")
  assert.equal(retryChoice({ status: 0, code: "TIMEOUT" }, { idempotent: true }), "stop")
})

test("the pill line is calm and says the question is kept; the upgrade line keeps its time", () => {
  const n = awayNote({ status: 0, code: "ECONNREFUSED" })
  assert.equal(n.title, "AgentX is restarting")
  assert.equal(n.tone, "notice")
  assert.match(n.text, /kept/)
  assert.match(awayNote({ status: 0, code: "ECONNREFUSED" }, "call").text, /call stays on/)
  assert.match(awayNote({ status: 0, code: "ECONNREFUSED" }, "answer").text, /was sent/)
  const up = awayNote({ status: 503, body: { error: "AgentX is upgrading, back in about 3 minutes.", notice: true } })
  assert.equal(up.title, "AgentX is upgrading")
  assert.match(up.text, /^AgentX is upgrading, back in about 3 minutes\. Your question is kept/)
  assert.equal(gaveUpNote().tone, "error")
  assert.match(gaveUpNote().text, /not sent/)
  assert.match(gaveUpNote("call").text, /call is still on/)
  assert.equal(gaveUpNote("answer").tone, "notice", "already sent: the answer lands in the Hub")
})

/** A clock that moves only when the loop sleeps. */
function clock() {
  let t = 0
  const waits = []
  return { now: () => t, sleep: async (ms) => { waits.push(ms); t += ms }, waits }
}
const away = (f) => Object.assign(new Error("away"), { f })
const failureOf = (err) => err?.f ?? null

test("untilBack sends again after a refused connection and a drain, then gives the answer", async () => {
  const c = clock()
  const fails = [away({ status: 0, code: "ECONNREFUSED" }), away({ status: 503, body: { restarting: true, error: "x" } })]
  let sends = 0
  const told = []
  const r = await untilBack(async () => { sends++; if (fails.length) throw fails.shift(); return "answer" }, {
    failureOf, idempotent: false, live: () => true, onAway: (f, waited) => told.push([f.status, waited]), sleep: c.sleep, now: c.now,
  })
  assert.deepEqual(r, { kind: "ok", value: "answer" })
  assert.equal(sends, 3)
  assert.deepEqual(c.waits, [2_000, 4_000])
  assert.deepEqual(told, [[0, 0], [503, 2_000]])
})

test("untilBack does not send an unsure request twice without a check", async () => {
  let sends = 0
  const err = away({ status: 0, code: "ECONNRESET" })
  await assert.rejects(untilBack(async () => { sends++; throw err }, { failureOf, idempotent: false, live: () => true, onAway() {}, sleep: async () => {} }), (e) => e === err)
  assert.equal(sends, 1)
})

test("untilBack checks an unsure send once AgentX answers: taken means no resend", async () => {
  let sends = 0
  let checks = 0
  const r = await untilBack(async () => { sends++; throw away({ status: 502, body: { error: "could not reach the node" } }) }, {
    failureOf, idempotent: false, live: () => true, onAway() {}, sleep: async () => {},
    // The first check finds AgentX still away; the second finds the message.
    taken: async () => { if (++checks === 1) throw away({ status: 0, code: "ECONNREFUSED" }); return true },
  })
  assert.deepEqual(r, { kind: "taken" })
  assert.equal(sends, 1, "sent once only")
  assert.equal(checks, 2)
})

test("untilBack resends an unsure request once the check says it was not taken", async () => {
  let sends = 0
  const r = await untilBack(async () => { if (++sends === 1) throw away({ status: 0, code: "ECONNRESET" }); return "ok" }, {
    failureOf, idempotent: false, live: () => true, onAway() {}, sleep: async () => {}, taken: async () => false,
  })
  assert.deepEqual(r, { kind: "ok", value: "ok" })
  assert.equal(sends, 2)
})

test("untilBack gives up after the cap, stops when the turn ends, and throws a real error at once", async () => {
  const c = clock()
  const gone = away({ status: 0, code: "ECONNREFUSED" })
  const r = await untilBack(async () => { throw gone }, { failureOf, idempotent: false, live: () => true, onAway() {}, sleep: c.sleep, now: c.now })
  assert.equal(r.kind, "gave-up")
  assert.equal(r.err, gone)
  assert.ok(c.now() >= BACK_CAP_MS && c.now() < BACK_CAP_MS + BACK_MAX_GAP_MS)
  let live = true
  const dropped = await untilBack(async () => { throw gone }, { failureOf, idempotent: false, live: () => live, onAway() {}, sleep: async () => { live = false } })
  assert.deepEqual(dropped, { kind: "dropped" }, "the person tapped stop while it waited")
  const real = new Error("bad request")
  await assert.rejects(untilBack(async () => { throw real }, { failureOf, idempotent: true, live: () => true, onAway() {} }), (e) => e === real)
})
