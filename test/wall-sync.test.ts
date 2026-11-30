import { describe, expect, it } from "vitest"
import { SYNC_DEBOUNCE_MS, SYNC_MIN_GAP_MS, SYNC_NO_STREAM_MS, SYNC_SAFETY_MS, WALL_SYNC_SCRIPT } from "../src/daemon/ui/pages/wall-sync.client"
import { WALL_PAGE_SCRIPT } from "../src/daemon/ui/pages/wall.client"

// #2101 R21b: the Hub follows the live stream instead of a 60 s reload, and a
// section whose HTML did not change is not drawn again. The real script runs
// with stubbed timers and a stubbed document.

function sync() {
  const timers: { fn: () => void; ms: number }[] = []
  const intervals: { fn: () => void; ms: number }[] = []
  const listeners: Record<string, () => void> = {}
  const calls = { loadWall: 0, loadRest: 0, load: 0, render: 0, paint: 0 }
  const doc = { hidden: false, addEventListener: (t: string, f: () => void) => { listeners[t] = f } }
  const S: any = { data: { syncedAt: 1 } }
  const api = new Function(
    "document", "S", "setTimeout", "setInterval", "loadWall", "loadRest", "load", "render", "fdPaintSync",
    WALL_SYNC_SCRIPT + "\nreturn { syncSig, syncPlan, syncKey, setHtml, syncOnSnapshot, syncOnReconnect, syncPaintLine, syncStreamOff, SYNC };",
  )(
    doc, S,
    (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length },
    (fn: () => void, ms: number) => { intervals.push({ fn, ms }); return intervals.length },
    () => { calls.loadWall++; return Promise.resolve() },
    () => { calls.loadRest++ },
    () => { calls.load++ },
    () => { calls.render++ },
    () => { calls.paint++ },
  )
  return { api, timers, intervals, listeners, calls, doc, S }
}

const live = (...ids: string[]) => ({ nodes: [{ name: "mac", agents: [{ id: "a", runningTasks: ids.map((id) => ({ id })) }, { id: "b" }] }] })

describe("Hub sync follows the live stream (#2101 R21b)", () => {
  it("has no 60 s reload left in the Hub page script", () => {
    expect(WALL_PAGE_SCRIPT).not.toMatch(/load\(\);\s*\}\s*,\s*60000\)/)
    expect(WALL_PAGE_SCRIPT).toContain("syncOnSnapshot(S.live)")
  })

  it("reads the running work on every machine as one sorted signature", () => {
    const { api } = sync()
    expect(api.syncSig(live("t2", "t1"))).toBe("mac/t1,mac/t2")
    expect(api.syncSig(live())).toBe("")
    expect(api.syncSig(null)).toBe("")
  })

  it("plans a read only when the running work changed, after a pause and a minimum gap", () => {
    const { api } = sync()
    expect(api.syncPlan(null, "x", 0, 100000)).toBe(-1) // the first snapshot only notes it
    expect(api.syncPlan("x", "x", 0, 100000)).toBe(-1)
    expect(api.syncPlan("x", "y", 0, 100000)).toBe(SYNC_DEBOUNCE_MS)
    expect(api.syncPlan("x", "y", 100000, 101000)).toBe(SYNC_MIN_GAP_MS - 1000)
  })

  it("reads the feed once when a run starts or ends, not on every snapshot", () => {
    const { api, timers, calls } = sync()
    api.SYNC.lastAt = 0
    api.syncOnSnapshot(live("t1"))
    api.syncOnSnapshot(live("t1"))
    expect(timers).toHaveLength(0)
    api.syncOnSnapshot(live("t1", "t2"))
    api.syncOnSnapshot(live("t2"))
    expect(timers).toHaveLength(1) // one read for a burst of changes
    timers[0].fn()
    expect(calls.loadWall).toBe(1)
    expect(calls.loadRest).toBe(0) // the side reads wait for their 5 min
  })

  it("with the stream open, keeps a safety read every 5 min, not every minute, and none while the tab is hidden", () => {
    const { api, intervals, calls, doc, S } = sync()
    S.liveEs = {}
    expect(intervals).toHaveLength(1)
    intervals[0].fn()
    expect(calls.load).toBe(0) // the page just read everything
    api.SYNC.lastAt = Date.now() - SYNC_NO_STREAM_MS
    intervals[0].fn()
    expect(calls.load + calls.loadWall).toBe(0) // a minute is nothing while the stream is open
    api.SYNC.lastAt = Date.now() - SYNC_SAFETY_MS
    doc.hidden = true
    intervals[0].fn()
    expect(calls.load).toBe(0)
    doc.hidden = false
    intervals[0].fn()
    expect(calls.load).toBe(1)
  })

  it("with no stream (narrow screen, or down), reads the feed alone every minute", () => {
    const { api, intervals, calls } = sync()
    intervals[0].fn()
    expect(calls.loadWall).toBe(0)
    api.SYNC.lastAt = Date.now() - SYNC_NO_STREAM_MS
    intervals[0].fn()
    expect(calls.loadWall).toBe(1)
    expect(calls.load).toBe(0) // not the side reads: they keep their 5 min
    expect(calls.loadRest).toBe(0)
  })

  it("reads at once when the tab comes back after a while", () => {
    const { api, listeners, calls } = sync()
    listeners.visibilitychange()
    expect(calls.loadWall).toBe(0)
    api.SYNC.lastAt = Date.now() - SYNC_SAFETY_MS
    listeners.visibilitychange()
    expect(calls.loadWall).toBe(1)
  })

  it("reads the feed at once when the stream comes back after a daemon restart, and clears 'Not synced since'", async () => {
    const { api, timers, calls, S } = sync()
    api.syncOnSnapshot(live("t1"))
    // A read failed while the daemon was down; the work running is the same after.
    S.loadFailed = true
    api.syncOnReconnect(live("t1"))
    expect(calls.loadWall).toBe(1)
    expect(timers.length).toBe(0)
    await Promise.resolve(); await Promise.resolve()
    expect(S.loadFailed).toBe(false)
    expect(calls.paint).toBeGreaterThan(0)
  })

  it("on reconnect, a read already planned is replaced, not doubled", () => {
    const { api, timers, calls } = sync()
    api.syncOnSnapshot(live("t1"))
    api.syncOnSnapshot(live("t1", "t2"))
    expect(timers.length).toBe(1)
    api.syncOnReconnect(live("t1", "t2"))
    expect(calls.loadWall).toBe(1)
    expect(api.SYNC.timer).toBe(null)
    // The next snapshot with the same work plans nothing more.
    api.syncOnSnapshot(live("t1", "t2"))
    expect(timers.length).toBe(1)
    expect(calls.loadWall).toBe(1)
  })

  it("a dropped stream that is then closed on purpose stops saying 'Reconnecting' (narrow screen, tab hidden)", () => {
    const { api, calls, S } = sync()
    S.liveDown = true
    api.syncStreamOff()
    expect(S.liveDown).toBe(false)
    expect(calls.paint).toBe(1)
    // Not down: nothing to clear, nothing painted.
    api.syncStreamOff()
    expect(calls.paint).toBe(1)
  })

  it("the page clears the drop when it closes a stream it no longer wants", () => {
    expect(WALL_PAGE_SCRIPT).toMatch(/\} else if \(!want\) \{[\s\S]*?S\.liveEs\.close\(\)[\s\S]*?syncStreamOff\(\);\s*\}/)
  })

  it("a first load that succeeds after a failure paints the sync line again", () => {
    expect(WALL_PAGE_SCRIPT).toMatch(/await loadWall\(\);[\s\S]{0,200}var was = S\.loadFailed;\s*S\.loadFailed = false;\s*if \(was\) syncPaintLine\(\);/)
  })

  it("the page calls the reconnect read when a snapshot ends a drop", () => {
    expect(WALL_PAGE_SCRIPT).toMatch(/if \(S\.liveDown\) \{[^}]*syncOnReconnect\(S\.live\)/)
  })

  it("compares two feed answers without their read times", () => {
    const { api } = sync()
    const a = { syncedAt: 1, nodes: [{ name: "mac", syncedAt: 1 }], posts: [{ id: "p1", headline: "Fix" }] }
    const b = { syncedAt: 2, nodes: [{ name: "mac", syncedAt: 2 }], posts: [{ id: "p1", headline: "Fix" }] }
    expect(api.syncKey(a)).toBe(api.syncKey(b))
    expect(api.syncKey(a)).not.toBe(api.syncKey({ ...b, posts: [{ id: "p1", headline: "Fixed" }] }))
  })

  it("writes a section's HTML only when it changed", () => {
    const { api } = sync()
    let writes = 0, html = ""
    const el: any = {}
    Object.defineProperty(el, "innerHTML", { get: () => html, set: (v: string) => { writes++; html = v } })
    expect(api.setHtml(el, "<p>a</p>")).toBe(true)
    expect(api.setHtml(el, "<p>a</p>")).toBe(false)
    expect(api.setHtml(el, "<p>b</p>")).toBe(true)
    expect(writes).toBe(2)
    expect(api.setHtml(null, "x")).toBe(false)
  })
})
