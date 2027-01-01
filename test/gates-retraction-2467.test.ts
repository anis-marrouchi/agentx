import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import Database from "better-sqlite3"
import { RETRACTION_PROMPT, looksLikeCorrection, recordRetraction, retractionCounts, readRetractionCounts, startsWithRetraction } from "../src/gates/retraction"
import { buildAgentContext } from "../src/agents/context"
import { closeDb, openDb } from "../src/storage/sqlite"
import { AgentRegistry } from "../src/agents/registry"
import { talkSystemPrompt } from "../src/voice/talk"
import { geminiInstructions, liveInstructions } from "../src/voice/live/context"
import { callbackBrief } from "../src/calls/callback"
import { inTalkPrompt, openerPrompt } from "../src/calls/service"

// #2467 item 12: a correction starts with the retraction, and a call-back
// says what was not checked.

describe("the rule is in every prompt", () => {
  it("is not cut off in the rules block, on any channel", () => {
    for (const channel of ["telegram", "whatsapp", "gitlab", "github", "discord", "voice", "app", "dashboard", "a2a"]) {
      const ctx = buildAgentContext({
        channel, message: "hi", sender: "Sam Example", senderId: "1234567890", senderUsername: "sam_example", agentHandle: "@writer_bot",
        chatId: "example-group/example-project:issue:1234", surfaceLine: "Surface: phone app, spoken, short answers, screen on",
      } as any)
      expect(ctx, channel).toContain(RETRACTION_PROMPT)
    }
  })
  it("is in live talks and talks between agents", () => {
    const who = { name: "Writer", persona: "You are Writer." }
    expect(liveInstructions(who)).toContain(RETRACTION_PROMPT)
    expect(geminiInstructions(who)).toContain(RETRACTION_PROMPT)
    expect(talkSystemPrompt({ persona: "You are Writer." } as any, "Sam")).toContain(RETRACTION_PROMPT)
  })
})

describe("looksLikeCorrection", () => {
  it.each([
    "That's not true.",
    "No, that’s wrong, the page is the old one",
    "I think you got it wrong.",
    "You said it was live, but the button opens the old page",
    "You told me the new settings are live and it isn't",
    "I still see the old settings page",
    "You were wrong about the release",
  ])("yes: %s", (t) => expect(looksLikeCorrection(t)).toBe(true))
  it.each([
    "The export button doesn't work, please fix it",
    "If that's wrong, tell me",
    "Can you check whether it's wrong?",
    "What is the status?",
    "You told me to wait for the review",
    "[Work you handed over is still running: you said it was done, but it isn't]",
    `Thanks.\n[On screen when the owner spoke: page "That's not true"]`,
    `That's wrong. ${"x ".repeat(400)}`,
    "",
  ])("no: %s", (t) => expect(looksLikeCorrection(t)).toBe(false))
})

describe("startsWithRetraction", () => {
  it.each([
    "I said the button was fixed. That was wrong: it still opens the old page.",
    "**Settings page:** in progress. I told you it was live, and that was not true.",
    "I was wrong: the release is out but the page is not in it.",
  ])("yes: %s", (t) => expect(startsWithRetraction(t)).toBe(true))
  it.each([
    "You're right, it still opens the old page. I'm on it.",
    "The button opens the wrong page.",
    `It still opens the old page. ${"More about the page. ".repeat(20)} I said it was fixed, that was wrong.`,
  ])("no: %s", (t) => expect(startsWithRetraction(t)).toBe(false))
})

describe("the count", () => {
  const dir = mkdtempSync(join(tmpdir(), "retraction-"))
  const path = join(dir, "db.sqlite")
  beforeAll(() => { closeDb(); openDb({ path }) })
  afterAll(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })
  const reply = "I said it was live. That was wrong: it is not."
  it("counts corrections and retractions per agent per day, and nothing else", () => {
    const db = new Database(":memory:")
    expect(recordRetraction({ agentId: "writer", ownerText: "That's not true", reply }, db)).toBe("retracted")
    expect(recordRetraction({ agentId: "writer", ownerText: "That's not true", reply: "It is not live yet." }, db)).toBe("silent")
    expect(recordRetraction({ agentId: "writer", ownerText: "Thanks", reply }, db)).toBeNull()
    expect(retractionCounts(db, 0)).toEqual([{ day: new Date().toISOString().slice(0, 10), agentId: "writer", corrections: 2, retracted: 1 }])
  })
  it("runs on owner turns only, and leaves the reply alone", () => {
    const logs: string[] = []
    const check = (owner: boolean, response: any) => (AgentRegistry.prototype as any).checkRetraction.call(
      { isOwnerTurn: () => owner, log: (m: string) => logs.push(m) },
      { agentId: "writer", message: "wrapped", ownerWords: "That's not true", context: { channel: "app" } }, response)
    const response = { content: "It is not live yet." }
    check(false, response)
    check(true, { content: "x", error: "timed out" })
    expect(logs).toEqual([])
    check(true, response)
    expect(logs).toHaveLength(1)
    expect(response).toEqual({ content: "It is not live yet." })
    expect(readRetractionCounts(path, 0)).toMatchObject([{ agentId: "writer", corrections: 1, retracted: 0 }])
    expect(readRetractionCounts(join(dir, "none.sqlite"), 0)).toBeNull()
  })
})

describe("the call-back asks for what was not checked", () => {
  const r = { id: "req-1", headline: "New settings", text: "x", evidence: "/health 1.2.3", closedBy: "writer" } as any
  it("names the open checks on a done request", () => {
    const line = callbackBrief({ ...r, verifyState: "unverified", verifyDetail: "no check ran: closed on the word of writer", ownerCheck: "pending" }, "done")
    expect(line).toBe('"New settings" (req-1) is done. Proof: /health 1.2.3. Not checked: the proof (no check ran: closed on the word of writer); that it is what they asked for (pending)')
  })
  it("adds nothing when the checks passed", () => {
    expect(callbackBrief({ ...r, verifyState: "verified", ownerCheck: "match" }, "done")).toBe('"New settings" (req-1) is done. Proof: /health 1.2.3')
  })
  it("both scripts ask for the gaps and the retraction", () => {
    for (const p of [openerPrompt({ reason: "x", placedBy: null, origin: "callback" } as any), inTalkPrompt({ reason: "x", origin: "callback" } as any)]) {
      expect(p).toContain("was not checked")
      expect(p).toContain("first say what they were told that was wrong")
    }
    expect(inTalkPrompt({ reason: "x", origin: "agent" } as any)).not.toContain("not checked")
  })
})
