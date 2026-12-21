// #2108 part 2: the agent Chat shows the agent's spoken turns and the
// "talk to" switches between its typed turns, by time, with a mic mark; no
// Voice group in the side menu (Hakim, #2700 review).
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { VOICE_THREAD_PATH } from "../src/daemon/hub-voice-thread-api"
import {
  VOICE_THREAD_URL, mergeByTime, spokenItems, spokenLength, switchLine, unreachableLine, voiceThreadUrl,
  type VoiceItem, type VoicePage,
} from "../src/hub/shell/voice-thread"
import { SpokenHead, SpokenTurn } from "../src/hub/shell/SpokenTurns"
import { TooltipProvider } from "../src/hub/ui"

const voice = (id: string, at: number, over: Partial<Extract<VoiceItem, { kind: "voice" }>> = {}): VoiceItem => ({
  kind: "voice", id, at, status: "completed", durationMs: 4200, question: "what is left?", answerPreview: "Two items.", answerChars: 10, error: null,
  taskPath: `/tasks/${id}?agent=secretary&channel=voice`, ...over,
})
const chat = (id: string, at: number, via: "voice" | null): VoiceItem => ({
  kind: "chat", id, at, role: "user", content: "from the phone", via, status: "done", conversationId: "c1",
})
const sw = (id: string, at: number, direction: "to" | "from", other = "ops", peer: string | null = null): VoiceItem => ({
  kind: "switch", id, at, direction, other, peer,
})
const page = (items: VoiceItem[], over: Partial<VoicePage> = {}): VoicePage => ({ agent: "secretary", peer: null, items, next: null, unreachable: null, ...over })
const name = (id: string) => ({ ops: "Ops", secretary: "Secretary" })[id] ?? id
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(TooltipProvider, null, el))

describe("what the Chat takes from the voice thread", () => {
  it("reads the part 1 route, one page at a time", () => {
    expect(VOICE_THREAD_URL).toBe(VOICE_THREAD_PATH)
    expect(voiceThreadUrl("secretary")).toBe("/api/hub/voice-thread?agent=secretary&limit=20")
    expect(voiceThreadUrl("secretary", "1700")).toBe("/api/hub/voice-thread?agent=secretary&limit=20&before=1700")
  })
  it("keeps spoken turns, phone turns said aloud and switches; leaves typed phone turns out", () => {
    const got = spokenItems([page([voice("v1", 30), chat("m:1", 20, "voice"), chat("m:2", 10, null), sw("s1", 5, "to")])])
    expect(got.map((x) => x.id)).toEqual(["s1", "m:1", "v1"])
  })
  it("pages are merged oldest first, a row seen on two pages once", () => {
    const got = spokenItems([page([voice("v3", 30), voice("v2", 20)]), page([voice("v2", 20), voice("v1", 10)])])
    expect(got.map((x) => x.id)).toEqual(["v1", "v2", "v3"])
  })
})

describe("spoken and typed turns in one list by time", () => {
  const msgs = [{ seq: 1, createdAt: 100 }, { seq: 2, createdAt: 300 }, { seq: 3 }]
  it("places each spoken item between the typed turns around it", () => {
    const rows = mergeByTime(msgs, spokenItems([page([voice("v1", 50), voice("v2", 200), voice("v3", 400)])]))
    expect(rows.map((r) => (r.kind === "message" ? `m${r.m.seq}` : r.item.id))).toEqual(["v1", "m1", "v2", "m2", "m3", "v3"])
  })
  it("a message just sent (no time yet) keeps its place; the thread's order never changes", () => {
    const rows = mergeByTime([{ seq: 1, createdAt: 500 }, { seq: 2, createdAt: 100 }], [])
    expect(rows.map((r) => (r.kind === "message" ? r.i : -1))).toEqual([0, 1])
  })
  it("no typed thread: the spoken turns alone", () => {
    expect(mergeByTime([], spokenItems([page([voice("v1", 1)])])).map((r) => r.kind)).toEqual(["spoken"])
  })
})

describe("the words", () => {
  it("length of a turn", () => {
    expect(spokenLength(4200)).toBe("4 s")
    expect(spokenLength(65_000)).toBe("1 min 5 s")
    expect(spokenLength(120_000)).toBe("2 min")
    expect(spokenLength(null)).toBe("")
  })
  it("switch dividers name both ends, by display name", () => {
    expect(switchLine(sw("s", 1, "to") as Extract<VoiceItem, { kind: "switch" }>, name)).toBe("Now talking to Ops")
    expect(switchLine(sw("s", 1, "to", "atlas", "studio") as Extract<VoiceItem, { kind: "switch" }>, name)).toBe("Now talking to atlas on studio")
    expect(switchLine(sw("s", 1, "from", "secretary") as Extract<VoiceItem, { kind: "switch" }>, name)).toBe("From Secretary, by voice")
  })
  it("a computer that did not answer is said, not an empty thread", () => {
    expect(unreachableLine("Atlas", "studio")).toBe("Atlas's spoken turns are on studio, which cannot be reached now.")
  })
})

describe("the parts", () => {
  it("a spoken turn: question with the mic mark and its length, the answer, Open task", () => {
    const out = html(createElement(SpokenTurn, { item: voice("t-1", Date.now(), { answerChars: 40 }), agentId: "secretary", name }))
    expect(out).toContain('data-shell="spoken-mark"')
    expect(out).toContain("Spoken,")
    expect(out).toContain("4 s")
    expect(out).toContain("what is left?")
    expect(out).toContain("Two items.…")
    expect(out).toContain('href="#page=task&amp;task=t-1&amp;agent=secretary&amp;node="')
  })
  it("a turn on another computer has no Open task; a failed one shows its error", () => {
    const out = html(createElement(SpokenTurn, { item: voice("t-2", Date.now(), { taskPath: null, error: "the run failed" }), agentId: "atlas", name }))
    expect(out).not.toContain("open-task")
    expect(out).toContain("the run failed")
  })
  it("a turn still running says so", () => {
    expect(html(createElement(SpokenTurn, { item: voice("t-3", Date.now(), { status: "running" }), agentId: "secretary", name }))).toContain("Thinking…")
  })
  it("a switch to a local agent is a divider with Open; to a remote one, no button", () => {
    const local = html(createElement(SpokenTurn, { item: sw("s1", 1, "to"), agentId: "secretary", name, onSwitch: () => {} }))
    expect(local).toContain('role="separator"')
    expect(local).toContain("Open Ops")
    const remote = html(createElement(SpokenTurn, { item: sw("s2", 1, "to", "atlas", "studio"), agentId: "secretary", name, onSwitch: () => {} }))
    expect(remote).not.toContain("voice-switch-open")
  })
  it("the head: Older spoken turns, and Retry for a computer that did not answer (#2700 F2)", () => {
    const out = html(createElement(SpokenHead, { agentName: "Atlas", unreachable: { peer: "studio", error: "timeout" }, older: true, loadingOlder: false, onOlder: () => {}, onRetry: () => {} }))
    expect(out).toContain("Older spoken turns")
    expect(out).toContain("cannot be reached now")
    expect(out).toContain("Retry")
    expect(html(createElement(SpokenHead, { agentName: "Ops", unreachable: null, older: false, loadingOlder: false, onOlder: () => {}, onRetry: () => {} }))).toBe("")
  })
})
