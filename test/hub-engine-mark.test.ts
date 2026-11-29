// The side menu's engine popover actions (#2101 restore, R28f): Chat, Open
// run, Pause / Resume and Stop run, the status bar's quick actions.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { EngineActions, engineActions, stopRunUrl } from "../src/hub/shell/EngineMark"
import type { HaRow } from "../src/daemon/ui/pages/hub-agents"

const row = (over: Partial<HaRow> = {}): HaRow => ({
  id: "ada", name: "Ada", node: "mac", nodeUrl: "http://127.0.0.1:18800", color: null, face: "AD", state: "working",
  line: "", ageMs: 0, unread: 0, taskId: "t-1", runs: 1, today: 1, ...over,
} as HaRow)
const ids = (r: HaRow, owner: boolean, paused = false) => engineActions(r, owner, paused).map((a) => a.id + ":" + a.label)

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
