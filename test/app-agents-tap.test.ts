import { describe, expect, it, vi } from "vitest"
import { APP_AGENTS_SCRIPT } from "../src/daemon/ui/pages/app-agents.client"
import { agTapOpens } from "../src/daemon/ui/pages/app-agents-logic"
import { hubAgentRows, type HaModel, type HaRow } from "../src/daemon/ui/pages/hub-agents"
import { liveWorkCount, type LtNode } from "../src/daemon/ui/pages/wall-tree"

// The phone's Agents tab (#2874): a tap on a working agent opens the run it
// is on, not an empty new chat.

const NOW = Date.parse("2026-12-01T09:00:00Z")
const row = (id: string, state: HaRow["state"], extra: Partial<HaRow> = {}): HaRow => ({
  id, name: id.toUpperCase(), node: "mac", nodeUrl: "http://mac", color: null, face: "X", state, line: id + " line",
  ageMs: 0, unread: 0, taskId: "", runs: 0, today: 0, ...extra,
})

describe("agTapOpens", () => {
  it("opens a working row's App chat run as its conversation", () => {
    expect(agTapOpens(row("coder", "working", { taskId: "t1", chatId: "app:c1" }))).toEqual({ kind: "conversation", id: "c1" })
  })
  it("opens a working row's run from any other channel in the Live sheet", () => {
    expect(agTapOpens(row("coder", "working", { taskId: "t1", chatId: "a2a:pm:coder:dlg-1" }))).toEqual({ kind: "run", id: "t1" })
    expect(agTapOpens(row("coder", "working", { taskId: "t1" }))).toEqual({ kind: "run", id: "t1" })
    expect(agTapOpens(row("coder", "working", { taskId: "t1", chatId: "app:" }))).toEqual({ kind: "run", id: "t1" })
  })
  it("opens a new chat for rows not working, and a working row with no run", () => {
    for (const s of ["idle", "done", "needs", "failed"] as const) expect(agTapOpens(row("pm", s, { chatId: "app:c1", taskId: "t1" })).kind).toBe("new")
    expect(agTapOpens(row("coder", "working")).kind).toBe("new")
  })
})

describe("the working row carries its run's chat (#2874)", () => {
  it("has the run's chatId and its channel said plainly; an idle row has neither", () => {
    const nodes = [{
      name: "mac", url: "http://mac", reachable: true,
      agents: [
        { id: "coder", name: "Coder", runningTasks: [{ id: "t1", channel: "app", chatId: "app:c1", messagePreview: "fix the tab", startedAt: new Date(NOW - 60_000).toISOString() }] },
        { id: "pm", name: "PM" },
      ],
    }] as unknown as LtNode[]
    const m = hubAgentRows(nodes, [], NOW, NOW - 3_600_000, (t) => t.messagePreview || "", (s) => String(s), liveWorkCount(nodes))
    const coder = m.rows.find((r) => r.id === "coder")!
    expect(coder).toMatchObject({ state: "working", taskId: "t1", chatId: "app:c1", channel: "App chat" })
    const pm = m.rows.find((r) => r.id === "pm")!
    expect(pm.chatId).toBeUndefined()
    expect(pm.channel).toBeUndefined()
  })
})

// Runs the real Agents script against a small fake page: one tap on a row,
// then what it opened.
async function tap(model: HaModel, id: string, conv: { ok: boolean } = { ok: true }) {
  let onClick: ((ev: unknown) => void) | null = null
  const el = () => ({
    className: "", innerHTML: "", id: "", setAttribute() {}, textContent: "",
    addEventListener(type: string, fn: (ev: unknown) => void) { if (type === "click") onClick = fn },
  })
  const panel = { hidden: false, querySelector: () => null, appendChild() {}, insertBefore() {} }
  const chatTab = { click: vi.fn() }
  const document = {
    visibilityState: "visible",
    getElementById: (k: string) => (k === "panel-agents" ? panel : k === "tab-chat" ? chatTab : null),
    createElement: el,
    addEventListener() {},
  }
  const window = {
    addEventListener() {},
    AXChat: { open: vi.fn(), with: vi.fn(), target: () => null },
    AXLive: { open: vi.fn() },
  }
  const asked: string[] = []
  const fetch = vi.fn(async (url: string) => {
    asked.push(url)
    if (url.indexOf("/api/app/hub/agents") === 0) return { ok: true, status: 200, json: async () => model }
    if (url.indexOf("/api/app/conversations/") === 0) return { ok: conv.ok, status: conv.ok ? 200 : 404, json: async () => ({}) }
    if (url === "/api/app/agents") return { ok: true, status: 200, json: async () => ({ nodes: [{ name: "mac", target: "http://mac", agents: [{ id: id, name: id }] }] }) }
    throw new Error("unexpected " + url)
  })
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }
  const run = new Function("document", "window", "fetch", "setInterval", "location", "haListHtml", "HA_IC", "agTapOpens", APP_AGENTS_SCRIPT)
  run(document, window, fetch, () => 0, { reload() {} }, () => "", {}, agTapOpens)
  await flush()
  const target = { closest: (sel: string) => (sel === "[data-ha-agent]" ? { getAttribute: () => id } : null) }
  onClick!({ target, preventDefault() {}, stopPropagation() {} })
  await flush()
  return { window, chatTab, asked }
}

describe("a tap in the Agents tab (#2874)", () => {
  it("opens the working agent's own chat in Chat, with its history and live stream", async () => {
    const { window, chatTab, asked } = await tap({ rows: [row("coder", "working", { taskId: "t1", chatId: "app:c1", channel: "App chat" })] } as HaModel, "coder")
    expect(asked).toContain("/api/app/conversations/c1?peek=1")
    // AXChat.open loads the conversation and attaches to the turn still going (app-chat.client.ts).
    expect(window.AXChat.open).toHaveBeenCalledWith("c1")
    expect(window.AXChat.with).not.toHaveBeenCalled()
    expect(chatTab.click).toHaveBeenCalled()
    expect(window.AXLive.open).not.toHaveBeenCalled()
  })

  it("follows the run live when its chat is not on this phone", async () => {
    const { window, chatTab } = await tap({ rows: [row("coder", "working", { taskId: "t1", chatId: "app:c9", channel: "App chat" })] } as HaModel, "coder", { ok: false })
    expect(window.AXChat.open).not.toHaveBeenCalled()
    expect(window.AXChat.with).not.toHaveBeenCalled()
    expect(chatTab.click).not.toHaveBeenCalled()
    expect(window.AXLive.open).toHaveBeenCalledWith({ taskId: "t1", agentId: "coder", agentName: "CODER", nodeName: "mac", channel: "App chat", preview: "coder line" })
  })

  it("follows a run from another channel live, never an empty chat", async () => {
    const { window, asked } = await tap({ rows: [row("coder", "working", { taskId: "t2", chatId: "telegram:42", channel: "Telegram" })] } as HaModel, "coder")
    expect(asked.some((u) => u.indexOf("/api/app/conversations/") === 0)).toBe(false)
    expect(window.AXLive.open).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t2", agentId: "coder", channel: "Telegram" }))
    expect(window.AXChat.with).not.toHaveBeenCalled()
  })

  it("still opens a new chat with an agent that is not working", async () => {
    const { window, chatTab } = await tap({ rows: [row("pm", "idle")] } as HaModel, "pm")
    expect(window.AXChat.with).toHaveBeenCalledWith({ node: "http://mac", nodeName: "mac", agent: "pm", agentName: "pm", color: undefined })
    expect(chatTab.click).toHaveBeenCalled()
    expect(window.AXLive.open).not.toHaveBeenCalled()
  })
})
