import { describe, expect, it } from "vitest"
import { parseOpenHash, phoneCallTick } from "../src/daemon/ui/pages/app-voice-reply-logic"
import { CALLS_SCRIPT } from "../src/daemon/ui/pages/app-calls.client"
import { APP_CHAT_SCRIPT } from "../src/daemon/ui/pages/app-chat.client"
import { APP_VOICE_SCRIPT } from "../src/daemon/ui/pages/app-voice.client"
import { APP_VOICE_CSS } from "../src/daemon/ui/pages/app-voice.css"
import { renderAppPage } from "../src/daemon/ui/pages/app"

// #2713: the Android call screen answers an agent's call, then opens the
// phone app on the call's thread with /app#chat=<conversation>&call=<id>.

describe("the link from the phone's call screen", () => {
  it("reads the conversation and the call", () => {
    expect(parseOpenHash("#chat=cabc12345&call=call-1a2b3c4d")).toEqual({ tab: "chat", id: "cabc12345", voice: false, call: "call-1a2b3c4d" })
    expect(parseOpenHash("#chat=cabc12345")).toEqual({ tab: "chat", id: "cabc12345", voice: false })
  })

  it("refuses a bad call id, and a call on a Desk link", () => {
    for (const h of ["#chat=cabc12345&call=", "#chat=cabc12345&call=a<b>", "#chat=cabc12345&call=abc", "#desk=request%3Ar1&call=call-1a2b3c4d", "#chat=cabc12345&call=call-1a2b3c4d&x=1"]) {
      expect(parseOpenHash(h)).toBeNull()
    }
  })

  it("Chat hands the call to the call bar", () => {
    expect(APP_CHAT_SCRIPT).toContain("if (t.call) { window.AXPhoneCall = { id: t.call, conv: t.id }; emit('phone-call', {}); }")
    expect(CALLS_SCRIPT).toContain("ev.detail.type === 'phone-call'")
    // A cold open: Chat ran first, so the bar also picks it up when it starts.
    expect(CALLS_SCRIPT).toMatch(/fromHash\(\);\s+fromPhone\(\);/)
  })
})

// C3 of the review: Chat refreshes only while the call is on and shown.
describe("the 2 s refresh while the phone's call is on", () => {
  it("refreshes while the call rings or is answered and Chat is shown", () => {
    expect(phoneCallTick("answered", true)).toBe("refresh")
    expect(phoneCallTick("ringing", true)).toBe("refresh")
  })

  it("does no work while Chat or the page is hidden, or the check failed", () => {
    expect(phoneCallTick("answered", false)).toBe("skip")
    expect(phoneCallTick(null, true)).toBe("skip")
    expect(phoneCallTick(null, false)).toBe("skip")
  })

  it("stops once the call is over", () => {
    for (const s of ["ended", "declined", "missed", "later"]) expect(phoneCallTick(s, true)).toBe("end")
  })

  it("the bar stops its timer when the call ends or the page hides", () => {
    // Hidden: return before any request or timer.
    expect(CALLS_SCRIPT).toContain("if (document.visibilityState !== 'visible') return;")
    expect(CALLS_SCRIPT).toMatch(/if \(next === 'end'\) \{ endPhone\(\);/)
    expect(CALLS_SCRIPT).toMatch(/function endPhone\(\) \{\s+clearTimeout\(phoneTimer\);/)
    // Hang up in the bar ends it on the computer, for the thread's summary.
    expect(CALLS_SCRIPT).toContain("var conv = call.conv ||")
  })
})

describe("one voice during the phone's call", () => {
  it("the page reads nothing aloud and hides the orb while the phone speaks", () => {
    expect(APP_VOICE_SCRIPT).toContain("} else if (v.phoneCall || v.live) {")
    // The check comes before the answer is queued to be said.
    expect(APP_VOICE_SCRIPT.indexOf("} else if (v.phoneCall || v.live) {")).toBeLessThan(APP_VOICE_SCRIPT.indexOf("} else if (d.type === 'final') {"))
    expect(APP_VOICE_SCRIPT).toContain("phoneCall: phoneCall")
    expect(APP_VOICE_CSS).toContain(".vx-phone-call .vx-row")
  })
})

describe("the page", () => {
  it("injects the tick once, before the call bar, and every script parses", () => {
    const html = renderAppPage()
    expect(html.match(/const phoneCallTick=/g)).toHaveLength(1)
    expect(html.indexOf("const phoneCallTick=")).toBeLessThan(html.indexOf("function fromPhone()"))
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(m[1])).not.toThrow()
  })
})
