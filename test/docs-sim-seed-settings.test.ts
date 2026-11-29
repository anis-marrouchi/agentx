import { beforeEach, describe, expect, it } from "vitest"
import { approvalsExtras, resetSettings, settingsRead, settingsWrite } from "../docs/.vitepress/theme/sim/app/seed-settings"
import type { SeedCtx } from "../docs/.vitepress/theme/sim/app/seed-types"
import { channelSummary, needsYou, orgNode, type OrgReply } from "../src/hub/settings/data"
import { alsoLines, actionUsers, savedValue, type AgentState } from "../src/hub/settings/agent-data"
import { channelsOn, secretName, sweepLine, type ChannelsState } from "../src/hub/settings/channels-data"
import { clientRows, orgRows, type BusinessState, type OrgSetupReply } from "../src/hub/settings/business-data"
import { hookState, inboxForm, valueLine, type WorkState } from "../src/hub/settings/work-data"
import { fillDays, tokenState, type Activity, type Doctor, type Overview, type Rows, type RouteRow, type SystemState, type Token } from "../src/hub/settings/system-data"
import { inMore, pageNames, itemLabel, type MenuReply } from "../src/hub/settings/menu-model"
import { menuNav } from "../src/hub/shell"
import { grantState, type Grant } from "../src/hub/settings/GuestsPane"
import { latestView, type LatestReply } from "../src/hub/shell/latest"
import { runSteps, summaryLine, wfStarts, wfState, type WfRun, type Workflow } from "../src/hub/workflows"

const ctx: SeedCtx = {
  agents: [{ id: "coder", name: "Coder" }, { id: "writer", name: "Writer" }, { id: "devops", name: "DevOps" }],
  now: Date.parse("2026-11-30T09:41:00Z"),
  node: "This computer",
}
const read = <T,>(path: string, c: SeedCtx = ctx): T => {
  const u = new URL(path, "http://x")
  return settingsRead(u.pathname, u.searchParams, c) as T
}
const write = (method: string, path: string, body: unknown = {}) => settingsWrite(method, path, body, ctx) as any
const BANNED = /demo|sample|fake|simulat/i

/** Every path the module answers, with a query the Hub sends. */
const PATHS = [
  "/api/admin/state", "/api/admin/config/hidden", "/api/admin/org", "/api/admin/tokens", "/api/admin/doctor?running=true",
  "/api/admin/observability/overview", "/api/admin/observability/activity?agent=coder", "/api/admin/observability/errors?limit=50",
  "/api/admin/observability/routing?limit=50", "/api/admin/observability/rotations?limit=50", "/api/admin/observability/budgets",
  "/api/admin/wall/menu", "/api/admin/wiki-notes/list", "/api/admin/approvals/requests",
  "/api/workflows", "/api/workflows/runs?summary=1&limit=100", "/api/workflows/runs/run-noc-41", "/api/workflows/new-order-check",
  "/api/admin/channels/whatsapp/state", "/api/admin/channels/whatsapp/chats", "/api/admin/channels/whatsapp/contacts",
  "/api/admin/channels/webrtc/history", "/api/guests", "/api/mesh/latest?node=sim&agent=coder&limit=1",
  "/api/admin/files?agent=coder", "/api/admin/files/read?agent=coder&path=CLAUDE.md", "/api/admin/agent/coder/handovers",
]

describe("docs sim seed: Settings, Workflows and the menu (#2665)", () => {
  beforeEach(() => resetSettings())

  it("answers every covered path, and nothing else", () => {
    for (const p of PATHS) expect(read(p), p).toBeDefined()
    for (const p of ["/api/admin/hub/tasks", "/api/admin/approvals", "/api/live", "/api/admin/logs/stream", "/api/workflows/runs/nope"]) expect(read(p), p).toBeUndefined()
    expect(write("GET", "/api/admin/stream-ticket")).toBeUndefined()
    expect(write("POST", "/api/admin/wall/settings/channels/telegram", { id: "shop" })).toBeUndefined()
    expect(write("POST", "/api/assistant", {})).toBeUndefined()
  })

  it("General: agents, channels, the org chart and tokens", () => {
    const state = read<AgentState & ChannelsState>("/api/admin/state")
    expect(state.agents!.map((a) => a.id)).toEqual(["coder", "writer", "devops"])
    const org = read<OrgReply>("/api/admin/org")
    expect(orgNode(org, "coder")?.title).toBe("Customer care")
    expect(needsYou({ nodes: [] }, state.agents!, org)).toEqual(expect.any(Array))
    expect(channelSummary(state)).toBeTruthy()
    expect(state.telegram).toEqual({ enabled: false, accounts: [] })
    expect([...channelsOn(state)]).toEqual(["email", "github"])
    expect(secretName(state.email!.accounts![0].passwordRef)).toMatchObject({ name: "ORDERS_MAIL_PASSWORD", literal: false })
    const toks = read<Token[]>("/api/admin/tokens")
    expect(toks.map((t) => tokenState(t, ctx.now))).toEqual(["active", "active", "revoked"])
  })

  it("Agent and Actions: its fields, links, files, and the workflows that run an action", () => {
    const state = read<AgentState>("/api/admin/state")
    const a = state.agents![0]
    expect(savedValue(a, "maxConcurrent")).toBe("2")
    expect(a.integrations![0]).toMatchObject({ kind: "shopify", credStatus: { token: "set" } })
    const budget = read<{ agents: { agentId: string; spentUsd: number; capUsd?: number }[] }>("/api/admin/observability/budgets").agents.find((r) => r.agentId === "coder")
    expect(alsoLines(a, ["model"], state.crons, budget).join(" ")).toContain("of its $60")
    expect(actionUsers(read<{ workflows: Workflow[] }>("/api/workflows").workflows).get("export-orders")).toBeTruthy()
    const files = read<{ identity: { path: string; exists: boolean }[]; skills: { slug: string }[] }>("/api/admin/files?agent=coder")
    expect(files.identity.find((f) => f.path === "CLAUDE.md")?.exists).toBe(true)
    expect(files.skills.map((s) => s.slug)).toEqual(["order-replies"])
  })

  it("a save shows on the next read; reset forgets it", () => {
    expect(write("PATCH", "/api/admin/wall/settings/agents", { id: "writer", patch: { name: "Copywriter", maxConcurrent: 3 } })).toMatchObject({ summary: expect.any(String) })
    expect(read<AgentState>("/api/admin/state").agents![1]).toMatchObject({ name: "Copywriter", maxConcurrent: 3 })
    expect(write("POST", "/api/admin/wall/settings/hub-layout", { layout: "simple" }).layout.layout).toBe("simple")
    expect(read<{ hubLayout: { layout: string } }>("/api/admin/state").hubLayout.layout).toBe("simple")
    write("PUT", "/api/admin/wall/settings/files", { agent: "coder", path: "NOTES.md", content: "# New notes\n" })
    expect(read<{ content: string }>("/api/admin/files/read?agent=coder&path=NOTES.md").content).toBe("# New notes\n")
    write("POST", "/api/admin/wall/settings/org/hold", { agent: "devops", paused: true })
    expect(orgNode(read<OrgReply>("/api/admin/org"), "devops")?.status).toBe("paused")
    expect(write("POST", "/api/admin/wall/settings/notifications", { longTaskThreshold: 60 })).toEqual({ ok: true, summary: "Saved" })
    resetSettings()
    expect(read<AgentState>("/api/admin/state").agents![1].name).toBe("Writer")
  })

  it("Business, Jobs, Inbox, Mesh, Machine and Diagnostics", () => {
    const org = read<OrgSetupReply>("/api/admin/org")
    expect(orgRows(org.setup).length).toBeGreaterThanOrEqual(4)
    const biz = read<BusinessState>("/api/admin/state")
    expect(clientRows(biz.business).map((r) => r.id)).toEqual(expect.arrayContaining(["olive-co", "green-table"]))
    const work = read<WorkState>("/api/admin/state")
    expect(work.crons!.map((c) => c.id)).toEqual(["morning-orders", "stock-check", "weekly-post"])
    expect(valueLine(work.crons![0])).toBeTruthy()
    expect(work.webhooks!.map(hookState)).toHaveLength(2)
    expect(inboxForm(work.notifications)).toBeTruthy()
    expect(read<{ notes: unknown[] }>("/api/admin/wiki-notes/list").notes).toHaveLength(3)
    const sys = read<SystemState>("/api/admin/state")
    expect(sys.mesh!.peers).toEqual([{ url: "http://back-office.local:18800", name: "back-office", hasToken: true }])
    expect(read<{ raw: string }>("/api/admin/config/hidden").raw).toContain("Olive & Co")
    expect(read<Overview>("/api/admin/observability/overview").kpis!.tasksToday).toBe(23)
    expect(fillDays(read<Activity>("/api/admin/observability/activity").daily, ctx.now).length).toBeGreaterThan(0)
    expect(read<Rows<RouteRow>>("/api/admin/observability/routing?limit=2").rows).toHaveLength(2)
    expect(read<Rows<RouteRow>>("/api/admin/observability/errors?agent=coder").rows).toHaveLength(0)
    expect(read<Doctor>("/api/admin/doctor?running=true").summary!.warnings).toBe(1)
    expect(approvalsExtras().settings.desk.phone).toBe("urgent")
    expect(read<{ settings: { enabled: boolean } }>("/api/admin/approvals/requests").settings.enabled).toBe(true)
  })

  it("Channels › WhatsApp: paired, with chats; the sweep line reads", () => {
    expect(read<{ connection: string }>("/api/admin/channels/whatsapp/state").connection).toBe("open")
    expect(read<{ chats: unknown[] }>("/api/admin/channels/whatsapp/chats").chats.length).toBeGreaterThanOrEqual(3)
    expect(sweepLine(true, write("POST", "/api/admin/wall/settings/channels/whatsapp/ingest", { dryRun: true }))).toContain("3 entries would be written")
  })

  it("Guests and an agent's latest conversation", () => {
    const g = read<{ grants: Grant[] }>("/api/guests").grants
    expect(g.map((x) => grantState(x).word)).toEqual(["Active", "Not joined yet"])
    expect(latestView({ data: read<LatestReply>("/api/mesh/latest?node=sim&agent=coder&limit=1"), failed: false }, "sim", "coder").kind).toBe("hub")
  })

  it("Workflows: two, their runs with steps, and the switch", () => {
    const defs = read<{ workflows: Workflow[] }>("/api/workflows").workflows
    const runs = read<{ runs: WfRun[] }>("/api/workflows/runs?summary=1&limit=100").runs
    expect(defs.map(wfStarts).every(Boolean)).toBe(true)
    expect(defs.map((w) => wfState(w, runs))).toEqual(["done", "done"])
    expect(summaryLine(defs, runs, ctx.now)).toBeTruthy()
    const run = read<{ run: WfRun }>("/api/workflows/runs/run-noc-39").run
    expect(runSteps(defs[1], run).length).toBe(2)
    write("PUT", "/api/workflows/weekly-newsletter", { ...defs[0], state: "disabled" })
    expect(read<{ workflow: Workflow }>("/api/workflows/weekly-newsletter").workflow.state).toBe("disabled")
  })

  it("Menu: the everything preset, unsaved; a save makes the side menu follow it", () => {
    const m = read<MenuReply>("/api/admin/wall/menu")
    expect(m.saved).toBe(false)
    expect(inMore(m.menu.items, m.catalog)).toEqual([])
    const names = pageNames(m.catalog)
    expect(m.menu.items.filter((i) => i.kind === "page").map((i) => itemLabel(i, names))).toContain("Workflows")
    const r = write("POST", "/api/admin/wall/menu", { revision: 0, items: m.menu.items.slice(0, 3), bar: [] })
    expect(r.menu.revision).toBe(1)
    const after = read<MenuReply>("/api/admin/wall/menu")
    expect(after.saved).toBe(true)
    expect(menuNav(after, true).main.length).toBeGreaterThanOrEqual(3)
  })

  it("follows the example's agents, even just one", () => {
    const one: SeedCtx = { ...ctx, agents: [{ id: "solo", name: "Solo" }] }
    expect(read<AgentState>("/api/admin/state", one).agents!.map((a) => a.id)).toEqual(["solo"])
  })

  it("no shown text says demo, sample, fake or simulated", () => {
    const text = JSON.stringify([...PATHS.map((p) => read(p)), approvalsExtras()])
    expect(text).not.toMatch(BANNED)
  })
})
