import { describe, expect, it } from "vitest"
import { chatLogHtml } from "../src/daemon/ui/pages/wall-chat-view"

describe("empty Hub chat (Orbit first page)", () => {
  it("lights the mic, says the agent count and the channels", () => {
    const html = chatLogHtml([], { agent: "Assistant", agents: 3 })
    expect(html).toContain("Tap the mic and talk to Assistant")
    expect(html).toContain("You have 3 agents.")
    expect(html).toContain("Telegram and WhatsApp")
  })
  it("says one agent in the singular and omits the count when unknown", () => {
    expect(chatLogHtml([], { agent: "A", agents: 1 })).toContain("You have 1 agent.")
    expect(chatLogHtml([], { agent: "A" })).not.toContain("You have")
  })
})
