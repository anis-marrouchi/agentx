import { describe, expect, it } from "vitest"
import { chatHue, chatParts } from "../docs/.vitepress/theme/sim/chat-text"

describe("chatParts (simulated Telegram, #2664)", () => {
  it("marks bot commands at the start of a line or after a space", () => {
    expect(chatParts("/newbot - create a new bot\n/mybots - edit")).toEqual([
      { t: "/newbot", link: true },
      { t: " - create a new bot\n" },
      { t: "/mybots", link: true },
      { t: " - edit" },
    ])
  })

  it("marks t.me links without the full stop after them, and @usernames", () => {
    expect(chatParts("Done! Your new bot is t.me/olive_support_bot. Ask @olive_support_bot")).toEqual([
      { t: "Done! Your new bot is " },
      { t: "t.me/olive_support_bot", link: true },
      { t: ". Ask " },
      { t: "@olive_support_bot", link: true },
    ])
  })

  it("leaves slashes inside words and plain text alone", () => {
    expect(chatParts("and/or 1/2 http://x")).toEqual([{ t: "and/or 1/2 http://x" }])
    expect(chatParts("")).toEqual([])
  })

  it("keeps the text whole: the parts join back to the message", () => {
    const text = "Use this token:\n123456:DEMO-not-a-real-token\n\n(/start again) t.me/x_bot"
    expect(chatParts(text).map((p) => p.t).join("")).toBe(text)
  })
})

describe("chatHue", () => {
  it("gives the same colour for the same chat, and one of the seven", () => {
    expect(chatHue("botfather")).toBe(chatHue("botfather"))
    expect(["red", "orange", "violet", "green", "cyan", "blue", "pink"]).toContain(chatHue("olive"))
  })
})
