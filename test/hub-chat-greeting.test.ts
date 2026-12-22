// The first page: an empty chat asks the owner to talk, and says how many agents there are.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ChatGreeting } from "../src/hub/pages/ShellPage"

const html = (p: Parameters<typeof ChatGreeting>[0]) => renderToStaticMarkup(createElement(ChatGreeting, p))

describe("empty Hub chat", () => {
  it("asks to talk and says the agent count", () => {
    const out = html({ name: "Assistant", count: 3, canTalk: true })
    expect(out).toContain("Tap the mic and talk to Assistant")
    expect(out).toContain("You have 3 agents.")
    expect(out).toContain("Telegram and WhatsApp")
  })
  it("one agent in the singular, no count when unknown", () => {
    expect(html({ name: "A", count: 1, canTalk: true })).toContain("You have 1 agent.")
    expect(html({ name: "A", canTalk: true })).not.toContain("You have")
  })
  it("never names a mic the browser does not have", () => {
    expect(html({ name: "A", canTalk: false })).toContain("Ask A anything")
  })
  it("a chat about a waiting item keeps its title", () => {
    expect(html({ name: "A", count: 3, canTalk: true, about: true })).toBe('<h2 class="text-base font-semibold">Ask A about this</h2>')
  })
})
