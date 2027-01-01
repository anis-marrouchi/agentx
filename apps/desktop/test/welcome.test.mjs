// The welcome's rules (#3428, #3512). Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import welcome from "../dist/welcome.js"

const { STEPS, PRIVACY, nextGrant, talkLine, tourText, showAtLaunch, helperPath, helperApp, parseHelperAccess } = welcome
const all = (on) => ({ microphone: on, accessibility: on, screen: on })

test("three switches, in order: Microphone for AgentX, the other two for AgentX Helper", () => {
  assert.deepEqual(
    STEPS.map((s) => [s.grant, s.title, s.who]),
    [
      ["microphone", "Microphone", "app"],
      ["accessibility", "Accessibility", "helper"],
      ["screen", "Screen Recording", "helper"],
    ],
  )
  assert.deepEqual(
    STEPS.map((s) => s.pane.split("?")[1]),
    ["Privacy_Microphone", "Privacy_Accessibility", "Privacy_ScreenCapture"],
  )
  for (const s of STEPS) {
    assert.ok(s.pane.startsWith("x-apple.systempreferences:com.apple.preference.security?"))
    assert.ok(s.why.length > 0 && s.why.length < 80, `${s.grant}: one short line`)
  }
})

test("the next switch is the first one still off", () => {
  assert.equal(nextGrant(all(false)), "microphone")
  assert.equal(nextGrant({ microphone: true, accessibility: false, screen: false }), "accessibility")
  assert.equal(nextGrant({ microphone: true, accessibility: true, screen: false }), "screen")
  // An earlier switch turned off again comes first.
  assert.equal(nextGrant({ microphone: false, accessibility: true, screen: true }), "microphone")
  assert.equal(nextGrant(all(true)), null)
})

test("it opens by itself only until Done and only while a switch is off", () => {
  assert.equal(showAtLaunch(false, all(false)), true)
  assert.equal(showAtLaunch(false, { microphone: true, accessibility: true, screen: false }), true)
  assert.equal(showAtLaunch(false, all(true)), false, "a Mac with all three on is not bothered")
  assert.equal(showAtLaunch(true, all(false)), false, "after Done, only Welcome… opens it")
})

test("talk line and the show name the key; the show says nothing was sent", () => {
  assert.equal(talkLine("⌥Space"), "Hold the orb or ⌥Space, speak, let go.")
  const show = tourText("⌥Space")
  assert.match(show, /⌥Space/)
  assert.match(show, /nothing was recorded or sent\.$/)
})

test("what is sent, and to whom: the six rows", () => {
  assert.deepEqual(
    PRIVACY.map((p) => p.what),
    ["Your voice", "Your words", "Your typing", "Your screen", "Answers", "See it work"],
  )
  assert.match(PRIVACY[2].where, /never what/)
  assert.match(PRIVACY.at(-1).where, /sends nothing and clicks nothing/)
})

test("the helper: the overrides first, then the installed app", () => {
  const home = "/Users/me"
  const installed = "/Users/me/Applications/AgentX Helper.app/Contents/MacOS/agentx-mac-helper"
  assert.equal(helperPath({}, home), installed)
  assert.equal(helperPath({ AGENTX_MAC_HELPER: " /x/old " }, home), "/x/old")
  assert.equal(helperPath({ AGENTX_DESKTOP_HELPER: "/x/new", AGENTX_MAC_HELPER: "/x/old" }, home), "/x/new")
  assert.equal(helperPath({ AGENTX_DESKTOP_HELPER: "  " }, home), installed)
})

test("the helper starts through its .app, so macOS asks about AgentX Helper, not AgentX", () => {
  assert.equal(helperApp("/Users/me/Applications/AgentX Helper.app/Contents/MacOS/agentx-mac-helper"), "/Users/me/Applications/AgentX Helper.app")
  assert.equal(helperApp("/x/build/agentx-mac-helper"), null, "a bare binary runs as it is")
  assert.equal(helperApp("/x/Y.app/Contents/Resources/bin"), null)
})

test("the helper's trusted / ask-access answer", () => {
  assert.deepEqual(parseHelperAccess('{"ok":true,"trusted":true,"screen":false}'), { accessibility: true, screen: false })
  // An older helper without `screen` reads Screen Recording as off.
  assert.deepEqual(parseHelperAccess('{"ok":true,"trusted":true}'), { accessibility: true, screen: false })
  assert.equal(parseHelperAccess('{"ok":false,"error":"x"}'), null)
  assert.equal(parseHelperAccess("not json"), null)
  assert.equal(parseHelperAccess(""), null)
  assert.equal(parseHelperAccess("null"), null)
})

test("the page: local only, lucide icons, no emoji, Done and the three groups", () => {
  const read = (f) => readFileSync(fileURLToPath(new URL(`../resources/welcome/${f}`, import.meta.url)), "utf8")
  const html = read("welcome.html")
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self'"/)
  for (const slot of ["welcome-grants", "welcome-tour", "welcome-privacy", "welcome-footer"]) assert.match(html, new RegExp(`data-slot="${slot}"`))
  assert.doesNotMatch(html + read("welcome.js"), /\p{Extended_Pictographic}/u)
  assert.doesNotMatch(read("welcome.js"), /innerHTML/)
  const css = read("welcome.css")
  assert.match(css, /prefers-color-scheme: dark/)
  assert.match(css, /prefers-reduced-motion: reduce/)
})
