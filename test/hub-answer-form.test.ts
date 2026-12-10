// A form in an agent's answer sends the next chat message (#3081 PR 3):
// one tap or submit sends exactly one message. Invented data.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AnswerSpec, parsesCleanly } from "../src/hub/shell/AnswerSpec"
import { answerLibrary } from "../src/hub/shell/answer-parts"
import { AnswerSendContext, askedBy, formMessage, sendGate, type AnswerSend } from "../src/hub/shell/answer-send"
import { TooltipProvider } from "../src/hub/ui"

const trip = [
  "root = Stack([f])",
  'f = Form("Plan the trip", [{label: "City", kind: "text"}, {label: "Nights", kind: "number"}], "Find hotels", @ToAssistant("Find me hotels", {trip: 7}))',
].join("\n")

function draw(source: string, send: AnswerSend | null, streaming = false): string {
  const spec = createElement(AnswerSpec, { source, streaming })
  return renderToStaticMarkup(createElement(TooltipProvider, null, createElement(AnswerSendContext.Provider, { value: send }, spec)))
}

/** The first <name ...> tag of the markup. */
const tag = (html: string, name: string) => html.match(new RegExp("<" + name + "\\b[^>]*>"))?.[0] ?? ""

describe("Form actions", () => {
  it("takes @ToAssistant as the form's action", () => {
    expect(parsesCleanly(trip)).toBe(true)
    expect(answerLibrary.prompt()).toMatch(/Form\(.*action\?: @ToAssistant/)
  })

  it("draws live fields and button where the chat gives a send", () => {
    const html = draw(trip, async () => true)
    expect(html).toContain('data-slot="answer-form"')
    expect(tag(html, "input")).toContain('name="f0"')
    expect(tag(html, "input")).not.toContain('disabled=""')
    expect(tag(html, "button")).not.toContain('disabled=""')
    expect(html).toContain("Find hotels")
    expect(html).not.toContain("Answer in the chat for now.")
  })

  it("draws the form only where there is no send, or while the answer streams", () => {
    for (const html of [draw(trip, null), draw(trip, async () => true, true)]) {
      expect(tag(html, "input")).toContain('disabled=""')
      expect(tag(html, "button")).toContain('disabled=""')
      expect(html).toContain("Answer in the chat for now.")
    }
  })

  it("reads the @ToAssistant step OpenUI hands the part", () => {
    expect(askedBy({ steps: [{ type: "continue_conversation", message: "Find me hotels", context: { trip: 7 } }] })).toEqual({ message: "Find me hotels", context: { trip: 7 } })
    // OpenUI's parser lets other steps through; the form never runs them.
    expect(askedBy({ steps: [{ type: "open_url", url: "https://example.com" }] })).toBeNull()
    expect(askedBy(undefined)).toBeNull()
  })

  it("sends the lead line, the answered fields and the context as one message", () => {
    expect(formMessage("Find me hotels", [["City", " Paris "], ["Nights", ""]], { trip: 7 })).toBe("Find me hotels\nCity: Paris\nContext: {\"trip\":7}")
    expect(formMessage("Plan the trip", [["City", "Rome"]])).toBe("Plan the trip\nCity: Rome")
  })
})

describe("sendGate", () => {
  it("sends exactly one message for a double tap", async () => {
    const sent: string[] = []
    const gate = sendGate()
    const send = () => { sent.push("Plan the trip\nCity: Paris"); return Promise.resolve(true) }
    const first = gate.run(send)
    const second = gate.run(send)
    expect(await first).toBe(true)
    expect(await second).toBe(false)
    expect(await gate.run(send)).toBe(false)
    expect(sent).toHaveLength(1)
    expect(gate.state).toBe("sent")
  })

  it("lets a send that failed be tried again, once", async () => {
    let calls = 0
    const gate = sendGate()
    expect(await gate.run(async () => { calls++; return false })).toBe(false)
    expect(gate.state).toBe("idle")
    expect(await gate.run(async () => { calls++; throw new Error("offline") })).toBe(false)
    const again = gate.run(async () => { calls++; return true })
    gate.run(async () => { calls++; return true })
    expect(await again).toBe(true)
    expect(calls).toBe(3)
  })
})

describe("Card buttons (#3081 step 2)", () => {
  const card = 'root = Stack([k])\nk = Cards([{title: "Hotel Lune", button: "Book"}])'
  it("draws a live button where the chat gives a send, and none locked while streaming", () => {
    expect(tag(draw(card, async () => true), "button")).not.toContain('disabled=""')
    expect(tag(draw(card, async () => true, true), "button")).toContain('disabled=""')
    expect(tag(draw(card, null), "button")).toContain('disabled=""')
  })
})
