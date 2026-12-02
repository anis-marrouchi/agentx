// The Usage page in the React simple shell (#2457): the old Hub's
// #view=cost numbers, read from every machine, drawn in the shell's centre.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { SHELL_MORE } from "../src/hub/shell"
import { parseHash } from "../src/hub/router"
import { shellPane } from "../src/hub/tasks"
import { capBody, capScopes, loadUsage, machineOf, usageCaps, usageMachines, usd } from "../src/hub/usage"
import { UsageBody } from "../src/hub/pages/ShellUsage"
import { costPageModel, mergeCost } from "../src/daemon/ui/pages/wall-cost"
import { TooltipProvider } from "../src/hub/ui"

const TODAY = "2026-12-02"
const cost = (tasks: number, c: number, agent: string) => ({
  generatedAt: TODAY + "T10:00:00Z",
  days: [
    { date: "2026-12-01", tasks, cost: c, input: 1000, output: 200, cacheRead: 3000, cacheCreate: 0, agents: { [agent]: { tasks, cost: c } } },
  ],
})
const budgets = (agent: string, extra: Record<string, unknown> = {}) => ({
  month: "2026-12", fleet: { spentUsd: 5, capUsd: 100, state: "ok" }, agents: [{ agentId: agent, spentUsd: 5, capUsd: 6, state: "warn" }], agentIds: [agent], ...extra,
})

describe("the machines Usage reads", () => {
  it("reads this machine and every peer that answers; names the rest with why", () => {
    const ms = usageMachines([
      { name: "mac", peer: null, ok: true },
      { name: "box", peer: "http://box:4202", ok: true },
      { name: "pi", peer: "http://pi:4202", ok: false, error: "timed out" },
    ])
    expect(ms.read).toEqual([{ name: "mac", peer: null }, { name: "box", peer: "http://box:4202" }])
    expect(ms.missed).toEqual([{ name: "pi", why: "did not answer in time" }])
  })

  it("reads this machine when the Wall reply has no nodes", () => {
    expect(usageMachines(undefined).read).toEqual([{ name: "this machine", peer: null }])
  })
})

describe("loadUsage", () => {
  it("adds up every machine's cost and budgets with the old page's functions", async () => {
    const asked: Array<[string, string | null]> = []
    const get = async <T,>(path: string, peer: string | null): Promise<T> => {
      asked.push([path, peer])
      if (path.includes("/cost")) return (peer ? cost(2, 3, "coder") : cost(1, 2, "pm")) as T
      return (peer ? budgets("coder") : budgets("pm")) as T
    }
    const d = await loadUsage(7, [{ name: "mac", peer: null, ok: true }, { name: "box", peer: "http://box", ok: true }], get, TODAY)
    // Twice the range, at least 30 days (costFetchRange), on both machines.
    expect(asked).toContainEqual(["/api/admin/observability/cost?range=30", null])
    expect(asked).toContainEqual(["/api/admin/observability/cost?range=30", "http://box"])
    expect(d.read).toEqual(["mac", "box"])
    expect(d.model?.total).toBe(5)
    expect(d.model?.runs).toBe(3)
    expect(d.model).toEqual(costPageModel(mergeCost([cost(1, 2, "pm"), cost(2, 3, "coder")]), d.model ? { ...budgets("pm"), fleet: { spentUsd: 10, capUsd: 200, state: "ok" }, agents: [...budgets("pm").agents, ...budgets("coder").agents], agentIds: ["pm", "coder"] } as never : null, 7, TODAY))
    expect(machineOf(d.machines, "coder")).toBe("box")
  })

  it("names a machine that fails and keeps the others; every machine failing is an error", async () => {
    const fail = Object.assign(new Error("x"), { status: 403 })
    const get = async <T,>(path: string, peer: string | null): Promise<T> => { if (peer) throw fail; return (path.includes("/cost") ? cost(1, 2, "pm") : budgets("pm")) as T }
    const d = await loadUsage(30, [{ name: "mac", peer: null, ok: true }, { name: "box", peer: "http://box", ok: true }], get, TODAY)
    expect(d.missed).toEqual([{ name: "box", why: "refused this dashboard's key" }])
    expect(d.error).toBeNull()
    const none = await loadUsage(30, [{ name: "mac", peer: null, ok: true }], async () => { throw fail }, TODAY)
    expect(none.model).toBeNull()
    expect(none.error).toBe("mac refused this dashboard's key")
  })
})

describe("caps", () => {
  const machines = [{ name: "mac", peer: null, budgets: { ...budgets("pm"), agents: [{ agentId: "pm", spentUsd: 9, capUsd: 9, state: "paused" }], projects: [{ name: "shop", spentUsd: 1 }] } }]

  it("lists paused and near caps first, and only agents that have a cap", () => {
    const caps = usageCaps(machines)
    expect(caps.map((c) => [c.label, c.state])).toEqual([["@pm", "paused"], ["All agents", "ok"], ["Project shop", "none"]])
  })

  it("offers the fleet, every project and every agent in the form", () => {
    expect(capScopes(machines[0].budgets).map((s) => s.value)).toEqual(["fleet", "project:shop", "agent:pm"])
    expect(capScopes(null)).toEqual([])
  })

  it("builds the old page's save body; empty removes the cap", () => {
    expect(capBody("agent:pm", "25")).toEqual({ body: { scope: "agent", id: "pm", monthlyUsd: 25 } })
    expect(capBody("fleet", " ")).toEqual({ body: { scope: "fleet", monthlyUsd: null } })
    expect(capBody("fleet", "-3")).toHaveProperty("error")
  })

  it("writes money as the old page does", () => {
    expect([usd(0), usd(0.001), usd(3.456), usd(12345)]).toEqual(["$0", "$0.0010", "$3.46", "$12.3K"])
  })
})

describe("the Usage pane", () => {
  const draw = (props: Partial<Parameters<typeof UsageBody>[0]>) =>
    renderToStaticMarkup(createElement(TooltipProvider, null, createElement(UsageBody, { names: { pm: "Hakim" }, error: null, onRetry: () => {}, onCap: () => {}, ...props })))

  it("puts a paused cap first, then the totals, the agents, the days and the caps", async () => {
    const data = await loadUsage(7, [{ name: "mac", peer: null, ok: true }], async <T,>(p: string) =>
      (p.includes("/cost") ? cost(4, 2, "pm") : { ...budgets("pm"), agents: [{ agentId: "pm", spentUsd: 9, capUsd: 9, state: "paused" }] }) as T, TODAY)
    const html = draw({ data })
    const at = (s: string) => html.indexOf(s)
    expect(at('data-usage="needs"')).toBeGreaterThan(-1)
    expect(html).toContain("reached its cap")
    expect(at('data-usage="needs"')).toBeLessThan(at('data-usage-stat="month"'))
    expect(at('data-usage-stat="month"')).toBeLessThan(at('data-usage="agents"'))
    expect(at('data-usage="agents"')).toBeLessThan(at('data-view-name="daily-tokens"'))
    expect(at('data-view-name="daily-tokens"')).toBeLessThan(at('data-usage="caps"'))
    expect(html).toContain(">Hakim<")
    expect(html).toContain("$5.00")
  })

  it("shows skeletons while loading and an error with Try again", () => {
    expect(draw({})).toContain('aria-busy="true"')
    const err = draw({ error: "mac did not answer" })
    expect(err).toContain("Could not read the usage")
    expect(err).toContain("Try again")
  })
})

describe("the menu", () => {
  it("opens Usage in the shell's centre", () => {
    const href = SHELL_MORE.usage?.href ?? ""
    expect(href).toBe("#page=home&pane=usage")
    expect(shellPane(parseHash(href)).pane).toBe("usage")
  })
})
