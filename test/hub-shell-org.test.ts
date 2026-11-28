// The Org page in the React simple shell (#2457): the old Hub's #page=org
// (wall-org.client.ts) as a centre pane, its data side (src/hub/org.ts)
// and the menu wiring.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { layoutOrg } from "../src/business/org-layout"
import type { OrgBox } from "../src/business/org-view"
import { SHELL_MORE } from "../src/hub/shell"
import { parseHash } from "../src/hub/router"
import { shellPane } from "../src/hub/tasks"
import {
  fitZoom, orgAgentHref, orgChips, orgCounts, orgHidden, orgName, orgShown, orgUnder, orgViewOf, orgViews, zoomStep, type OrgReply,
} from "../src/hub/org"
import { OrgBody } from "../src/hub/pages/ShellOrg"

const rel = [
  { from: "agent:coo", to: "person:anis", type: "reports-to" as const },
  { from: "agent:pm", to: "agent:coo", type: "reports-to" as const },
  { from: "agent:coder", to: "agent:pm", type: "reports-to" as const },
  { from: "agent:coder", to: "agent:coo", type: "dotted-line" as const },
  { from: "agent:cx", to: "person:anis", type: "acts-for" as const },
  { from: "agent:cx", to: "agent:coo", type: "reports-to" as const },
]
const cards: Omit<OrgBox, "level" | "col">[] = [
  { key: "person:anis", kind: "person", id: "anis", name: "Anis" },
  { key: "agent:coo", kind: "agent", id: "coo", name: "COO", status: "working", parent: "person:anis" },
  { key: "agent:pm", kind: "agent", id: "pm", name: "Hakim", title: "PM", status: "idle", parent: "agent:coo", department: "dev" },
  { key: "agent:coder", kind: "agent", id: "coder", name: "Coder", status: "paused", parent: "agent:pm", department: "dev" },
  { key: "agent:cx", kind: "agent", id: "cx", name: "CX", status: "unknown", parent: "agent:coo", remote: { node: "box", agent: "cx", seen: "down" } },
]
const lay = layoutOrg(cards.map((c) => ({ key: c.key, name: c.name })), rel)
const boxes = cards.map((c) => ({ ...c, ...lay.boxes.find((b) => b.key === c.key)! })) as OrgBox[]
const ORG: OrgReply = {
  diagram: { boxes, edges: rel, columns: lay.columns, levels: lay.levels },
  departments: [{ id: "dev", name: "Development", head: "agent:pm", members: ["agent:pm", "agent:coder"] }] as OrgReply["departments"],
  byDepartment: { boxes: [{ id: "dev", name: "Development", head: "agent:pm", members: ["agent:coder"] }], rest: ["person:anis", "agent:coo", "agent:cx", "agent:wiki"] } as OrgReply["byDepartment"],
  outside: [{ id: "wiki", name: "Wiki bot", status: "idle", reports: [] }],
  people: [{ id: "anis", name: "Anis", placed: true }],
  projects: [{ id: "site", name: "Website", client: "Noqta", pm: { key: "agent:pm", kind: "agent", id: "pm", name: "Hakim", status: "idle" }, team: [] }],
  notInProject: [],
  live: true,
}
const d = ORG.diagram!

describe("the Org pane's data side", () => {
  it("opens on Departments when there are some, else on the Chart", () => {
    expect(orgViewOf(ORG, null)).toBe("dept")
    expect(orgViewOf(ORG, "chart")).toBe("chart")
    expect(orgViewOf({ ...ORG, departments: [] }, "dept")).toBe("chart")
    expect(orgViews({ ...ORG, departments: [] }).map((v) => v.id)).toEqual(["chart", "projects"])
  })
  it("Show People keeps the person and drops the agents; Agents moves reports up to the nearest shown boss", () => {
    expect(orgShown(d, "people").boxes.map((b) => b.key)).toEqual(["person:anis"])
    const agents = orgShown(d, "agents")
    expect(agents.boxes.find((b) => b.key === "agent:coo")?.parent).toBeUndefined()
    expect(agents.boxes.find((b) => b.key === "agent:pm")?.parent).toBe("agent:coo")
    expect(orgShown(d, "everyone")).toBe(d)
  })
  it("a folded branch hides every card under it, and counts them", () => {
    expect([...orgHidden(d, new Set(["agent:coo"]))].sort()).toEqual(["agent:coder", "agent:cx", "agent:pm"])
    expect(orgUnder(d, "agent:coo")).toBe(3)
  })
  it("a card's chips: node, department, acts for, dotted line, by name", () => {
    const cx = boxes.find((b) => b.key === "agent:cx")!
    expect(orgChips(ORG, d, cx, { inChart: true }).map((c) => c.text)).toEqual(["down: box", "acts for Anis"])
    const coder = boxes.find((b) => b.key === "agent:coder")!
    expect(orgChips(ORG, d, coder, { inChart: true }).map((c) => c.text)).toEqual(["Development", "dotted line to COO"])
    expect(orgChips(ORG, d, coder, { inChart: false, head: true }).map((c) => c.text)).toEqual(["Head", "dotted line to COO"])
    expect(orgName(ORG, "agent:wiki")).toBe("Wiki bot")
  })
  it("counts people and agents apart from other nodes' agents", () => {
    expect(orgCounts(d)).toEqual({ person: 1, agent: 3, remote: 1, levels: d.levels })
  })
  it("zoom fits between 60% and 100%, and steps by 10% within 40%–150%", () => {
    expect(fitZoom(2000, 800)).toBe(0.6)
    expect(fitZoom(1000, 900)).toBe(0.9)
    expect(fitZoom(500, 900)).toBe(1)
    expect(fitZoom(0, 900)).toBeNull()
    expect(zoomStep(1, 1)).toBe(1.1)
    expect(zoomStep(0.4, -1)).toBe(0.4)
    expect(zoomStep(1.3, 0)).toBe(1)
  })
  it("only a local agent's card links to its chat", () => {
    expect(orgAgentHref({ kind: "agent", id: "pm" })).toBe("#page=home&agent=pm")
    expect(orgAgentHref({ kind: "person", id: "anis" })).toBeNull()
    expect(orgAgentHref(boxes.find((b) => b.key === "agent:cx")!)).toBeNull()
  })
})

describe("the Org pane draws", () => {
  const draw = (org: OrgReply) => renderToStaticMarkup(createElement(OrgBody, { org }))
  it("the Departments view first: the box with its head, the rest, and the counts", () => {
    const html = draw(ORG)
    expect(html).toContain('data-org-view="dept"')
    expect(html).toContain('data-org-dept="dev"')
    expect(html).toContain(">Head<")
    expect(html).toContain("Not in a department")
    expect(html).toContain('data-org="rail"')
    expect(html).toContain("Wiki bot")
  })
  it("the Chart when there are no departments, with a list for the phone", () => {
    const html = draw({ ...ORG, departments: [] })
    expect(html).toContain('data-org-view="chart"')
    expect(html).toContain('data-org="list"')
    expect(html).toContain('data-org-fold="agent:coo"')
    expect(html).toContain("Show dotted lines")
    expect(html).toContain('href="#page=home&amp;agent=pm"')
  })
  it("no chart yet, and a problem in the relations", () => {
    expect(draw({ ...ORG, departments: [], diagram: { boxes: [], edges: [], columns: 0, levels: 0 } })).toContain("No org chart yet")
    expect(draw({ ...ORG, problem: "pm reports to itself" })).toContain("Something in the org chart does not hold: pm reports to itself")
  })
})

describe("the menu opens Org in the centre", () => {
  it("Org is a shell pane, not the old page", () => {
    expect(SHELL_MORE.org?.href).toBe("#page=home&pane=org")
    expect(shellPane(parseHash("#page=home&pane=org")).pane).toBe("org")
  })
})
