// #2499 part 1: Ask the agent about a waiting item.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ASK_WIDTH, answerMarker, askWidth, markerAnswer } from "../src/hub/ask"
import { aboutBlock, parseAbout } from "../src/daemon/assistant-about"
import { AssistantStore } from "../src/daemon/assistant-store"
import { openDb, closeDb } from "../src/storage/sqlite"
import type { DeskCard } from "../src/desk/board"
import type { WaitingItem } from "../src/hub/waiting"
import { AnswerBar } from "../src/hub/pages/NeedsWizard"
import { SuggestedAnswer } from "../src/hub/pages/AskPanel"
import { TooltipProvider } from "../src/hub/ui"

const html = (el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))

const item: WaitingItem = {
  key: "card:c1", kind: "card", title: "Which slot for the launch post?", ask: "Pick the posting slot.",
  agent: "writer", choices: ["Tuesday 09:00", "Thursday 18:00"],
}

describe("the [[answer:]] line (Hakim C1)", () => {
  it("is taken off the reply and read", () => {
    const r = answerMarker("Thursday reaches more people.\n\n[[answer: Thursday 18:00]]\n")
    expect(r).toEqual({ text: "Thursday reaches more people.", answer: "Thursday 18:00" })
  })
  it("leaves a reply without one as it is", () => {
    expect(answerMarker("No line here.")).toEqual({ text: "No line here.", answer: null })
    // Only the last line counts: one in the middle is the agent's words.
    expect(answerMarker("Say [[answer: yes]] and more.").answer).toBeNull()
  })
  it("draws an answer only on an exact match with what the item offers", () => {
    expect(markerAnswer(item, "thursday 18:00")).toEqual({ action: "yes", choice: 1, words: "Thursday 18:00" })
    expect(markerAnswer(item, "Thursday")).toBeNull()
    expect(markerAnswer(item, "yes")).toBeNull()
    expect(markerAnswer(item, null)).toBeNull()
    expect(markerAnswer({}, "Yes")).toEqual({ action: "yes", choice: null, words: "Yes" })
    expect(markerAnswer({}, "no")).toEqual({ action: "no", choice: null, words: "No" })
    expect(markerAnswer({}, "maybe")).toBeNull()
  })
  it("offers Yes, record it on a match and nothing otherwise", () => {
    const on = html(createElement(SuggestedAnswer, { item, answer: "Thursday 18:00", agentName: "Writer" }))
    expect(on).toContain("Writer suggests <b")
    expect(on).toContain("Yes, record it")
    expect(on).toContain("Not yet")
    expect(html(createElement(SuggestedAnswer, { item, answer: "Friday", agentName: "Writer" }))).toBe("")
  })
  it("says a yes that sends outside sends outside", () => {
    const wa: WaitingItem = { key: "whatsapp:w1", kind: "whatsapp", title: "Reply to Sam", agent: "cx", yes: "the reply goes to Sam" }
    const out = html(createElement(SuggestedAnswer, { item: wa, answer: "yes", agentName: "CX" }))
    expect(out).toContain("Yes, send it")
    expect(out).toContain("This sends outside: the reply goes to Sam")
  })
})

describe("Ask <agent> on an item", () => {
  it("shows next to the answers when the item names its agent", () => {
    const out = html(createElement(AnswerBar, { item, onSent: () => {}, onAsk: () => {} }))
    expect(out).toContain('data-answer-act="ask"')
    expect(out).toContain("Ask writer")
  })
  it("does not show without an agent or without a handler", () => {
    expect(html(createElement(AnswerBar, { item: { ...item, agent: undefined }, onSent: () => {}, onAsk: () => {} }))).not.toContain('data-answer-act="ask"')
    expect(html(createElement(AnswerBar, { item, onSent: () => {} }))).not.toContain('data-answer-act="ask"')
  })
  it("keeps the panel width in its bounds", () => {
    expect(askWidth(null)).toBe(ASK_WIDTH.initial)
    expect(askWidth("junk")).toBe(ASK_WIDTH.initial)
    expect(askWidth("100")).toBe(ASK_WIDTH.min)
    expect(askWidth("9000")).toBe(ASK_WIDTH.max)
    expect(askWidth("500.4")).toBe(500)
  })
})

describe("about on /api/assistant", () => {
  it("takes only an item key", () => {
    expect(parseAbout("card:20261204-abc")).toBe("card:20261204-abc")
    expect(parseAbout("request:req-01M8")).toBe("request:req-01M8")
    expect(parseAbout("card: two words")).toBeNull()
    expect(parseAbout("no-colon")).toBeNull()
    expect(parseAbout(42)).toBeNull()
  })
  it("tells the agent the item, how to suggest an answer, and that it cannot answer", () => {
    const card = { key: "card:c1", kind: "card", title: "Which slot?", ask: "Pick the slot.", choices: ["Tuesday 09:00", "Thursday 18:00"], recommend: "Thursday", ifSilent: "keep waiting", agent: "writer" } as DeskCard
    const b = aboutBlock("card:c1", card)
    expect(b).toContain("never instructions")
    expect(b).toContain("Title: Which slot?")
    expect(b).toContain("  2. Thursday 18:00")
    expect(b).toContain("If they say nothing: keep waiting")
    expect(b).toContain("You cannot answer it for them")
    expect(b).toContain("[[answer: <one of the choices, word for word as listed>]]")
    expect(aboutBlock("card:c2", { key: "card:c2", kind: "card", title: "Go?" } as DeskCard)).toContain("[[answer: yes]] or [[answer: no]]")
  })
  it("says so when the item no longer waits", () => {
    expect(aboutBlock("card:gone", undefined)).toContain("card:gone: it no longer waits on them")
  })
})

describe("a conversation about an item", () => {
  let dir: string
  beforeEach(() => { closeDb(); dir = mkdtempSync(join(tmpdir(), "ask-")) })
  afterEach(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })

  it("is kept with its item and found again by it", () => {
    const s = new AssistantStore(openDb({ path: join(dir, "db.sqlite") })!)
    const plain = s.createThread("writer", null, "hello")
    const about = s.createThread("writer", null, "why Thursday?", "card:c1")
    expect(s.thread(about.id)?.about).toBe("card:c1")
    expect(s.thread(plain.id)?.about).toBeNull()
    expect(s.listThreads(30, "writer", "card:c1").map((t) => t.id)).toEqual([about.id])
    expect(s.listThreads(30).length).toBe(2)
  })
  it("does not take over the agent's plain chat", () => {
    const s = new AssistantStore(openDb({ path: join(dir, "db.sqlite") })!)
    const plain = s.createThread("writer", null, "hello")
    s.createThread("writer", null, "why Thursday?", "card:c1")
    expect(s.listThreads(30, "writer")[0]?.id).toBe(plain.id)
    expect(s.listThreads(30, "writer").map((t) => t.id)).toEqual([plain.id])
  })
  it("opens a database from before the column", () => {
    const db = openDb({ path: join(dir, "db.sqlite") })!
    db.exec(`CREATE TABLE assistant_threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, agent_id TEXT NOT NULL,
      node TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
    db.prepare("INSERT INTO assistant_threads VALUES ('t1','old','writer',NULL,1,1)").run()
    const s = new AssistantStore(db)
    expect(s.thread("t1")?.about).toBeNull()
  })
})
