import { describe, expect, it } from "vitest"
import { runCard } from "../src/admission/card"

const run = (message: string, context: Record<string, unknown> = {}, workKey?: string) =>
  runCard({ message, context, ...(workKey ? { workKey } : {}) }, message, undefined)

describe("what the Queue page says about a run (#3267)", () => {
  it("takes the sender's headline first", () => {
    const c = run("Please look at it.", { channel: "a2a", sender: "agent:pm-agent", queueCard: { headline: "Fix the export button" } })
    expect(c.headline).toBe("Fix the export button")
    expect(c.facts.requester).toBe("pm-agent")
  })

  it("else the first words of the work, never the channel", () => {
    expect(run("Draft the release notes for Friday\nDetails below.", { channel: "a2a" }).headline).toBe("Draft the release notes for Friday")
    expect(run("", { channel: "telegram" }).headline).toBe("A run")
  })

  it("keeps the headline short and without secrets", () => {
    const c = run(`Rotate ghp_${"a1".repeat(18)} then check every service that reads it, one at a time, and report back`)
    expect(c.headline.length).toBeLessThanOrEqual(80)
    expect(c.headline).not.toContain("a1a1a1")
  })

  it("gives the issue as a link when the work holds one", () => {
    const c = run("Fix https://github.com/Acme/shop/issues/12.", { channel: "a2a" })
    expect(c.facts.home).toEqual({ ref: "acme/shop#12", url: "https://github.com/Acme/shop/issues/12" })
  })

  it("gives a named ref without a link as text, and no home for prose", () => {
    expect(run("Go on.", { home: "acme/shop#12" }).facts.home).toEqual({ ref: "acme/shop#12" })
    expect(run("Go on.", { home: "the-shop-work" }).facts.home).toBeUndefined()
  })

  it("names the job a wake goes on with", () => {
    const c = run("[agentx:job-wake id=job-1] The daemon started this run.", {
      channel: "a2a", sender: "system:job-wake", queueCard: { headline: "Ship the price list", requester: "pm-agent", home: "acme/shop#12" },
    }, "req-1")
    expect(c.headline).toBe("Ship the price list")
    expect(c.facts).toEqual({ requester: "pm-agent", home: { ref: "acme/shop#12" }, requestId: "req-1" })
  })

  it("names the person who asked, never the daemon", () => {
    expect(runCard({ message: "Check the invoices", context: { sender: "sam_w" } }, "Check the invoices", "Sam").facts.requester).toBe("Sam")
    expect(run("Check the invoices", { sender: "system:cron" }).facts.requester).toBeUndefined()
  })
})
