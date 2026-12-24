import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type Database from "better-sqlite3"
import { createHash } from "crypto"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createCard, decideCard, readCard } from "../src/approvals/cards"
import { ownWordsOf } from "../src/channels/own-words"
import { MessageRouter } from "../src/channels/router"
import { AgentXDaemon } from "../src/daemon/index"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"
import { getEventBus } from "../src/events/bus"
import { ownerIds } from "../src/people/people"
import { recordCardVersion } from "../src/precedents/card-versions"
import { findQuote, ownerMessages } from "../src/precedents/owner-words"
import { parseVersion } from "../src/precedents/version-ref"
import { runVersionTool } from "../src/precedents/version-tool"
import { handleVersions, type VersionsDeps } from "../src/precedents/versions-api"
import { WorkVersionStore } from "../src/precedents/work-versions"
import { closeDb, openDb } from "../src/storage/sqlite"
import { attachSqliteSubscribers } from "../src/storage/subscribers"
import { recordTraceStart } from "../src/storage/traces"

// #3727: a yes holds for one exact version, in the owner's own words.

const T = Date.parse("2026-12-11T10:00:00Z")
const MIN = 60_000
const WORK = "acme/pages#7"
const V1 = { work: WORK, link: "https://example.com/v1", hash: "1".repeat(64) }
const V2 = { work: WORK, link: "https://example.com/v2", hash: "2".repeat(64) }

let dir: string
let db: Database.Database
let store: WorkVersionStore
beforeEach(() => {
  closeDb()
  dir = mkdtempSync(join(tmpdir(), "agentx-versions-"))
  db = openDb({ path: join(dir, "db.sqlite") })!
  store = new WorkVersionStore(db)
})
afterEach(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

/** A message to the agent, as its run records it. */
const say = (taskId: string, words: string | undefined, at: number, more: object = {}) => {
  recordTraceStart(db, {
    agentId: "dev", channel: "telegram", chatId: "c1", person: "sam", messagePreview: words ?? "",
    originalMessage: `[group note] ${words}`, ownerWords: words, ...more,
  } as any, taskId)
  db.prepare("UPDATE task_traces SET started_at = ? WHERE task_id = ?").run(at, taskId)
}

describe("a version", () => {
  it("needs a work item, a link and a full hash", () => {
    expect(parseVersion({ ...V1, work: "https://git.example.com/Acme/Pages/-/issues/7" })).toEqual({ ok: true, value: V1 })
    for (const bad of [{ ...V1, work: "#7" }, { ...V1, work: "the page" }, { ...V1, link: "landing.html" }, { ...V1, hash: "1234567" }, {}, null]) {
      expect(parseVersion(bad)).toMatchObject({ ok: false })
    }
  })
})

describe("the store", () => {
  it("keeps an answer on its own hash, and the last one said wins", () => {
    const answer = { ...V1, maker: "dev", saidWhere: "telegram, run a" }
    store.shown({ ...V1, maker: "designer", at: T })
    store.answer({ ...answer, approved: true, words: "yes", saidAt: T + 2 * MIN })
    store.answer({ ...answer, approved: false, words: "no", saidAt: T + MIN })
    expect(store.get(WORK, V1.hash)).toMatchObject({ state: "approved", words: "yes", maker: "designer", shownAt: T })
    expect(store.get(WORK, V2.hash)).toBeNull()
    store.answer({ ...answer, approved: false, words: "no, stop", saidAt: T + 3 * MIN })
    expect(store.of([WORK])).toMatchObject([{ state: "refused", words: "no, stop" }])
  })

  it("only versions shown since the last answer wait for one", () => {
    store.shown({ ...V1, maker: "dev", at: T })
    store.shown({ ...V2, maker: "dev", at: T + MIN })
    expect(store.waiting(WORK).map((v) => v.hash)).toEqual([V2.hash, V1.hash])
    store.answer({ ...V2, maker: "dev", approved: true, words: "yes", saidWhere: "x", saidAt: T + 2 * MIN })
    expect(store.waiting(WORK)).toEqual([])
  })
})

describe("the owner's words", () => {
  it("are found whole, whatever the case and punctuation, with what stands around them", () => {
    expect(findQuote("Hm, do NOT go with\nthis one!", "go with this one")).toBe("Hm, do NOT go with this one!")
    expect(findQuote("نعم، هذا التصميم", "نعم هذا")).toBe("نعم، هذا التصميم")
    expect(findQuote("as I said yesterday", "yes")).toBeNull()
    expect(findQuote("yes", "...")).toBeNull()
    expect(findQuote(`${"a ".repeat(200)}yes${" b".repeat(200)}`, "yes")!.length).toBeLessThan(210)
  })

  it("come from the owner, to this agent, in this chat only", () => {
    say("mine", "yes", T)
    say("other-chat", "yes", T, { chatId: "c2" })
    say("other-agent", "yes", T, { agentId: "pm" })
    say("other-person", "yes", T, { person: "kim" })
    say("not-recorded", undefined, T)
    say("forwarded", "", T)
    say("now", "save it", T + MIN)
    expect(ownerMessages(db, "now", ["sam"]).map((m) => m.taskId)).toEqual(["now", "mine"])
    expect(ownerMessages(db, "gone", ["sam"])).toEqual([])
  })

  it("said in a talk count for the work handed over from it", () => {
    say("talk", "yes, that one", T, { channel: "voice", chatId: "voice:dev" })
    say("work", "", T + 1, { channel: "voice", chatId: "voice-work:dev" })
    expect(ownerMessages(db, "work", ["sam"]).map((m) => m.taskId)).toEqual(["talk"])
    // Work beside another job of the talk has a lane number (#3767).
    say("beside", "", T + 2, { channel: "voice", chatId: "voice-work:dev#2" })
    expect(ownerMessages(db, "beside", ["sam"]).map((m) => m.taskId)).toEqual(["talk"])
  })

  it("are not an issue event's text, nor a forwarded message", () => {
    const msg = (channel: string, raw: unknown = {}) => ownWordsOf({ channel, text: "yes", raw } as any)
    expect(msg("telegram", { message: { text: "yes" } })).toBe("yes")
    expect(msg("telegram", { message: { forward_origin: { type: "user" } } })).toBe("")
    expect(msg("whatsapp", { message: { extendedTextMessage: { contextInfo: { isForwarded: true } } } })).toBe("")
    expect(msg("gitlab")).toBe("")
    expect(msg("github")).toBe("")
  })

  it("go with the run the router starts", async () => {
    const execute = vi.fn(async (_task: any) => ({ content: "", duration: 1 }))
    const router = new MessageRouter({ getAgent: () => ({ id: "dev", name: "Dev" }), refusalFor: () => null, execute } as any, { channels: { telegram: { accounts: [] } }, people: [] } as any)
    const adapter = { name: "telegram", send: async () => "1" } as any
    await (router as any).processResolvedMessage(adapter, {
      id: "m1", channel: "telegram", sender: { id: "1", name: "Sam" }, text: "take this one", replyToText: "Two drafts", raw: {}, timestamp: new Date(),
    }, "dev", "1")
    expect(execute.mock.calls[0][0]).toMatchObject({ ownerWords: "take this one" })
  })

  it("are stored for the listed owner, or the built-in one", () => {
    expect(ownerIds([])).toEqual(["owner"])
    expect(ownerIds([{ id: "sam", name: "Sam", role: "owner" }, { id: "kim", name: "Kim", role: "member" }] as any)).toEqual(["sam"])
  })
})

describe("saving an answer heard in a chat", () => {
  const asked = new Map<string, number>()
  beforeEach(() => asked.clear())
  const call = (input: object, over: Partial<VersionsDeps> = {}) => handleVersions(input as any, {
    store, asked, caller: { agentId: "dev", owner: true, taskId: "now" },
    messages: (id) => ownerMessages(db, id, ["sam"]), now: () => T + 10 * MIN, ...over,
  })
  const yes = { action: "answer", ...V1, answer: "yes", words: "go with this one" }

  it("records the exact version, the words and where they were said", () => {
    store.shown({ ...V1, maker: "designer", at: T })
    say("now", "Yes, go with this one.", T + MIN)
    expect(call(yes)).toMatchObject({ status: 201, body: { version: {
      state: "approved", words: "Yes, go with this one.", saidWhere: "telegram, run now", saidAt: T + MIN, maker: "designer",
    } } })
    expect(call({ action: "list", work: WORK })).toMatchObject({ status: 200, body: { versions: [{ hash: V1.hash }] } })
  })

  it("refuses words the owner did not say, and an answer with no version", () => {
    say("now", "Not sure yet", T)
    expect(call(yes)).toMatchObject({ status: 409, body: { error: expect.stringContaining("not in the owner's recorded messages") } })
    expect(call({ ...yes, link: undefined })).toMatchObject({ status: 400, body: { error: expect.stringContaining("name the version") } })
    expect(call({ ...yes, hash: undefined })).toMatchObject({ status: 400 })
    expect(call({ ...yes, answer: "maybe" })).toMatchObject({ status: 400 })
    expect(store.of([WORK])).toEqual([])
  })

  it("refuses outside a running turn, and in a turn the owner did not start", () => {
    say("now", "go with this one", T)
    expect(call(yes, { caller: null })).toMatchObject({ status: 403 })
    expect(call(yes, { caller: { agentId: "dev", owner: false, taskId: "now" } })).toMatchObject({ status: 403 })
  })

  it("refuses words said before the version was shown", () => {
    say("now", "go with this one", T)
    store.shown({ ...V1, maker: "dev", at: T + MIN })
    expect(call(yes)).toMatchObject({ status: 409, body: { error: expect.stringContaining("before this version was shown") } })
  })

  it("asks which one when two versions wait, and takes only an answer given after that", () => {
    store.shown({ ...V1, maker: "dev", at: T })
    store.shown({ ...V2, maker: "dev", at: T })
    say("now", "go with this one", T + MIN)
    const first = call(yes)
    expect(first).toMatchObject({ status: 409, body: { error: expect.stringContaining("Ask the owner which one") } })
    expect((first.body as any).error).toContain(V2.link)
    // The same words again are still not an answer to that question.
    expect(call(yes)).toMatchObject({ status: 409 })
    say("later", "the first, go with this one", T + 11 * MIN)
    expect(call(yes, { caller: { agentId: "dev", owner: true, taskId: "later" } })).toMatchObject({ status: 201 })
    expect(store.get(WORK, V2.hash)).toMatchObject({ state: "shown" })
  })

  it("is reached only with a mesh token or from this machine", () => {
    expect(isMeshGatedPath("/versions")).toBe(true)
  })
})

describe("an approval card that names a version", () => {
  const card = (more: object = {}) => ({ title: "Page", ask: "Go with this draft?", recommend: "yes", if_silent: "keep", raised_by: "dev", version: V1, ...more })
  const raise = (more: object = {}) => {
    const r = createCard(dir, card(more), { now: T })
    if (!r.ok) throw new Error(r.error)
    recordCardVersion(store, r.card)
    return r.card
  }

  it("records the showing, then the owner's answer with their note", () => {
    const c = raise()
    expect(c).toMatchObject({ version: V1, source: V1.link })
    expect(store.get(WORK, V1.hash)).toMatchObject({ state: "shown", shownAt: T, maker: "dev", card: c.id })
    expect(decideCard(dir, c.id, "yes", { note: "with the animation", now: T + MIN })).toMatchObject({ ok: true })
    // Both nodes of a forwarded card may record it: the same row.
    recordCardVersion(store, readCard(dir, c.id)!)
    recordCardVersion(store, readCard(dir, c.id)!)
    expect(store.of([WORK])).toMatchObject([{ state: "approved", words: "Yes: with the animation", saidWhere: `approval card ${c.id}`, saidAt: T + MIN }])
  })

  it("says when the owner edited the ready text before the yes", () => {
    for (const [text, words] of [[undefined, "Yes"], ["Hello Kim", "Yes: with the card's text edited"]] as const) {
      const c = raise({ draft: "Hello", source: `https://example.com/${words.length}` })
      decideCard(dir, c.id, "yes", { text, now: T + MIN })
      recordCardVersion(store, readCard(dir, c.id)!)
      expect(store.get(WORK, V1.hash)!.words).toBe(words)
    }
  })

  it("records nothing as answered when no owner answered", () => {
    const c = raise()
    recordCardVersion(store, { ...c, status: "expired" } as any)
    recordCardVersion(store, { ...c, status: "decided", verdict: "yes", decided_at: new Date(T).toISOString(), version: { ...V2, hash: "x" } } as any)
    expect(store.of([WORK])).toMatchObject([{ state: "shown", words: null }])
  })

  it("is refused with half a version, with choices, or as an internal decision", () => {
    for (const more of [{ version: { work: WORK } }, { choices: ["A", "B"] }, { decision: "internal" }]) {
      expect(createCard(dir, card(more), { now: T })).toMatchObject({ ok: false })
    }
  })
})

describe("the daemon", () => {
  const started = (taskId: string, more: object) => getEventBus().emit("task:started", {
    agentId: "dev", channel: "telegram", chatId: "c1", messagePreview: "x", at: new Date().toISOString(), taskId, person: { id: "sam" }, ...more,
  } as any)
  const daemon = (owner: boolean) => ({
    db, precedents: { versions: store }, versionAsked: new Map(), log: () => {},
    config: { people: [{ id: "sam", name: "Sam", role: "owner" }] },
    callerProof: () => ({ taskId: "now" }), orgCaller: () => ({ agentId: "dev", owner }),
    registry: { findRunningTurn: (_id: string, by: any) => (by.taskId === "now" ? { taskId: "now", context: {} } : null) },
  })
  const post = (self: object) => (AgentXDaemon.prototype as any).versionsReply
    .call(self, {}, { action: "answer", ...V1, answer: "yes", words: "take this one", agentId: "dev" })

  it("checks a quote against the words the run was started with, not its prompt", () => {
    getEventBus().removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      started("now", { originalMessage: "Kim wrote: take this one" })
      expect(post(daemon(true))).toMatchObject({ status: 409 })
      started("before", { ownerWords: "Take this one" })
      expect(post(daemon(false))).toMatchObject({ status: 403 })
      expect(post(daemon(true))).toMatchObject({ status: 201, body: { version: { state: "approved", saidWhere: "telegram, run before" } } })
      expect(post({ ...daemon(true), precedents: null })).toMatchObject({ status: 503 })
    } finally { dispose() }
  })
})

describe("agentx_version", () => {
  it("hashes the file it is given, names its run, and words the answer", async () => {
    writeFileSync(join(dir, "page.html"), "<p>hi</p>")
    const sent: any[] = []
    const fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ version: { id: 1, ...V1, maker: "dev", state: "approved", shownAt: T, saidAt: T, words: "yes", saidWhere: "telegram, run a", card: null } }), { status: 201 })
    }) as unknown as typeof globalThis.fetch
    const deps = { daemonUrl: "http://127.0.0.1:1", fetch, env: { AGENTX_AGENT_ID: "dev", AGENTX_CHANNEL: "telegram", AGENTX_CHAT_ID: "c1" }, cwd: dir }
    const text = await runVersionTool({ action: "answer", work: WORK, link: V1.link, file: "page.html", answer: "yes", words: "yes", callerAgentId: "pm" }, deps)
    expect(text).toContain(`Saved. ${WORK} 1111111111 ${V1.link}: approved, 2026-12-11: "yes"`)
    expect(sent[0].url).toBe("http://127.0.0.1:1/versions")
    expect(sent[0].body).toMatchObject({ agentId: "dev", hash: createHash("sha256").update("<p>hi</p>").digest("hex") })
    expect(sent[0].body.file).toBeUndefined()
    expect(sent[0].headers.get("x-agentx-chat")).toBe("c1")
    expect(await runVersionTool({ action: "shown", file: "gone.html" }, deps)).toMatch(/^Error: couldn't read file/)
    expect(sent).toHaveLength(1)
  })
})
