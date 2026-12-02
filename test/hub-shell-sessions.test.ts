// The Sessions page in the React simple shell (#2457): the old Hub's
// #page=live (wall-live.client.ts) as a centre pane, its data side
// (src/hub/sessions.ts) and the menu wiring.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SHELL_MORE } from "../src/hub/shell"
import { shellPane } from "../src/hub/tasks"
import {
  activityText, cliItems, comingUp, dur, liveActUrl, machineState, pausedItems, runPageHref, stageItems, stopperName, workItems,
  type SessionsSnapshot,
} from "../src/hub/sessions"
import { SessionsBody } from "../src/hub/pages/ShellSessions"

const NOW = Date.parse("2026-12-02T10:00:00Z")
const LIVE: SessionsSnapshot = {
  nodes: [
    {
      name: "this-mac", url: "http://127.0.0.1:18800", reachable: true, uptimeSec: 3 * 3600 + 300, inflight: 1,
      restart: { state: "none" },
      space: { topic: "Plan the launch", startedAt: "2026-12-02T09:50:00Z", agents: ["writer", "editor"] },
      attachSessions: [{ session: "s1", project: "site", agentIds: ["writer"], mode: "notify", lastSeenAt: NOW - 60_000, pending: 2 }],
      stoppedTasks: [{ id: "t-old", agentId: "editor", state: "stopped", stoppedAt: "2026-12-02T09:00:00Z", stoppedBy: "owner", request: "Edit the page", resumable: true, plan: { author: "agent", text: "Step 1 then 2" } }],
      crons: [
        { id: "daily-digest", enabled: true, agent: "writer", nextRun: "2026-12-02T11:00:00Z" },
        { id: "off", enabled: false, agent: "writer", nextRun: "2026-12-02T10:30:00Z" },
        { id: "past", enabled: true, agent: "writer", nextRun: "2026-12-02T09:00:00Z" },
      ],
      agents: [
        { id: "writer", name: "Writer", runningTasks: [{ id: "run-1", traceId: "tr-1", messagePreview: "Draft the post", channel: "telegram", startedAt: "2026-12-02T09:58:00Z", lastActivity: "→ Read(file)" }] },
        { id: "editor", name: "Editor", runningTasks: [{ id: "run-2", messagePreview: "Nightly check", channel: "cron", sender: "cron:nightly", startedAt: "2026-12-02T09:59:00Z" }] },
      ],
    },
    { name: "box", url: "http://box:18800", reachable: false, error: "timed out", agents: [{ id: "ops", runningTasks: [{ id: "x" }] }] },
  ],
}

describe("the Sessions pane's data side", () => {
  it("lists Spaces first, then the runs at work newest first, and leaves out machines that do not answer", () => {
    expect(stageItems(LIVE).map((s) => [s.kind, s.title, s.here])).toEqual([["space", "Plan the launch", true]])
    const w = workItems(LIVE)
    expect(w.map((x) => x.run.id)).toEqual(["run-2", "run-1"])
    expect(w[0].job).toBe("nightly")
    expect(w[1].job).toBe("")
  })
  it("says a run's last line in words", () => {
    expect(activityText({ id: "a", lastActivity: "→ Read(file)" })).toBe("Using Read")
    expect(activityText({ id: "a", lastActivity: "← [error] boom" })).toBe("Tool error: boom")
    expect(activityText({ id: "a" })).toBe("Starting…")
    expect(activityText({ id: "a", workflow: { step: "build" } })).toBe("Workflow step: build")
  })
  it("opens a run's Task page with its node, trace and ask", () => {
    const h = new URLSearchParams(runPageHref(LIVE.nodes![0].agents![0].runningTasks![0], "writer", "http://127.0.0.1:18800").slice(1))
    expect(Object.fromEntries(h)).toMatchObject({ page: "task", task: "run-1", run: "run-1", agent: "writer", node: "http://127.0.0.1:18800", trace: "tr-1", ask: "Draft the post", ch: "telegram" })
  })
  it("lists paused tasks, the next enabled jobs, and says the owner paused it as you", () => {
    expect(pausedItems(LIVE).map((x) => x.t.id)).toEqual(["t-old"])
    expect(comingUp(LIVE, NOW).map((x) => x.id)).toEqual(["daily-digest"])
    expect(stopperName("owner:dashboard")).toBe("you")
    expect(stopperName("coo")).toBe("coo")
  })
  it("says each machine's state, and durations as the old page did", () => {
    expect(machineState(LIVE.nodes![0])).toEqual({ down: false, text: "up 3 h 5 min" })
    expect(machineState(LIVE.nodes![1])).toEqual({ down: true, text: "unreachable" })
    expect(dur(42_000)).toBe("42 s")
    expect(dur(12 * 60_000)).toBe("12 min")
  })
  it("turns what Find CLI sessions found into rows to connect", () => {
    const rows = cliItems({ sessions: [{ id: "s9", label: "/Users/me/site/" }], processes: [{ runtime: "codex", pid: 42, started: "09:00" }] })
    expect(rows.map((r) => r.name)).toEqual(["Claude Code in site", "codex"])
    expect(rows[1].body).toMatchObject({ id: "codex:42:09:00", pid: 42 })
  })
  it("writes to the old page's routes, on the machine that holds the item", () => {
    expect(liveActUrl("restart-cancel", "http://box:18800")).toBe("/api/admin/wall/live/restart-cancel?node=http%3A%2F%2Fbox%3A18800")
  })
})

describe("the Sessions pane", () => {
  // The pane reads the real clock; pin it to NOW so "coming up" (next run 11:00Z) stays in the future.
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }) })
  afterEach(() => { vi.useRealTimers() })
  const html =(live?: SessionsSnapshot, error: string | null = null) =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(SessionsBody, { live, error, onRetry: () => {} })))
  it("draws each section in reading order", () => {
    const out = html(LIVE)
    const at = (s: string) => out.indexOf('data-sessions="' + s + '"')
    expect(at("stage")).toBeGreaterThan(-1)
    expect(at("stage")).toBeLessThan(at("running"))
    expect(at("running")).toBeLessThan(at("paused"))
    expect(at("paused")).toBeLessThan(at("machines"))
    expect(at("machines")).toBeLessThan(at("next"))
    expect(out).toContain('data-ss-run="run-1"')
    expect(out).toContain("Job nightly")
    expect(out).toContain('data-ss-act="resume"')
    expect(out).toContain('data-ss-act="restart"')
    expect(out).toContain('data-ss-attached="s1"')
    expect(out).toContain("timed out. Its controls come back when it answers.")
    expect(out).toContain('data-ss-next="daily-digest"')
  })
  it("shows a skeleton while loading, and an error with Try again", () => {
    expect(html(undefined)).toContain('aria-busy="true"')
    const err = html(undefined, "the computer did not answer")
    expect(err).toContain("Could not read the live sessions")
    expect(err).toContain("Try again")
  })
  it("says so when nothing runs", () => {
    expect(html({ nodes: [] })).toContain("No session or job is running")
  })
})

describe("the Sessions menu wiring", () => {
  it("the menu item opens the pane, and the hash selects it", () => {
    expect(SHELL_MORE.sessions?.href).toBe("#page=home&pane=sessions")
    expect(shellPane(new URLSearchParams("page=home&pane=sessions")).pane).toBe("sessions")
  })
})
