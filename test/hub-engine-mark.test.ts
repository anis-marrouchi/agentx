// The side menu's engine popover actions (#2101 restore, R28f): Chat, Open
// run, Pause / Resume and Stop run, the status bar's quick actions.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { EngineActions, engineActions, engineFacts, stopRunUrl } from "../src/hub/shell/EngineMark"
import type { HaRow } from "../src/daemon/ui/pages/hub-agents"

const row = (over: Partial<HaRow> = {}): HaRow => ({
  id: "ada", name: "Ada", node: "mac", nodeUrl: "http://127.0.0.1:18800", color: null, face: "AD", state: "working",
  line: "", ageMs: 0, unread: 0, taskId: "t-1", runs: 1, today: 1, ...over,
} as HaRow)
const ids = (r: HaRow, owner: boolean, paused = false) => engineActions(r, owner, paused).map((a) => a.id + ":" + a.label)

describe("engine card facts (#2641)", () => {
  const NOW = Date.parse("2026-12-03T06:00:00Z")
  const facts = (r: HaRow) => engineFacts(r, NOW).map((f) => f.label + ": " + f.value)
  it("a working agent: state, its request, how long it has run, model, computer", () => {
    expect(facts(row({ line: "Restyle the phone app", startedAt: NOW - 12 * 60_000, model: "claude-opus-5-5", tier: "claude-code" }))).toEqual([
      "State: Working", "Working on: Restyle the phone app", "Running for: 12m", "Model: opus-5.5", "Computer: mac",
    ])
  })
  it("waiting on you: says what it asks; no run time", () => {
    expect(facts(row({ state: "needs", taskId: "", line: "Approve the release?", tier: "codex-cli" }))).toEqual([
      "State: Waiting on you", "Asks: Approve the release?", "Model: The engine's default", "Computer: mac",
    ])
  })
  it("idle: its last answer, and nothing for an empty line or a missing start or computer", () => {
    expect(facts(row({ state: "idle", taskId: "", line: "Reviewed", node: "", tier: "claude-code" }))).toEqual([
      "State: Idle", "Last answer: Reviewed", "Model: The engine's default",
    ])
    expect(facts(row({ state: "working", line: "", tier: "claude-code" }))).toEqual([
      "State: Working", "Model: The engine's default", "Computer: mac",
    ])
  })
  it("a run on another engine than the one set: says what is set and why (Anis 2026-12-07)", () => {
    expect(facts(row({ state: "idle", taskId: "", node: "", tier: "claude-code", model: "claude-opus-5-5", setTier: "antigravity-cli", setModel: "gemini-4-neon-high", moved: "antigravity held (gemini_seven_day)" }))).toEqual([
      "State: Idle", "Model: opus-5.5", "Set to: Antigravity · gemini-4-neon-high", "Why: antigravity held (gemini_seven_day)",
    ])
  })
  it("the run time keeps its full start in a title", () => {
    const run = engineFacts(row({ startedAt: NOW - 90 * 60_000 }), NOW).find((f) => f.label === "Running for")!
    expect(run.value).toBe("1h")
    expect(run.at).toBe(NOW - 90 * 60_000)
  })
})

describe("engine popover actions", () => {
  it("a running agent, for the owner: Chat, Open run, Pause, Stop run", () => {
    expect(ids(row(), true)).toEqual(["chat:Chat", "run:Open run", "hold:Pause", "stop:Stop run"])
  })
  it("a paused agent offers Resume", () => {
    expect(ids(row({ state: "idle", taskId: "" }), true, true)).toEqual(["chat:Chat", "hold:Resume"])
  })
  it("not the owner: no Pause / Resume", () => {
    expect(ids(row(), false)).toEqual(["chat:Chat", "run:Open run", "stop:Stop run"])
  })
  it("working with no run id yet: no Open run, no Stop run", () => {
    expect(ids(row({ taskId: "" }), true)).toEqual(["chat:Chat", "hold:Pause"])
  })
  it("Open run is the row's Task page, Chat its chat", () => {
    const [chat, run] = engineActions(row(), true, false)
    expect(chat.href).toBe("#page=chat&agent=ada")
    expect(run.href).toContain("page=task")
    expect(run.href).toContain("task=t-1")
  })
  it("Stop run goes to the machine that holds the run, as the Live page does", () => {
    expect(stopRunUrl("http://127.0.0.1:18800")).toBe("/api/admin/wall/live/pause?node=http%3A%2F%2F127.0.0.1%3A18800")
  })
  it("draws one button per action, Stop run unarmed", () => {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(EngineActions, { r: row(), owner: false, onChat: () => {} })))
    expect(html).toContain('data-engine-act="chat"')
    expect(html).toMatch(/data-engine-act="run"[^>]*>Open run</)
    expect(html).toMatch(/data-engine-act="stop"[^>]*>Stop run</)
    expect(html).not.toContain('data-engine-act="hold"')
  })
})
