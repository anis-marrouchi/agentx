// --- The Org page in the simple shell: its data side (#2457) ---
//
// The old Hub's #page=org (wall-org.client.ts) read GET /api/admin/org
// (business/org-view.ts buildOrgView) and drew it three ways: Departments,
// Chart and Projects, with a Show switch (Everyone, People, Agents), folds,
// dotted lines and zoom. This file is the pure part of the same page for
// the React pane (pages/ShellOrg.tsx): which view opens, which cards the
// switch keeps, which a fold hides, the chips on a card and the counts.
// Same read as the old page, no daemon change.
import { layoutOrg, type OrgLayout } from "../business/org-layout"
import { orgWhoFilter, orgWhoOf, type OrgWho } from "../business/org-who"
import type { OrgBox, OrgDiagram, OrgView } from "../business/org-view"

export const ORG_URL = "/api/admin/org"
/** Where the owner edits the chart, as on the old page. */
export const ORG_EDIT_HREF = "/org"

export type OrgReply = Partial<OrgView> & { exists?: boolean; error?: string }
export type OrgPageView = "dept" | "chart" | "projects"
export { orgWhoOf, type OrgWho }

// No reading: no dot and no word, never "not known" (the owner 11-25).
export const ORG_STATE: Record<string, string> = { working: "Working", idle: "Idle", paused: "Paused", waiting: "Waits for your approval" }
const REMOTE_TITLE = { up: "Shown, not routed to: runs on", down: "Its node does not answer; last seen on", unseen: "Not seen yet on" } as const
const REMOTE_WORD = { up: "on ", down: "down: ", unseen: "not seen: " } as const

export const ZOOM_MIN = 0.4
export const ZOOM_MAX = 1.5
export const FIT_FLOOR = 0.6

/** The chart, or null until the org is read or when it has none. */
export function orgDiagram(org: OrgReply | undefined): OrgDiagram | null {
  return org?.diagram?.boxes ? org.diagram : null
}

/** The views the switch offers: Departments only when there are some. */
export function orgViews(org: OrgReply | undefined): Array<{ id: OrgPageView; label: string }> {
  return [
    ...(org?.departments?.length ? [{ id: "dept" as const, label: "Departments" }] : []),
    { id: "chart", label: "Chart" },
    { id: "projects", label: "Projects" },
  ]
}

/** The view shown: Departments first when there are any, until a tap. */
export function orgViewOf(org: OrgReply | undefined, picked: OrgPageView | null): OrgPageView {
  if (picked === "projects") return "projects"
  if (!org?.departments?.length) return "chart"
  return picked ?? "dept"
}

/** The chart as the switch shows it: hidden cards leave before layout, and
 *  their reports move up to the nearest shown boss. */
export function orgShown(d: OrgDiagram, who: OrgWho): OrgDiagram {
  if (who === "everyone") return d
  const keep = new Map(orgWhoFilter(d.boxes.map((b) => ({ key: b.key, boss: b.parent })), who).map((m) => [m.key, m]))
  const boxes = d.boxes.filter((b) => keep.has(b.key)).map((b) => {
    const { parent: _old, ...rest } = b
    const boss = keep.get(b.key)?.boss
    return (boss ? { ...rest, parent: boss } : rest) as OrgBox
  })
  const edges = [
    ...boxes.filter((b) => b.parent).map((b) => ({ from: b.key, to: b.parent as string, type: "reports-to" as const })),
    ...d.edges.filter((e) => e.type !== "reports-to" && keep.has(e.from)),
  ]
  return { boxes, edges, columns: d.columns, levels: d.levels }
}

/** Cards under a folded branch. */
export function orgHidden(d: OrgDiagram, folded: ReadonlySet<string>): Set<string> {
  const parent = new Map<string, string>()
  for (const b of d.boxes) if (b.parent) parent.set(b.key, b.parent)
  const hidden = new Set<string>()
  for (const b of d.boxes) {
    let cur = parent.get(b.key)
    for (let n = 0; cur && n < 64; cur = parent.get(cur), n++) if (folded.has(cur)) { hidden.add(b.key); break }
  }
  return hidden
}

/** How many cards sit under `key`, at any depth. */
export function orgUnder(d: OrgDiagram, key: string): number {
  let n = 0
  const walk = (k: string) => { for (const b of d.boxes) if (b.parent === k) { n++; walk(b.key) } }
  walk(key)
  return n
}

/** The shown, unfolded cards laid out again, each with its card. */
export function orgLayout(d: OrgDiagram, hidden: ReadonlySet<string>): { lay: OrgLayout; byKey: Map<string, OrgBox> } {
  const shown = d.boxes.filter((b) => !hidden.has(b.key))
  const lay = layoutOrg(shown.map((b) => (b.department ? { key: b.key, name: b.name, group: b.department } : { key: b.key, name: b.name })), d.edges)
  return { lay, byKey: new Map(shown.map((b) => [b.key, b])) }
}

/** A member's name from its key, agent:<id> or person:<id>, never the key itself. */
export function orgName(org: OrgReply | undefined, key: string): string {
  const b = orgDiagram(org)?.boxes.find((x) => x.key === key)
  if (b) return b.name
  const m = /^(agent|person):(.*)$/.exec(key || "")
  if (!m) return key
  if (m[1] === "person") return org?.people?.find((p) => p.id === m[2])?.name ?? m[2]
  return org?.outside?.find((a) => a.id === m[2])?.name ?? m[2]
}

export type ChipTone = "lead" | "home" | "node" | "dept" | "acts" | "dotted" | "with"
export interface OrgChip { tone: ChipTone; text: string; title?: string }

/** The chips on a card, in the old page's order. `inChart` adds the
 *  department chip (the Departments view has the box for that). */
export function orgChips(org: OrgReply | undefined, d: OrgDiagram, b: OrgBox, opt: { inChart: boolean; head?: boolean; home?: string }): OrgChip[] {
  const out: OrgChip[] = []
  if (opt.head) out.push({ tone: "lead", text: "Head" })
  if (opt.home) out.push({ tone: "home", text: `Home: ${opt.home}` })
  if (b.remote) out.push({ tone: "node", text: REMOTE_WORD[b.remote.seen] + b.remote.node, title: `${REMOTE_TITLE[b.remote.seen]} ${b.remote.node}` })
  const dept = opt.inChart && b.department ? org?.departments?.find((x) => x.id === b.department) : undefined
  if (dept) out.push({ tone: "dept", text: dept.name })
  for (const e of d.edges) if (e.from === b.key && e.type === "acts-for") out.push({ tone: "acts", text: `acts for ${orgName(org, e.to)}` })
  for (const e of d.edges) if (e.from === b.key && e.type === "dotted-line") out.push({ tone: "dotted", text: `dotted line to ${orgName(org, e.to)}` })
  for (const w of b.worksWith ?? []) out.push({ tone: "with", text: `works with ${w.name} (${w.role})` })
  return out
}

/** The counts under the chart: the whole org, whatever the switch shows.
 *  Agents on other nodes are placed, not counted as this node's staff. */
export function orgCounts(d: OrgDiagram): { person: number; agent: number; remote: number; levels: number } {
  const n = { person: 0, agent: 0, remote: 0, levels: d.levels }
  for (const b of d.boxes) n[b.remote ? "remote" : b.kind]++
  return n
}

/** The zoom that fits `width` into `room`: never under 60%, never over 100%. */
export function fitZoom(width: number, room: number): number | null {
  if (!(width > 0 && room > 0)) return null
  return Math.max(FIT_FLOOR, Math.min(1, Math.floor((room / width) * 100) / 100))
}

/** One zoom step: 0 back to 100%, else ±10% within 40%–150%. */
export function zoomStep(zoom: number, step: -1 | 0 | 1): number {
  if (step === 0) return 1
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((zoom + step * 0.1) * 10) / 10))
}

/** The card's agent link in the shell, or null for a person or an agent on another node. */
export function orgAgentHref(b: Pick<OrgBox, "kind" | "id" | "remote">): string | null {
  return b.kind === "person" || b.remote ? null : `#page=home&agent=${encodeURIComponent(b.id)}`
}
