// Agent calls on the orb (#2523 item 0): the rules, as the Swift widget had them.
// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import flow from "../dist/orb-call-flow.js"

const { callAction, pollQuery, parseRinging, safeSoundName, ringFile, PHONE_RING, isHangUp, ringingTitle, CALL_POLL_MS } = flow

const call = (id) => ({ id, agentId: "secretary", reason: "the invoice is late" })

test("0a: the orb polls well inside the daemon's 10 s widget window", () => {
  assert.ok(CALL_POLL_MS <= 2_000)
})

test("0a/0d: a free orb rings the first call; a busy one leaves it waiting on the daemon", () => {
  assert.deepEqual(callAction(null, [call("c1"), call("c2")], true), { kind: "ring", call: call("c1") })
  assert.deepEqual(callAction(null, [call("c1")], false), { kind: "none" }, "busy: not now, offered again next poll")
  assert.deepEqual(callAction(null, [], true), { kind: "none" })
})

test("0c: the call ringing here stops once the daemon no longer lists it", () => {
  assert.deepEqual(callAction("c1", [call("c1")], false), { kind: "none" })
  assert.deepEqual(callAction("c1", [call("c2")], true), { kind: "stop" }, "declined, missed or answered elsewhere")
})

test("0d: each poll says busy and what it shows, as the widget did (#408)", () => {
  assert.equal(pollQuery(null, true), "?client=orb")
  assert.equal(pollQuery(null, false), "?client=orb&busy=1")
  assert.equal(pollQuery("call-1a2b", true), "?client=orb&busy=1&showing=call-1a2b")
  // #2726: a locked screen is said, as the Swift widget did.
  assert.equal(pollQuery(null, true, true), "?client=orb&locked=1")
  assert.equal(pollQuery(null, false, true), "?client=orb&busy=1&locked=1")
  // #2854: the seconds since the last input, for presence.
  assert.equal(pollQuery(null, true, false, 42.7), "?client=orb&idle=42")
  assert.equal(pollQuery(null, true, true, 0), "?client=orb&locked=1&idle=0")
  assert.equal(pollQuery(null, true, false, null), "?client=orb")
})

test("the ringing reply is checked before it is used", () => {
  assert.equal(parseRinging(null), null)
  assert.equal(parseRinging({ calls: "x" }), null)
  const r = parseRinging({ calls: [call("c1"), { id: 3 }, null], ringSound: "Glass", ringSeconds: 45 })
  assert.deepEqual(r.calls.map((c) => c.id), ["c1"])
  assert.equal(r.ringSound, "Glass")
  assert.equal(r.ringSeconds, 45)
  assert.equal(parseRinging({ calls: [] }).ringSeconds, 45, "a missing ring time gets the daemon's default")
})

test("the ring sound is a name, never a path from the wire", () => {
  assert.equal(safeSoundName("Glass"), "Glass")
  assert.equal(safeSoundName("Hero 2"), "Hero 2")
  assert.equal(safeSoundName("../../etc/passwd"), null)
  assert.equal(safeSoundName("/System/x"), null)
})

test("#2963: the phone ring is the default and loops; a system sound name still plays that sound", () => {
  const all = () => true
  assert.equal(PHONE_RING, "Phone")
  assert.deepEqual(ringFile("Phone", "/app/resources", all), { file: "/app/resources/ring/phone.wav", loop: true })
  assert.deepEqual(ringFile("", "/app/resources", all), { file: "/app/resources/ring/phone.wav", loop: true }, "no name: the default")
  assert.deepEqual(ringFile("Submarine", "/app/resources", all), { file: "/System/Library/Sounds/Submarine.aiff", loop: false })
  assert.deepEqual(ringFile("Hero 2", "", all), { file: "/System/Library/Sounds/Hero 2.aiff", loop: false })
  // No file: the orb page makes its own tone.
  assert.equal(ringFile("Phone", "/app/resources", () => false), null)
  assert.equal(ringFile("Phone", "", all), null, "no resources folder")
  assert.equal(ringFile("NoSuchSound", "/app/resources", (f) => f.endsWith("phone.wav")), null)
  assert.equal(ringFile("../../etc/passwd", "/app/resources", all), null, "never a path from the wire")
})

test("bye ends the call; other words go to the agent", () => {
  for (const w of ["bye", "Bye bye.", "hang up", "end the call", "goodbye!", "talk to you later"]) assert.ok(isHangUp(w), w)
  for (const w of ["bye the way, the invoice", "do not hang up yet", "later today please"]) assert.ok(!isHangUp(w), w)
})

test("the pill names the caller", () => {
  assert.equal(ringingTitle("Secretary"), "Secretary is calling")
  assert.equal(ringingTitle(""), "Incoming call")
})
