// The composer's context card (#2755, scope addition 2): "/" commands are
// matched and marked with UI SDK's text match, and /usage shows the live
// usage meter. Invented data.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import type { HubUsage } from "../src/daemon/hub-usage-api"
import { CONTEXT_COMMANDS, ContextCard, commandMatches, commandWord, isLocalCommand, usageAccounts, USAGE_URL } from "../src/hub/shell/ContextCard"
import { TooltipProvider } from "../src/hub/ui"

const H = 3600_000

function card(text: string, data?: HubUsage): string {
  const client = new QueryClient()
  if (data) client.setQueryData(["context-usage"], data)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(TooltipProvider, null, createElement(ContextCard, { text, onPick: () => {} }))))
}

describe("context commands", () => {
  it("reads the command word only at the start", () => {
    expect(commandWord("/us more")).toBe("/us")
    expect(commandWord("hello /usage")).toBeNull()
    expect(commandWord("")).toBeNull()
  })
  it("matches letters in order and marks them", () => {
    const [m] = commandMatches("/us")
    expect(m.name).toBe("/usage")
    expect(m.parts).toEqual([{ text: "/us", match: true }, { text: "age", match: false }])
    expect(commandMatches("/zz")).toEqual([])
  })
  it("keeps a whole command local, never a message that only starts with one", () => {
    expect(isLocalCommand("/usage")).toBe(true)
    expect(isLocalCommand("  /usage \n")).toBe(true)
    expect(isLocalCommand("/usage please")).toBe(false)
    expect(isLocalCommand("/us")).toBe(false)
    expect(isLocalCommand("what is my /usage")).toBe(false)
  })
  it("has /usage on the hub usage reading", () => {
    expect(CONTEXT_COMMANDS.map((c) => c.name)).toContain("/usage")
    expect(USAGE_URL).toBe("/api/admin/hub/usage")
  })
})

describe("the card", () => {
  it("draws nothing for plain text", () => {
    expect(card("hello")).toBe("")
  })
  it("lists a partly typed command with the typed letters marked", () => {
    const html = card("/us")
    expect(html).toContain('data-shell="context-commands"')
    expect(html).toMatch(/font-semibold[^>]*>\/us<\/span>/)
    expect(html).toContain("Will we hit a limit")
    // Plain buttons, reached with Tab: no listbox role that the keys do not drive.
    expect(html).toContain('<button type="button"')
    expect(html).not.toContain("listbox")
    expect(html).not.toContain('role="option"')
  })
  it("shows the usage meter for /usage from the reading", () => {
    const now = Date.now()
    const data: HubUsage = {
      engines: [{ engine: "claude-code", rows: [{ window: "five_hour", utilization: 0.4, resetsAt: now + 2 * H, at: now }], readAt: now, source: "plan" }],
      windows: [], readAt: now, registry: [],
    }
    const html = card("/usage", data)
    expect(html).toContain('data-shell="context-card"')
    expect(html).toContain("Usage now")
    expect(html).toContain("Claude, these 5 hours")
  })
})

describe("usageAccounts", () => {
  it("uses an engine's accounts, else the engine as one account", () => {
    const u = {
      engines: [
        { engine: "claude-code", rows: [], readAt: null, source: "plan", accounts: [{ name: "work", active: true, rows: [], readAt: null, source: "plan" }, { name: "home", active: false, rows: [], readAt: null, source: "plan" }] },
        { engine: "codex-cli", rows: [{ window: "five_hour", utilization: 0.1, at: 1 }], readAt: 1, source: "session" },
      ],
      windows: [], readAt: null, registry: [],
    } as HubUsage
    expect(usageAccounts(u).map((a) => [a.name, a.active])).toEqual([["work", true], ["home", false], ["Codex", true]])
  })
})
