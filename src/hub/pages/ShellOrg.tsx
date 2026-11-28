// --- Org in the simple shell (#2457) ---
//
// The centre's Org pane, `#page=home&pane=org`: the old Hub's Org page
// (#page=org, wall-org.client.ts) in the shell's look. Three views:
// Departments (a box per department, head on top, then who is in none),
// Chart (top-down, elbow lines, department bands, folds, dotted lines on
// a switch, zoom that starts fitted to the pane; an indented list on a
// phone) and Projects (lead and PM on top, the team under them). Show:
// Everyone, People or Agents filters the cards; the counts and who is not
// in the chart stay under every view but Projects. Read-only, as before:
// "Open the org chart" goes to /org, where the owner edits it. Data side
// in ../org.ts; same read as the old page, no daemon change.
import { useQuery } from "@tanstack/react-query"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { OrgBox, OrgDiagram, OrgProjectCard, OrgProjectView } from "../../business/org-view"
import { orgWhoDepartments } from "../../business/org-who"
import { apiGet } from "../api"
import {
  ORG_EDIT_HREF, ORG_STATE, ORG_URL, fitZoom, orgAgentHref, orgChips, orgCounts, orgDiagram, orgHidden, orgLayout, orgName,
  orgShown, orgUnder, orgViewOf, orgViews, orgWhoOf, zoomStep, type ChipTone, type OrgPageView, type OrgReply, type OrgWho,
} from "../org"
import { Button, EmptyState, Icon, Skeleton, cn } from "../ui"

const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
const WHO: Array<{ id: OrgWho; label: string }> = [{ id: "everyone", label: "Everyone" }, { id: "people", label: "People" }, { id: "agents", label: "Agents" }]
const CHIP: Record<ChipTone, string> = {
  lead: "bg-foreground text-background font-medium",
  home: "border border-border font-medium",
  node: "border border-dashed border-border",
  dept: "border border-dashed border-primary/60 text-primary",
  acts: "bg-primary/10 text-primary",
  dotted: "border border-dashed border-border",
  with: "bg-muted",
}
const DOT: Record<string, string> = { working: "bg-ok", idle: "bg-muted-foreground/40", paused: "bg-warn", waiting: "bg-warn" }

/** A row of toggle buttons, one pressed. */
function Segmented<T extends string>({ label, items, value, onPick }: { label: string; items: Array<{ id: T; label: string }>; value: T; onPick: (v: T) => void }) {
  return (
    <span role="group" aria-label={label} className="inline-flex shrink-0 rounded-md border border-border p-0.5">
      {items.map((i) => (
        <button key={i.id} type="button" aria-pressed={value === i.id} data-org-pick={i.id} onClick={() => onPick(i.id)}
          className={cn("h-6 rounded-[5px] px-2.5 text-xs text-muted-foreground hover:text-foreground", value === i.id && "bg-muted font-medium text-foreground", ring)}>
          {i.label}
        </button>
      ))}
    </span>
  )
}

function KindTag({ kind }: { kind: "agent" | "person" }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
      <Icon name={kind === "person" ? "user-round" : "bot"} className="size-3" />{kind === "person" ? "Person" : "Agent"}
    </span>
  )
}

/** One member's card, in the chart, a department box or the phone list. */
export function OrgCard({ org, d, b, inChart, head, home, folded, onFold, className, style }: {
  org: OrgReply; d: OrgDiagram; b: OrgBox; inChart: boolean; head?: boolean; home?: string
  folded?: boolean; onFold?: (key: string) => void; className?: string; style?: React.CSSProperties
}) {
  const person = b.kind === "person"
  const href = orgAgentHref(b)
  const state = !person && !b.remote && b.status ? ORG_STATE[b.status] : undefined
  const reports = inChart ? d.boxes.filter((x) => x.parent === b.key).length : 0
  const chips = orgChips(org, d, b, { inChart, head, home })
  const name = (
    <span className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-center gap-1.5">
        <b className="truncate text-sm font-medium text-foreground">{b.name}</b>
        {state && <span className={cn("size-1.5 shrink-0 rounded-full", DOT[b.status as string])} title={state} aria-label={state} />}
      </span>
      <span className="truncate text-xs text-muted-foreground">@{b.remote ? b.remote.agent : b.id}{b.title ? ` · ${b.title}` : ""}</span>
    </span>
  )
  return (
    <article data-org-card={b.key} data-org-kind={b.kind} style={style}
      className={cn("relative flex min-w-0 flex-col gap-1.5 rounded-lg border bg-background p-2.5",
        person ? "rounded-2xl border-l-4 border-(--ax-person-ink) bg-(--ax-person-t)" : "border-border",
        b.remote && "border-dashed", b.remote && b.remote.seen !== "up" && "opacity-60 grayscale",
        head && "ring-2 ring-primary/50", home && "border-dashed bg-transparent", className)}>
      <KindTag kind={b.kind} />
      {href ? <a href={href} className={cn("min-w-0 rounded-sm hover:underline", ring)} title={`${b.name}: open its chat`}>{name}</a> : name}
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chips.map((c, i) => <span key={i} title={c.title} className={cn("max-w-full truncate rounded-full px-2 text-[11px] leading-[18px] text-(--ax-text-2)", CHIP[c.tone])}>{c.text}</span>)}
        </div>
      )}
      {reports > 0 && onFold && (
        <button type="button" data-org-fold={b.key} aria-expanded={!folded} onClick={() => onFold(b.key)}
          className={cn("self-start rounded-sm text-xs text-primary hover:underline", ring)}>
          {folded ? `Show ${orgUnder(d, b.key)} under` : `Hide ${reports} ${reports === 1 ? "report" : "reports"}`}
        </button>
      )}
    </article>
  )
}

/** The Departments view: per department its head on top and the members in a grid. */
function DeptView({ org, d, who }: { org: OrgReply; d: OrgDiagram; who: OrgWho }) {
  const by = orgWhoDepartments(org.byDepartment ?? { boxes: [], rest: [] }, who)
  const all = who === "everyone"
  const none = who === "people" ? "No people here" : "No agents here"
  const cards = new Map<string, OrgBox>(d.boxes.map((b) => [b.key, b]))
  for (const a of org.outside ?? []) if (!cards.has(`agent:${a.id}`)) cards.set(`agent:${a.id}`, { key: `agent:${a.id}`, kind: "agent", id: a.id, name: a.name, status: a.status } as OrgBox)
  const count = (shown: number, total: number) => (all ? String(total) : `${shown} of ${total}`)
  const card = (key: string, head?: boolean, home?: string) => {
    const b = cards.get(key)
    return b ? <OrgCard key={key} org={org} d={d} b={b} inChart={false} head={head} home={home} /> : null
  }
  const grid = (keys: string[]) => <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2">{keys.map((k) => card(k))}</div>
  const muted = (t: string) => <p className="text-xs text-muted-foreground">{t}</p>
  return (
    <div className="grid gap-3" data-org-view="dept">
      {by.boxes.map((dep) => (
        <section key={dep.id} data-org-dept={dep.id} aria-label={dep.name} className="rounded-lg border border-dashed border-primary/40 bg-primary/[0.03] p-3">
          <h3 className="mb-2 text-sm font-medium text-foreground">{dep.name} <span className="ml-1 text-xs font-normal tabular-nums text-muted-foreground">{count(dep.shown, dep.total)}{dep.also ? ` + ${dep.also.length} also` : ""}</span></h3>
          <div className="mb-2 border-b border-border pb-2 sm:max-w-64">
            {dep.head ? card(dep.head, true) : muted(dep.hiddenHead ? `Head: ${orgName(org, dep.hiddenHead)} (${dep.hiddenHead.startsWith("person:") ? "person" : "agent"})` : "No head set")}
          </div>
          {dep.members.length ? grid(dep.members) : muted(dep.total > (dep.head || dep.hiddenHead ? 1 : 0) ? none : "No members yet")}
          {dep.also && (
            <>
              <h4 className="mb-1.5 mt-3 text-xs font-medium text-muted-foreground">Also works here</h4>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2">{dep.also.map((a) => card(a.key, false, a.home))}</div>
            </>
          )}
        </section>
      ))}
      {by.restTotal > 0 && (
        <section aria-label="Not in a department" className="rounded-lg border border-border bg-muted/40 p-3">
          <h3 className="mb-2 text-sm font-medium text-foreground">Not in a department <span className="ml-1 text-xs font-normal tabular-nums text-muted-foreground">{count(by.rest.length, by.restTotal)}</span></h3>
          {by.rest.length ? grid(by.rest) : muted(none)}
        </section>
      )}
    </div>
  )
}

// No layout on the server (tests draw the pane there).
const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect

const HALF = 118 // half a card column, px, as the old chart
const ROW_GAP = 48

/** The Chart view: a grid by level and half-column with lines drawn over it
 *  once the cards are placed; an indented list below sm. */
function ChartView({ org, d, folded, onFold, zoom, dotted, onFit }: {
  org: OrgReply; d: OrgDiagram; folded: Set<string>; onFold: (key: string) => void; zoom: number; dotted: boolean; onFit: (width: number, room: number) => void
}) {
  const hidden = useMemo(() => orgHidden(d, folded), [d, folded])
  const { lay, byKey } = useMemo(() => orgLayout(d, hidden), [d, hidden])
  const chart = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const [svg, setSvg] = useState<{ w: number; h: number; lines: ReactNode[] }>({ w: 0, h: 0, lines: [] })

  useLayout(() => {
    const el = chart.current
    if (!el || !el.offsetParent) return
    const box = new Map<string, { l: number; t: number; w: number; h: number; band: string | null }>()
    el.querySelectorAll<HTMLElement>("[data-org-key]").forEach((c) => box.set(c.dataset.orgKey as string, { l: c.offsetLeft, t: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight, band: c.dataset.orgBand ?? null }))
    const lines: ReactNode[] = []
    // A department's band: one box round each run of its cards, under the lines.
    for (const dep of org.departments ?? []) {
      const runs = new Map<string, Array<{ l: number; t: number; w: number; h: number }>>()
      for (const m of dep.members) { const a = box.get(m); if (a && a.band != null) runs.set(a.band, [...(runs.get(a.band) ?? []), a]) }
      for (const [n, at] of runs) {
        const l = Math.min(...at.map((a) => a.l)) - 10, t = Math.min(...at.map((a) => a.t)) - 30
        const r = Math.max(...at.map((a) => a.l + a.w)) + 10, btm = Math.max(...at.map((a) => a.t + a.h)) + 10
        lines.push(<rect key={`b-${dep.id}-${n}`} x={l} y={t} width={r - l} height={btm - t} rx={12} className="fill-primary/[0.04] stroke-primary/40" strokeDasharray="6 4" />)
        lines.push(<text key={`bt-${dep.id}-${n}`} x={l + 12} y={t + 19} className="fill-primary text-[12px] font-medium">{dep.name + (dep.head ? ` · head ${orgName(org, dep.head)}` : "")}</text>)
      }
    }
    for (const e of lay.edges) {
      const a = box.get(e.from), b = box.get(e.to)
      if (!a || !b) continue
      if (e.type === "reports-to") {
        const x1 = b.l + b.w / 2, x2 = a.l + a.w / 2, mid = a.t - ROW_GAP / 2
        lines.push(<path key={`r-${e.from}`} d={`M${x1} ${b.t + b.h}V${mid}H${x2}V${a.t}`} className="fill-none stroke-border" strokeWidth={2} />)
      } else if (e.type === "dotted-line" && dotted) {
        const up = b.t < a.t
        const p = Math.abs(a.t - b.t) > 4 ? [a.l + a.w * 0.8, up ? a.t : a.t + a.h, 0, up ? -1 : 1] : [b.l > a.l ? a.l + a.w : a.l, a.t + a.h / 2, b.l > a.l ? 1 : -1, 0]
        const q = Math.abs(a.t - b.t) > 4 ? [b.l + b.w * 0.8, up ? b.t + b.h : b.t, 0, up ? 1 : -1] : [b.l > a.l ? b.l : b.l + b.w, b.t + b.h / 2, b.l > a.l ? -1 : 1, 0]
        lines.push(<path key={`d-${e.from}-${e.to}`} d={`M${p[0]} ${p[1]}C${p[0] + p[2] * 50} ${p[1] + p[3] * 50} ${q[0] + q[2] * 50} ${q[1] + q[3] * 50} ${q[0]} ${q[1]}`}
          className="fill-none stroke-muted-foreground" strokeWidth={1.5} strokeDasharray="6 5" data-org-line="dotted" />)
      }
    }
    setSvg({ w: el.offsetWidth, h: el.offsetHeight, lines })
    if (scroll.current) onFit(el.offsetWidth, scroll.current.clientWidth - 32)
  }, [lay, org, dotted, onFit])

  return (
    <div data-org-view="chart">
      <div ref={scroll} className="hidden overflow-auto pb-2 sm:block" data-org="scroll">
        <div className="relative mx-auto" style={{ width: svg.w * zoom || undefined, height: svg.h * zoom || undefined }}>
          <div ref={chart} className="relative grid w-max origin-top-left" style={{ gridTemplateColumns: `repeat(${lay.columns}, ${HALF}px)`, rowGap: ROW_GAP, paddingTop: 30, transform: `scale(${zoom})` }}>
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible">{svg.lines}</svg>
            {lay.boxes.map((at) => {
              const b = byKey.get(at.key)
              if (!b) return null
              return (
                <div key={at.key} data-org-key={at.key} data-org-band={at.band ?? undefined} className="relative z-[1] w-[220px] self-start justify-self-center"
                  style={{ gridColumn: `${at.col} / span 2`, gridRow: at.level + 1 }}>
                  <OrgCard org={org} d={d} b={b} inChart folded={folded.has(b.key)} onFold={onFold} />
                </div>
              )
            })}
          </div>
        </div>
      </div>
      {/* Phone: an indented list, each card under its boss. */}
      <ol className="grid gap-2 sm:hidden" data-org="list">
        {lay.boxes.map((at) => {
          const b = byKey.get(at.key)
          return b ? <li key={at.key} style={{ marginLeft: Math.min(at.level, 5) * 14 }}><OrgCard org={org} d={d} b={b} inChart folded={folded.has(b.key)} onFold={onFold} /></li> : null
        })}
      </ol>
    </div>
  )
}

function ProjectCard({ c, role }: { c: OrgProjectCard; role?: string }) {
  const person = c.kind === "person"
  const state = !person && c.status ? ORG_STATE[c.status] : undefined
  return (
    <li data-member={c.key} className={cn("relative flex min-w-0 flex-col gap-0.5 rounded-lg border bg-background p-2 text-xs", person ? "rounded-2xl border-l-4 border-(--ax-person-ink) bg-(--ax-person-t)" : "border-border")}>
      <span className="flex items-center justify-between gap-2"><KindTag kind={c.kind} />{role && <span className="text-[11px] font-medium text-primary">{role}</span>}</span>
      <b className="truncate text-sm font-medium text-foreground">{c.name}</b>
      {c.title && <span className="truncate text-muted-foreground">{c.title}</span>}
      {state && <span className="inline-flex items-center gap-1.5 text-muted-foreground"><span className={cn("size-1.5 rounded-full", DOT[c.status as string])} />{state}</span>}
    </li>
  )
}

function ProjectsView({ org }: { org: OrgReply }) {
  const list: OrgProjectView[] = org.projects ?? []
  const rest = org.notInProject ?? []
  const team = "grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-2"
  return (
    <div data-org-view="projects" className="grid gap-4">
      {list.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-3">
          {list.map((p) => (
            <section key={p.id} data-project={p.id} aria-label={p.name} className="min-w-0 rounded-lg border border-dashed border-primary/40 bg-primary/[0.03] p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{p.client}</p>
              <h3 className="text-sm font-medium text-foreground">{p.name}{p.name !== p.id && <code className="ml-2 font-mono text-[11px] font-normal text-muted-foreground">{p.id}</code>}</h3>
              {p.lead || p.pm ? <ul className={cn(team, "mt-2")} aria-label="Runs it">{p.lead && <ProjectCard c={p.lead} role="Lead" />}{p.pm && <ProjectCard c={p.pm} role="PM" />}</ul>
                : <p className="mt-2 text-xs text-muted-foreground">No lead or PM yet.</p>}
              <h4 className="mb-1.5 mt-3 text-xs font-medium text-muted-foreground">Team{p.team.length ? ` · ${p.team.length}` : ""}</h4>
              {p.team.length ? <ul className={team} aria-label={`Team of ${p.name}`}>{p.team.map((c) => <ProjectCard key={c.key} c={c} />)}</ul>
                : <p className="text-xs text-muted-foreground">No team yet.</p>}
            </section>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No projects yet. Add one under <code className="font-mono text-xs">business.projects</code> in <code className="font-mono text-xs">agentx.json</code>, or with <code className="font-mono text-xs">agentx business project add &lt;id&gt; --pm &lt;agent&gt;</code>.</p>
      )}
      {rest.length > 0 && (
        <section aria-label="Not in a project">
          <h3 className="mb-2 text-sm font-medium text-foreground">Not in a project · {rest.length}</h3>
          <ul className={team}>{rest.map((c) => <ProjectCard key={c.key} c={c} />)}</ul>
        </section>
      )}
    </div>
  )
}

/** The counts and the agents not in the chart, under the view. */
function Rail({ org, d }: { org: OrgReply; d: OrgDiagram }) {
  const n = orgCounts(d)
  const outside = org.outside ?? []
  const others = org.mesh?.others ?? []
  const stat = (label: string, v: number) => <div key={label} className="rounded-md bg-background px-3 py-1.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-medium tabular-nums">{v}</dd></div>
  return (
    <aside data-org="rail" className="mt-4 rounded-lg bg-muted/50 p-3">
      <dl className="grid grid-cols-3 gap-2 sm:max-w-md">{[stat("People", n.person), stat("Agents", n.agent), ...(n.remote ? [stat("Other nodes", n.remote)] : []), stat("Levels", n.levels)]}</dl>
      <h3 className="mb-1 mt-3 text-sm font-medium">Not in the org chart</h3>
      {outside.length ? (
        <ul className="grid gap-0.5">
          {outside.map((a) => <li key={a.id}><a href={`#page=home&agent=${encodeURIComponent(a.id)}`} className={cn("inline-flex gap-2 rounded-sm text-sm hover:underline", ring)}><b className="font-medium">{a.name}</b><span className="text-muted-foreground">@{a.id}</span></a></li>)}
        </ul>
      ) : <p className="text-sm text-muted-foreground">Every agent is in the chart.</p>}
      {others.length > 0 && (
        <>
          <h3 className="mb-1 mt-3 text-sm font-medium">On other nodes, not placed yet</h3>
          <ul className="grid gap-0.5">{others.map((a) => <li key={`${a.node}/${a.id}`} title={`Place it as agent:${a.node}/${a.id}`} className={cn("text-sm", !a.healthy && "opacity-60")}><b className="font-medium">{a.name}</b> <span className="text-muted-foreground">@{a.id} on {a.node}</span></li>)}</ul>
        </>
      )}
    </aside>
  )
}

/** The body for a read reply: the toolbar and the chosen view. */
export function OrgBody({ org, initialWho = "everyone" }: { org: OrgReply; initialWho?: OrgWho }) {
  const [picked, setPicked] = useState<OrgPageView | null>(null)
  const [who, setWho] = useState<OrgWho>(initialWho)
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const [dotted, setDotted] = useState(false)
  const [zoom, setZoom] = useState(1)
  const fitted = useRef(false)
  const view = orgViewOf(org, picked)
  const full = orgDiagram(org)
  const d = useMemo(() => (full ? orgShown(full, who) : null), [full, who])
  // Fit once per set of cards; never after the reader zooms.
  const onFit = useMemo(() => (width: number, room: number) => {
    if (fitted.current) return
    const z = fitZoom(width, room)
    if (z == null) return
    fitted.current = true
    setZoom(z)
  }, [])
  const pickWho = (w: OrgWho) => { setWho(w); fitted.current = false; setZoom(1) }
  const zoomBy = (s: -1 | 0 | 1) => { fitted.current = true; setZoom((z) => zoomStep(z, s)) }
  const fold = (key: string) => setFolded((f) => { const n = new Set(f); if (n.has(key)) n.delete(key); else n.add(key); return n })

  const problem = org.problem ? <p role="alert" className="rounded-md bg-warn/10 px-3 py-2 text-sm text-(--ax-amber-ink)">Something in the org chart does not hold: {org.problem}</p> : null
  const hasDotted = !!full?.edges.some((e) => e.type === "dotted-line")
  const toolbar = (
    <div role="toolbar" aria-label="Org tools" className="flex flex-wrap items-center gap-2">
      <Segmented label="View" items={orgViews(org)} value={view} onPick={setPicked} />
      {view !== "projects" && <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">Show<Segmented label="Show" items={WHO} value={who} onPick={pickWho} /></span>}
      {view === "chart" && hasDotted && <Button variant={dotted ? "secondary" : "outline"} size="sm" className="h-7 text-xs" aria-pressed={dotted} onClick={() => setDotted((x) => !x)}>Show dotted lines</Button>}
      {view === "chart" && (
        <span role="group" aria-label="Zoom" className="hidden items-center rounded-md border border-border sm:inline-flex">
          <button type="button" aria-label="Zoom out" onClick={() => zoomBy(-1)} className={cn("h-7 px-2 text-muted-foreground hover:text-foreground", ring)}><span aria-hidden="true">−</span></button>
          <button type="button" title="Back to 100%" onClick={() => zoomBy(0)} className={cn("h-7 min-w-12 text-xs tabular-nums", ring)} data-org="zoom">{Math.round(zoom * 100)}%</button>
          <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1)} className={cn("h-7 px-2 text-muted-foreground hover:text-foreground", ring)}><span aria-hidden="true">+</span></button>
        </span>
      )}
    </div>
  )

  if (view === "projects") return <div className="grid gap-3">{toolbar}{problem}<ProjectsView org={org} /></div>
  if (!full || !d || !full.boxes.length) {
    return (
      <div className="grid gap-3">
        <EmptyState icon="network" title="No org chart yet">Give each agent a role and a boss, and the chart appears here.</EmptyState>
        {full && <Rail org={org} d={full} />}
      </div>
    )
  }
  return (
    <div className="grid gap-3">
      {toolbar}
      {problem}
      {org.live === false && <p className="text-xs text-muted-foreground">The daemon did not answer, so working and idle are not shown.</p>}
      {view === "dept" ? <DeptView org={org} d={full} who={who} />
        : d.boxes.length ? <ChartView org={org} d={d} folded={folded} onFold={fold} zoom={zoom} dotted={dotted} onFit={onFit} />
        : <p className="text-sm text-muted-foreground">{who === "people" ? "No people" : "No agents"} in the chart.</p>}
      <Rail org={org} d={full} />
    </div>
  )
}

/** The pane: header, then loading, an error, no config, or the body. */
export function OrgPane({ phoneBar }: { phoneBar?: ReactNode }) {
  const q = useQuery({ queryKey: ["org"], queryFn: () => apiGet<OrgReply>(ORG_URL), refetchInterval: 30_000 })
  const who = orgWhoOf(new URLSearchParams(location.hash.slice(1)).get("who"))
  let body: ReactNode
  if (q.isPending) body = <div className="grid gap-2" aria-busy="true"><Skeleton className="h-7 w-72" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
  else if (q.isError || q.data?.error) body = <EmptyState icon="triangle-alert" title="Could not load the org chart">{`${q.data?.error ?? (q.error as Error)?.message ?? "No answer"}. The rest of the Hub still works.`}</EmptyState>
  else if (q.data?.exists === false) body = <EmptyState icon="network" title="No org chart">This machine has no agentx.json, so there is no org chart.</EmptyState>
  else body = <OrgBody org={q.data} initialWho={who} />
  return (
    <section aria-label="Org" data-shell="org" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="truncate text-sm font-medium">Org</h1>
        <a href={ORG_EDIT_HREF} className={cn("ml-auto inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground", ring)}>
          Open the org chart<Icon name="external-link" className="size-3.5" />
        </a>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">{body}</div>
    </section>
  )
}
