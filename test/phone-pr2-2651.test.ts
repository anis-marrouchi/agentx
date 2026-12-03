import { describe, expect, it, vi } from "vitest"
import { haListHtml, hubAgentRows } from "../src/daemon/ui/pages/hub-agents"
import { hubWaitingCount } from "../src/daemon/hub-agents-api"
import { liveWorkCount, ltAge, ltEsc, ltIsPath, ltPlain, ltTitle, type LtNode } from "../src/daemon/ui/pages/wall-tree"
import { pushBridgeCaller } from "../src/daemon/push-bridge"
import { APP_DESK_SCRIPT } from "../src/daemon/ui/pages/app-desk.client"
import { APP_ALERTS_SCRIPT } from "../src/daemon/ui/pages/app-alerts.client"
import { APP_AGENTS_SCRIPT } from "../src/daemon/ui/pages/app-agents.client"
import { renderWallPage } from "../src/daemon/ui/pages/wall"

// #2651 PR 2: the phone shows the desktop's Needs you number, the Desk its
// last-known state, and plain words in Alerts and agent status lines.

const NOW = Date.parse("2026-12-03T12:00:00Z")
const DAY = Date.parse("2026-12-03T00:00:00Z")
const nodes: LtNode[] = [{ name: "Mac", url: "http://mac", reachable: true, agents: [{ id: "pm", name: "pm" }, { id: "coder", name: "coder" }] }]
const title = (t: Parameters<typeof ltTitle>[0]) => ltTitle(t, null)

describe("Needs you shows the desktop's number (#2651)", () => {
  const needs = [
    { key: "request:a", title: "A", agent: "pm", at: NOW - 1000 },
    { key: "request:b", title: "B", agent: "pm", at: NOW - 2000 },
    { key: "request:c", title: "C", agent: "coder", at: NOW - 3000 },
  ]
  const m = hubAgentRows(nodes, needs, NOW, DAY, title, ltPlain, liveWorkCount(nodes))

  it("counts the owner's list items, as the desktop's waitingCount does", () => {
    expect(hubWaitingCount({ count: 3, later: 0, items: [{ key: "a" }, { key: "b" }, { key: "" }, { key: "c" }] as any, errors: [] })).toBe(3)
    expect(hubWaitingCount({ count: 0, later: 0, items: [], errors: [] })).toBe(0)
  })
  it("the heading takes the server's number when given", () => {
    const h = haListHtml(m, "", { needs: true }, ltEsc, ltAge, { needs: 95 })
    expect(h).toContain('<span class="ha__ht">Needs you</span><span class="ha__hn" data-n="95">95</span>')
  })
  it("without it, the heading counts the rows as before", () => {
    const h = haListHtml(m, "", { needs: true }, ltEsc, ltAge, {})
    expect(h).toContain('<span class="ha__ht">Needs you</span><span class="ha__hn" data-n="2">2</span>')
  })
  it("the phone passes `waiting` from /api/app/hub/agents", () => {
    expect(APP_AGENTS_SCRIPT).toContain("draw.needs = S.model.waiting")
  })
})

describe("agent status lines in words (#2651)", () => {
  it("never names the daemon's own sender", () => {
    expect(ltTitle({ id: "x", messagePreview: "[Job state] Before you end", sender: "system:job-wake" }, null)).toBe("A job check")
    expect(ltTitle({ id: "x", messagePreview: "", sender: "system:job-wake" }, null)).toBe("A run")
  })
  it("a job wake-up says it is back on open work", () => {
    expect(ltTitle({ id: "x", messagePreview: "[agentx:job-wake id=prm-1] The daemon started this run", sender: "system:job-wake" }, null)).toBe("Back on open work")
  })
  it("a bare path is not a status line", () => {
    expect(ltIsPath("/Users/me/Developer/noqta/agentx")).toBe(true)
    expect(ltIsPath("~/dev/app")).toBe(true)
    expect(ltIsPath("Open the PR for /Users/me")).toBe(false)
    expect(ltIsPath("/")).toBe(false)
    expect(ltTitle({ id: "x", messagePreview: "/Users/me/Developer/noqta/agentx", sender: "agent:pm" }, null)).toBe("From pm")
    expect(ltTitle({ id: "x", channel: "cron", chatId: "cron:/Users/me/repo", messagePreview: "" }, null)).toBe("A run")
  })
  it("keeps the old Hub's copy of ltTitle working (ltIsPath injected next to it)", () => {
    expect(renderWallPage()).toContain("function ltIsPath(")
  })
})

describe("Alerts in plain words (#2651)", () => {
  it("the relay refusal names no config key", () => {
    const r = pushBridgeCaller("", [], undefined)
    expect("error" in r && r.error).toBeTruthy()
    const msg = (r as { error: string }).error
    expect(msg).not.toMatch(/mesh\.peers|peer token|token/i)
  })
  it("offers one link to the steps when notifications cannot be on", () => {
    expect(APP_ALERTS_SCRIPT).toContain("mobile-alerts#if-something-is-wrong")
    expect(APP_ALERTS_SCRIPT).toContain("getElementById('al-help').hidden = state !== 'na'")
  })
})

describe("Desk last-known state (#2651)", () => {
  it("keeps the last desk and shows it when the computer is slow or away", () => {
    expect(APP_DESK_SCRIPT).toContain("ax-desk-last")
    expect(APP_DESK_SCRIPT).toContain("Your computer is taking too long to answer.")
    expect(APP_DESK_SCRIPT).toContain("Showing what was there at ")
    expect(APP_DESK_SCRIPT).not.toContain("Could not load the desk")
  })
  it("a failed redraw never leaves the Desk stuck loading", () => {
    expect(APP_DESK_SCRIPT).toContain(".then(function () { loading = false; }, function () { loading = false; })")
  })
  it("the script stays valid JS", () => {
    expect(() => new Function(APP_DESK_SCRIPT)).not.toThrow()
    expect(() => new Function(APP_ALERTS_SCRIPT)).not.toThrow()
  })
})

describe("Desk gives up a load that hangs (#2651 follow-up)", () => {
  // Runs the real script with a desk route that never answers until aborted,
  // as during a daemon stall: after WAIT the load is aborted, the last desk
  // message shows, and the next 15 s tick starts a new load.
  it("aborts the hung load after 8 s, says so, and tries again on the next tick", async () => {
    vi.useFakeTimers()
    try {
      const loads: Array<{ signal?: AbortSignal }> = []
      const flashes: string[] = []
      const noop = () => {}
      const panel: any = {
        hidden: false, innerHTML: "", _data: null,
        querySelector: () => null, querySelectorAll: () => [],
        insertAdjacentHTML: noop, addEventListener: noop,
      }
      const ax = {
        esc: (s: string) => s, ago: () => "", open: () => false,
        flash: (_p: unknown, text: string) => { flashes.push(text) },
        api: (_m: string, _p: string, _b: unknown, signal?: AbortSignal) => {
          loads.push({ signal })
          return new Promise((_ok, fail) => signal?.addEventListener("abort", () => fail(new Error("aborted"))))
        },
      }
      const doc = { getElementById: () => panel, querySelector: () => null, addEventListener: noop, visibilityState: "visible" }
      const win = { AXAsk: ax, addEventListener: noop }
      const store = { getItem: () => null, setItem: noop }
      const run = new Function("document", "window", "navigator", "location", "history", "localStorage",
        "setTimeout", "clearTimeout", "setInterval", "parseOpenHash", APP_DESK_SCRIPT)
      run(doc, win, { onLine: true }, { hash: "" }, { replaceState: noop }, store,
        globalThis.setTimeout, globalThis.clearTimeout, globalThis.setInterval, () => null)

      expect(loads).toHaveLength(1)
      expect(loads[0].signal).toBeInstanceOf(AbortSignal)
      await vi.advanceTimersByTimeAsync(7_999)
      expect(loads[0].signal!.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(loads[0].signal!.aborted).toBe(true)
      expect(flashes).toEqual(["Your computer is taking too long to answer. Trying again."])
      // The 15 s tick is no longer blocked by the hung load.
      await vi.advanceTimersByTimeAsync(15_000 - 8_000)
      expect(loads).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
