import { describe, it, expect } from "vitest"
import Database from "better-sqlite3"
import { channelNotes, distinctChats, NOTES_END, NOTES_HEAD, NOTES_LIMITS, type ChatRef, type NoteLine } from "../src/requests/channel-notes"
import { RequestStore } from "../src/requests/store"
import { callbackBrief } from "../src/calls/callback"
import { wakeText } from "../src/jobs/wake"
import type { JobRecord } from "../src/jobs/store"

// One memory across channels (#2467 item 10): a run that answers on a
// request reads the request's latest notes from every chat it was
// discussed in. The case: on 27 Nov pm-agent said in the app chat the
// Settings button still opened the old page, then said on the voice
// call-back "the new Settings is live" (req-01M8DT7N1VP035C8SCE9HQC5AQ).

const NOW = Date.parse("2026-11-27T07:12:00Z")
const app: ChatRef = { channel: "app", chatId: "app:c1" }
const voice: ChatRef = { channel: "voice", chatId: "v1" }

function reader(byChat: Record<string, NoteLine[]>) {
  const asked: Array<{ chat: ChatRef; since: string }> = []
  const read = (chat: ChatRef, since: string) => {
    asked.push({ chat, since })
    return (byChat[`${chat.channel}|${chat.chatId}`] ?? []).filter((l) => l.ts >= since)
  }
  return { read, asked }
}

const line = (ts: string, role: "user" | "agent", senderName: string, content: string): NoteLine => ({ ts, role, senderName, content })

describe("channelNotes", () => {
  it("gives the app chat's correction to the voice call", () => {
    const { read } = reader({
      "app|app:c1": [
        line("2026-11-27T06:30:00Z", "user", "Anis", "Is the new Settings live?"),
        line("2026-11-27T06:34:00Z", "agent", "pm-agent", "No: the Settings button still opens the old page."),
      ],
    })
    const block = channelNotes({ chats: [app], read, since: NOW - 3_600_000, now: NOW })
    expect(block.startsWith(NOTES_HEAD)).toBe(true)
    expect(block.endsWith(NOTES_END)).toBe(true)
    expect(block).toContain("From app (app:c1):")
    expect(block).toContain("[2026-11-27 06:34Z] pm-agent: No: the Settings button still opens the old page.")
  })

  it("is empty when no chat has a line", () => {
    const { read } = reader({})
    expect(channelNotes({ chats: [app, voice], read, since: NOW - 60_000, now: NOW })).toBe("")
  })

  it("keeps the latest lines per chat, clipped, newest last", () => {
    const many = Array.from({ length: 6 }, (_, i) => line(`2026-11-27T06:0${i}:00Z`, "agent", "pm-agent", `line ${i} ` + "x".repeat(400)))
    const { read } = reader({ "app|app:c1": many })
    const block = channelNotes({ chats: [app], read, since: NOW - 2 * 3_600_000, now: NOW })
    const kept = block.split("\n").filter((l) => l.startsWith("  ["))
    expect(kept).toHaveLength(NOTES_LIMITS.linesPerChat)
    expect(kept[0]).toContain("line 3")
    expect(kept[kept.length - 1]).toContain("line 5")
    for (const k of kept) expect(k.length).toBeLessThan(NOTES_LIMITS.lineChars + 40)
  })

  it("leaves out the chat the answer is given in, and reads no further back than maxDays", () => {
    const { read, asked } = reader({})
    channelNotes({ chats: [app, voice, app], read, since: 0, now: NOW, skip: voice })
    expect(asked.map((a) => a.chat)).toEqual([app])
    expect(Date.parse(asked[0].since)).toBe(NOW - NOTES_LIMITS.maxDays * 86_400_000)
  })

  it("goes on past a chat that cannot be read", () => {
    const read = (chat: ChatRef) => {
      if (chat.channel === "app") throw new Error("bad file")
      return [line("2026-11-27T07:00:00Z", "user", "Anis", "Call me back")]
    }
    const block = channelNotes({ chats: [app, voice], read, since: NOW - 3_600_000, now: NOW })
    expect(block).toContain("From voice (v1):")
    expect(block).not.toContain("From app")
  })

  it("reads at most NOTES_LIMITS.chats chats, without repeats", () => {
    const chats = Array.from({ length: 8 }, (_, i) => ({ channel: "telegram", chatId: String(i % 6) }))
    expect(distinctChats(chats)).toHaveLength(NOTES_LIMITS.chats)
    expect(distinctChats([app, app, { channel: "", chatId: "x" }])).toEqual([app])
  })
})

describe("RequestStore.chatsOf", () => {
  it("lists the request's own chat, then the chats of its runs, newest first", () => {
    const db = new Database(":memory:")
    const store = new RequestStore(db)
    db.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, channel TEXT, chat_id TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL)")
    store.addCandidate({ id: "req-1", runId: "run-a", channel: "app", chatId: "app:c1", agentId: "pm-agent", text: "Is the new Settings live?", now: 1 })
    const trace = db.prepare("INSERT INTO task_traces (task_id, agent_id, channel, chat_id, status, started_at) VALUES (?, 'pm-agent', ?, ?, 'done', ?)")
    trace.run("run-a", "app", "app:c1", 1)
    trace.run("run-b", "voice", "v1", 5)
    db.prepare("INSERT INTO request_links (request_id, kind, ref, at) VALUES ('req-1', 'run', 'run-b', 5)").run()
    expect(store.chatsOf("req-1")).toEqual([app, voice, app])
  })

  it("gives the own chat alone without the trace table", () => {
    const store = new RequestStore(new Database(":memory:"))
    store.addCandidate({ id: "req-2", runId: "run-c", channel: "app", chatId: "app:c1", agentId: "pm-agent", text: "hi", now: 1 })
    expect(store.chatsOf("req-2")).toEqual([app])
    expect(store.chatsOf("req-none")).toEqual([])
  })
})

describe("the answering runs get the notes", () => {
  const notes = `${NOTES_HEAD}\nFrom app (app:c1):\n  [2026-11-27 06:34Z] pm-agent: still the old page\n${NOTES_END}`

  it("puts them under the call-back's line, indented", () => {
    const r = { id: "req-1", headline: "New Settings", text: "x", evidence: "/health 0.300.0" } as any
    const brief = callbackBrief(r, "done", notes)
    const [first, ...rest] = brief.split("\n")
    expect(first).toBe('"New Settings" (req-1) is done. Proof: /health 0.300.0')
    expect(rest.every((l) => l.startsWith("  "))).toBe(true)
    expect(brief).toContain("still the old page")
    expect(callbackBrief(r, "done")).toBe(first)
  })

  it("adds them to the wake text before the instructions", () => {
    const job = { id: "prm-1", wakeCount: 0, text: "Build it", requester: "secretary-agent", home: null, note: null } as unknown as JobRecord
    const text = wakeText(job, { maxWakes: 5 }, notes)
    expect(text).toContain(notes)
    expect(text.indexOf(notes)).toBeLessThan(text.indexOf("Continue the work now."))
    expect(wakeText(job, { maxWakes: 5 })).not.toContain(NOTES_HEAD)
  })
})
