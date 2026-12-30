import { afterEach, describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { isTalkId, TALK_OWNER, TalkLog, TalkRecordStore, TALKS_MAX, type TalkRecord } from "../src/voice/live/talk-records"
import { HUB_TALKS_PATH, hubTalksReply, isHubTalksPath, TALK_GONE } from "../src/daemon/hub-talks-routes"
import { memberNames, talkEnd, talkHeadline, talkLength, talksHref } from "../src/hub/talks"
import { shellPane } from "../src/hub/tasks"

// #2979: each live talk is saved when it ends and opens later from the Hub.

let dirs: string[] = []
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "talks-")); dirs.push(d); return d }

const T0 = Date.parse("2026-12-09T09:00:00Z")
function record(id: string, over: Partial<TalkRecord> = {}): TalkRecord {
  return {
    id, agent: "pm-agent", members: [{ id: "pm-agent", name: "Hakim" }], via: "orb",
    startedAt: "2026-12-09T09:00:00.000Z", endedAt: "2026-12-09T09:02:00.000Z", reason: "close_requested",
    lines: [{ at: "2026-12-09T09:00:05.000Z", speaker: TALK_OWNER, name: "You", text: "Hello" }],
    ...over,
  }
}

describe("TalkLog", () => {
  it("keeps who spoke in order with times, joins one speaker's words, and keeps a guest who left", () => {
    let now = T0
    const log = new TalkLog({ id: "pm-agent", name: "Hakim" }, () => now)
    log.add(TALK_OWNER, "You", "  Hakim, what is next? ")
    now += 2_000
    log.add("pm-agent", "Hakim", "The release.")
    log.add("pm-agent", "Hakim", "Then the review.")
    log.join({ id: "marketing-agent", name: "Nadia" })
    log.join({ id: "marketing-agent", name: "Nadia" })
    now += 3_000
    log.add("marketing-agent", "Nadia", "I agree.")
    log.add(TALK_OWNER, "You", "   ")
    now += 1_000
    const r = log.record({ id: "live-abcd1234", agent: "pm-agent", via: "phone", reason: "agent_ended" })
    expect(r.members).toEqual([{ id: "pm-agent", name: "Hakim" }, { id: "marketing-agent", name: "Nadia" }])
    expect(r.lines).toEqual([
      { at: "2026-12-09T09:00:00.000Z", speaker: "owner", name: "You", text: "Hakim, what is next?" },
      { at: "2026-12-09T09:00:02.000Z", speaker: "pm-agent", name: "Hakim", text: "The release. Then the review." },
      { at: "2026-12-09T09:00:05.000Z", speaker: "marketing-agent", name: "Nadia", text: "I agree." },
    ])
    expect(r).toMatchObject({ startedAt: "2026-12-09T09:00:00.000Z", endedAt: "2026-12-09T09:00:06.000Z", via: "phone", reason: "agent_ended" })
  })
})

describe("TalkRecordStore", () => {
  it("saves a talk, lists it newest first without its words, and opens it by id", () => {
    const s = new TalkRecordStore(tmp())
    expect(s.save(record("live-aaaa1111", { endedAt: "2026-12-09T09:02:00.000Z" }))).toBe(true)
    expect(s.save(record("live-bbbb2222", { endedAt: "2026-12-09T10:00:00.000Z" }))).toBe(true)
    expect(s.list().map((t) => t.id)).toEqual(["live-bbbb2222", "live-aaaa1111"])
    expect(s.list()[0]).toMatchObject({ lines: 1 })
    expect(s.get("live-aaaa1111")?.lines[0].text).toBe("Hello")
    expect(s.get("live-none0000")).toBeNull()
  })

  it("lists a talk where the owner was not heard, marked so (#3911)", () => {
    const s = new TalkRecordStore(tmp())
    expect(s.save(record("live-cccc3333", { lines: [] }))).toBe(true)
    expect(s.list()).toMatchObject([{ id: "live-cccc3333", lines: 0, heard: false }])
    s.save(record("live-cccc3333", { lines: [{ at: new Date(T0).toISOString(), speaker: "pm-agent", name: "Hakim", text: "I can't hear you." }] }))
    expect(s.list()).toMatchObject([{ lines: 1, heard: false }])
    s.save(record("live-cccc3333"))
    expect(s.list()).toMatchObject([{ heard: true }])
  })

  it("skips a bad id; never reads outside its folder", () => {
    const dir = tmp()
    const s = new TalkRecordStore(dir)
    expect(s.save(record("../etc/passwd"))).toBe(false)
    expect(readdirSync(dir)).toEqual([])
    expect(isTalkId("live-../../x")).toBe(false)
    expect(s.get("../talks")).toBeNull()
  })

  it("drops talks past 90 days and past the count limit when a new one is saved", () => {
    const dir = tmp()
    const s = new TalkRecordStore(dir, () => T0)
    s.save(record("live-old00000"))
    const old = (T0 - 91 * 86_400_000) / 1000
    utimesSync(join(dir, "live-old00000.json"), old, old)
    s.save(record("live-new00000"))
    expect(existsSync(join(dir, "live-old00000.json"))).toBe(false)
    expect(existsSync(join(dir, "live-new00000.json"))).toBe(true)
    expect(TALKS_MAX).toBe(500)
  })
})

describe("the talks route (owner only, read only)", () => {
  it("lists, opens one, 404s an unknown or bad id, refuses writes", () => {
    const s = new TalkRecordStore(tmp())
    s.save(record("live-dddd4444"))
    expect(isHubTalksPath(HUB_TALKS_PATH)).toBe(true)
    expect(isHubTalksPath(`${HUB_TALKS_PATH}/live-dddd4444`)).toBe(true)
    expect(isHubTalksPath("/api/admin/wall/talksx")).toBe(false)
    expect(hubTalksReply("GET", HUB_TALKS_PATH, s).body.talks).toHaveLength(1)
    expect(hubTalksReply("GET", `${HUB_TALKS_PATH}/live-dddd4444`, s)).toMatchObject({ status: 200, body: { talk: { id: "live-dddd4444" } } })
    expect(hubTalksReply("GET", `${HUB_TALKS_PATH}/live-zzzz9999`, s)).toEqual({ status: 404, body: { error: TALK_GONE } })
    expect(hubTalksReply("GET", `${HUB_TALKS_PATH}/..%2Fx`, s).status).toBe(404)
    expect(hubTalksReply("POST", HUB_TALKS_PATH, s).status).toBe(405)
  })
})

describe("the Hub's Talks pane, as data", () => {
  it("the link the daemon logs opens the pane on that talk", () => {
    expect(talksHref("live-dddd4444")).toBe("#page=home&pane=talks&open=live-dddd4444")
    expect(shellPane(new URLSearchParams("page=home&pane=talks&open=live-dddd4444"))).toEqual({ pane: "talks", open: "live-dddd4444", project: null, by: null })
  })

  it("names, length and end in plain words", () => {
    expect(memberNames([{ id: "a", name: "Hakim" }, { id: "b", name: "Nadia" }, { id: "c", name: "Yasmin" }])).toBe("Hakim, Nadia and Yasmin")
    expect(talkHeadline({ agent: "pm-agent", members: [] })).toBe("Talk with pm-agent")
    expect(talkLength("2026-12-09T09:00:00Z", "2026-12-09T09:00:40Z")).toBe("40 s")
    expect(talkLength("2026-12-09T09:00:00Z", "2026-12-09T10:05:00Z")).toBe("1 h 5 min")
    expect(talkEnd("agent_ended")).toBe("The agent ended it and kept working")
    expect(talkEnd("whatever")).toBe("It ended")
  })
})
