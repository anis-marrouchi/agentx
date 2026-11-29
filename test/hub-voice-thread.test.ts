import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import BetterSqlite from "better-sqlite3"
import type Database from "better-sqlite3"
import { openDb, closeDb, pruneSqliteTables } from "../src/storage/sqlite"
import { AppChatStore } from "../src/daemon/app-chat-store"
import { insertVoiceSwitch, recordVoiceSwitch, voiceSwitchesOf } from "../src/storage/voice-switches"
import { listVoiceHistory } from "../src/daemon/voice-history-api"
import { readVoiceThread, isVoiceThreadPath, type VoiceThreadDeps, type VoiceThreadItem } from "../src/daemon/hub-voice-thread-api"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"
import { beginPhoneThread, finishPhoneThread } from "../src/daemon/voice-phone-thread"
import { VoiceRequestStore } from "../src/daemon/voice-requests-api"

// #2108 PR A: the Hub's Voice thread, voice_switches and the voice mark.

let tmp: string
let db: Database.Database
let seq = 0
const T0 = Date.UTC(2026, 10, 29, 9, 0, 0)

beforeEach(() => {
  closeDb()
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-voice-thread-"))
  db = openDb({ path: path.join(tmp, "db.sqlite") })!
})
afterEach(() => { closeDb(); rmSync(tmp, { recursive: true, force: true }) })

function trace(o: { agent?: string; channel?: string; chat?: string; at: number; question?: string }): string {
  const id = `01J${String(++seq).padStart(10, "0")}`
  const agent = o.agent ?? "secretary"
  db.prepare(`INSERT INTO task_traces (task_id, agent_id, channel, chat_id, status, started_at, finished_at,
      duration_ms, message_preview, original_message, final_response)
    VALUES (?, ?, ?, ?, 'ok', ?, ?, 1000, ?, ?, ?)`)
    .run(id, agent, o.channel ?? "voice", o.chat ?? `voice:${agent}`, o.at, o.at + 1000,
      o.question ?? `q${seq}`, o.question ?? `q${seq}`, `a${seq}`)
  return id
}

function deps(extra: Partial<VoiceThreadDeps> = {}): VoiceThreadDeps {
  return {
    db, chats: new AppChatStore(db), nodeId: "mac", now: () => T0 + 10_000_000,
    isLocal: (id) => id === "secretary" || id === "ops",
    peerOf: () => null,
    ...extra,
  }
}

async function page(agent: string, before?: string, limit?: string, d = deps()) {
  const r = await readVoiceThread(d, { agent, before, limit })
  if (!r.ok) throw new Error(r.error)
  return r.page
}

const kinds = (items: VoiceThreadItem[]) => items.map((i) => i.kind)

describe("voice_switches migration", () => {
  it("is created on a database from before it, and opening twice is fine", () => {
    // A database written by a release without the table.
    closeDb()
    const p = path.join(tmp, "old.sqlite")
    let d = openDb({ path: p })!
    d.exec("DROP TABLE voice_switches")
    d.prepare("INSERT INTO task_traces (task_id, agent_id, channel, chat_id, status, started_at) VALUES ('old1','secretary','voice','voice:secretary','ok',1)").run()
    closeDb()
    expect(() => { d = openDb({ path: p })! }).not.toThrow()
    const cols = (d.prepare("PRAGMA table_info(voice_switches)").all() as Array<{ name: string }>).map((c) => c.name)
    expect(cols).toEqual(["id", "session", "from_agent", "to_agent", "peer", "at"])
    // Old rows untouched.
    expect((d.prepare("SELECT COUNT(*) AS n FROM task_traces").get() as { n: number }).n).toBe(1)
    closeDb()
    expect(() => openDb({ path: p })).not.toThrow()
    db = openDb({ path: p })!
  })

  it("a switch Secretary → Ops writes one row; talking to the same agent writes none", () => {
    const s = { session: "hub:x", talkingTo: "secretary", switched: "ops", peer: null, at: T0 }
    expect(recordVoiceSwitch(db, s)).toBe(true)
    expect(recordVoiceSwitch(db, { ...s, talkingTo: "ops" })).toBe(false)
    expect(voiceSwitchesOf(db, "ops", 0, T0 + 1)).toEqual([{ session: "hub:x", fromAgent: "secretary", toAgent: "ops", peer: null, at: T0 }])
    // A broken table loses the divider, not the turn.
    db.exec("DROP TABLE voice_switches")
    const logs: string[] = []
    expect(recordVoiceSwitch(db, s, (m) => logs.push(m))).toBe(false)
    expect(logs[0]).toMatch(/switch not recorded/)
    db.exec("CREATE TABLE voice_switches (id INTEGER PRIMARY KEY, session TEXT, from_agent TEXT, to_agent TEXT, peer TEXT, at INTEGER)")
  })

  it("is pruned with task_traces, on the same cut-off", () => {
    const old = Date.now() - 40 * 86_400_000
    insertVoiceSwitch(db, { session: "s", fromAgent: "secretary", toAgent: "ops", peer: null, at: old })
    insertVoiceSwitch(db, { session: "s", fromAgent: "ops", toAgent: "secretary", peer: null, at: Date.now() })
    const r = pruneSqliteTables(db, 30)
    expect(r.voiceSwitches).toBe(1)
    expect(voiceSwitchesOf(db, "secretary", 0, Date.now() + 1)).toHaveLength(1)
  })

  it("the app_chat_messages via column is added to an older store", () => {
    closeDb()
    const p = path.join(tmp, "chat.sqlite")
    const raw = new BetterSqlite(p)
    raw.exec(`CREATE TABLE app_chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, status TEXT, error TEXT, ui TEXT, tools TEXT, at INTEGER NOT NULL)`)
    new AppChatStore(raw)
    new AppChatStore(raw)
    const cols = (raw.prepare("PRAGMA table_info(app_chat_messages)").all() as Array<{ name: string }>).map((c) => c.name)
    expect(cols).toContain("via")
    raw.close()
  })
})

describe("/voice/history chat filter", () => {
  it("keeps to one voice chat and still serves voice-channel rows only", () => {
    trace({ agent: "atlas", chat: "voice:mac", at: T0 + 1 })
    trace({ agent: "atlas", chat: "voice:other-node", at: T0 + 2 })
    trace({ agent: "atlas", channel: "app", chat: "voice:mac", at: T0 + 3 })
    const r = listVoiceHistory(db, { agent: "atlas", chat: "voice:mac" })
    expect(r.ok && r.exchanges.map((x) => x.chatId)).toEqual(["voice:mac"])
    expect(listVoiceHistory(db, { chat: "app:c123" }).ok).toBe(false)
  })
})

describe("GET /api/hub/voice-thread", () => {
  it("is mesh-gated", () => {
    expect(isVoiceThreadPath("/api/hub/voice-thread")).toBe(true)
    expect(isMeshGatedPath("/api/hub/voice-thread")).toBe(true)
  })

  it("lists an open-requests voice turn once, with the mic mark", async () => {
    const requests = new VoiceRequestStore(db, T0)
    const chats = requests.chats
    chats.create("dev1", { node: "local", nodeName: "Mac", agent: "secretary" }, "hello", T0)
    const r = requests.create("secretary", "what is left?", false, T0 + 50)
    // The two halves as /ask writes them, plus the app-channel trace /ask
    // leaves for the same turn.
    const thread = beginPhoneThread(requests, r.id, { id: "secretary" }, "what is left?", "Mac", T0 + 100)!
    finishPhoneThread(chats, thread, { content: "two items" }, T0 + 200)
    trace({ channel: "app", chat: thread.chatId, at: T0 + 100, question: "what is left?" })
    const p = await page("secretary", undefined, undefined, deps({ chats }))
    const asked = p.items.filter((i) => i.kind === "chat" && i.content === "what is left?")
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ via: "voice", role: "user" })
    expect(p.items.find((i) => i.kind === "chat" && i.content === "two items")).toMatchObject({ via: "voice", role: "assistant" })
    expect(p.items.some((i) => i.kind === "voice")).toBe(false)
  })

  it("interleaves voice rows and typed turns by time, and pages without gaps or repeats", async () => {
    const chats = new AppChatStore(db)
    const conv = chats.create("dev1", { node: "local", nodeName: "Mac", agent: "secretary" }, "typed", T0)
    for (let i = 0; i < 7; i++) {
      trace({ at: T0 + i * 10 })
      chats.append("dev1", conv.id, { role: "user", content: `typed ${i}`, at: T0 + i * 10 + 5 })
    }
    // Two turns in the same millisecond, across sources, at a page edge.
    trace({ at: T0 + 1000 })
    chats.append("dev1", conv.id, { role: "user", content: "same ms", at: T0 + 1000 })
    const d = deps({ chats })
    const seen: string[] = []
    let before: string | undefined
    for (let n = 0; n < 20; n++) {
      const p = await page("secretary", before, "3", d)
      const turns = p.items.filter((i) => i.kind !== "switch")
      for (let i = 1; i < turns.length; i++) expect(turns[i - 1].at).toBeGreaterThanOrEqual(turns[i].at)
      seen.push(...turns.map((i) => i.id))
      if (!p.next) break
      before = p.next
    }
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen).toHaveLength(16)
    // The newest two share a millisecond: both on the first page, ids break the tie.
    expect(kinds((await page("secretary", undefined, "2", d)).items)).toEqual(["voice", "chat"])
    expect(kinds((await page("secretary", String(T0 + 1000), "2", d)).items)).toEqual(["chat", "voice"])
  })

  it("a switch Secretary → Ops shows at both ends; Ops turns stay in Ops's thread", async () => {
    trace({ agent: "secretary", at: T0 + 10 })
    insertVoiceSwitch(db, { session: "hub:x", fromAgent: "secretary", toAgent: "ops", peer: null, at: T0 + 20 })
    trace({ agent: "ops", at: T0 + 30 })
    insertVoiceSwitch(db, { session: "hub:x", fromAgent: "ops", toAgent: "secretary", peer: null, at: T0 + 40 })
    const sec = await page("secretary")
    expect(sec.items.map((i) => i.kind === "switch" ? `${i.direction}:${i.other}` : i.kind)).toEqual(["from:ops", "to:ops", "voice"])
    const ops = await page("ops")
    expect(ops.items.map((i) => i.kind === "switch" ? `${i.direction}:${i.other}` : i.kind)).toEqual(["to:secretary", "voice", "from:secretary"])
  })

  it("a peer agent: asks with chat=voice:<node> and keeps only those rows itself", async () => {
    const calls: string[] = []
    // A peer that ignores `chat`: it returns another node's turn too, and an old row without chatId.
    const fetchFake = (async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ exchanges: [
        { id: "p1", agentId: "atlas", chatId: "voice:mac", at: T0 + 30, status: "ok", durationMs: 1, question: "mine", answerPreview: "a", answerChars: 1, error: null },
        { id: "p2", agentId: "atlas", chatId: "voice:other-node", at: T0 + 20, status: "ok", durationMs: 1, question: "theirs", answerPreview: "b", answerChars: 1, error: null },
        { id: "p3", agentId: "atlas", at: T0 + 10, status: "ok", durationMs: 1, question: "unknown", answerPreview: "c", answerChars: 1, error: null },
      ], next: null }), { status: 200 })
    }) as unknown as typeof fetch
    insertVoiceSwitch(db, { session: "s", fromAgent: "secretary", toAgent: "atlas", peer: "server", at: T0 + 5 })
    const d = deps({ fetch: fetchFake, peerOf: (id) => id === "atlas" ? { peer: "server", url: "http://peer:18800/", headers: { Authorization: "Bearer t" } } : null })
    const p = await page("atlas", undefined, undefined, d)
    expect(calls[0]).toContain("http://peer:18800/voice/history?")
    expect(new URL(calls[0]).searchParams.get("chat")).toBe("voice:mac")
    expect(p.items.filter((i) => i.kind === "voice").map((i) => (i as any).question)).toEqual(["mine"])
    expect(p.items.find((i) => i.kind === "voice")).toMatchObject({ taskPath: null })
    expect(p.items.some((i) => i.kind === "switch")).toBe(true)
    expect(p.peer).toBe("server")
    expect(p.unreachable).toBeNull()
  })

  it("a peer that fails gives the unreachable state, not an error", async () => {
    insertVoiceSwitch(db, { session: "s", fromAgent: "secretary", toAgent: "atlas", peer: "server", at: T0 + 5 })
    const d = deps({
      fetch: (async () => { throw new Error("connect ECONNREFUSED") }) as unknown as typeof fetch,
      peerOf: () => ({ peer: "server", url: "http://peer:18800", headers: {} }),
    })
    const r = await readVoiceThread(d, { agent: "atlas" })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.page.unreachable).toMatchObject({ peer: "server" })
    expect(kinds(r.page.items)).toEqual(["switch"])
  })

  it("refuses an unknown agent and a bad cursor", async () => {
    expect(await readVoiceThread(deps(), { agent: "nobody" })).toMatchObject({ ok: false, status: 404 })
    expect(await readVoiceThread(deps(), { agent: "secretary", before: "abc" })).toMatchObject({ ok: false, status: 400 })
    expect(await readVoiceThread(deps(), { agent: "" })).toMatchObject({ ok: false, status: 400 })
  })
})
