// --- Usage in the simple shell (#2457) ---
//
// The old Hub's Usage (#view=cost): what the work cost, on every machine,
// and the monthly caps. Reading order (orca-design W1): a cap that paused
// work or is near its limit first, then the period's totals, then each
// agent, then the days, then every cap. Same reads and numbers as the old
// page (../usage.ts); the one write is a cap, as there.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState, type ReactNode } from "react"
import { TASKS_URL, type TasksReply } from "../tasks"
import { apiGet } from "../api"
import {
  CAP_WORDS, USAGE_RANGES, capBody, capScopes, change, costCsv, loadUsage, machineOf, saveCap, usageCaps, usd,
  type CapState, type CostPageModel, type UsageCap, type UsageData, type UsageMachineBudgets, type UsageNode,
} from "../usage"
import { FormDialog, type Invalid } from "../settings/dialogs"
import { Choice, Field, dialogInput } from "../settings/fields"
import { Badge, Button, DailyTokens, EmptyState, Icon, Skeleton, cn, dayParts, toast } from "../ui"
import { Segmented } from "./ShellActivity"
import type { ShellAgent } from "./ShellPage"

const RANGES = USAGE_RANGES.map((n) => ({ value: n as number, label: n ? n + " days" : "All" }))
const CAP_TONE: Record<CapState, "err" | "warn" | "ok" | "outline"> = { paused: "err", warn: "warn", ok: "ok", none: "outline" }
const SHOW = 8

function CapBadge({ state }: { state: CapState }) {
  return <Badge variant={CAP_TONE[state]} data-cap={state}>{CAP_WORDS[state]}</Badge>
}

/** A paused or near cap: the one thing on this page that needs the owner. */
function NeedsYou({ caps, onSet }: { caps: UsageCap[]; onSet: (c: UsageCap) => void }) {
  const hot = caps.filter((c) => c.state === "paused" || c.state === "warn")
  if (!hot.length) return null
  return (
    <ul data-usage="needs" className="flex flex-col gap-1.5">
      {hot.map((c) => (
        <li key={c.key} className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
          <Icon name={c.state === "paused" ? "pause" : "triangle-alert"} className={cn("size-4 shrink-0", c.state === "paused" ? "text-destructive" : "text-warn-ink")} />
          <span className="min-w-0 flex-1">
            <span className="font-medium">{c.label}</span>{" "}
            {c.state === "paused" ? "reached its cap: new work waits until the month ends or you raise it." : "is near its cap."}{" "}
            <span className="tabular-nums text-muted-foreground">{usd(c.spent)} of {usd(c.cap ?? 0)}</span>
          </span>
          <Button size="sm" variant="outline" onClick={() => onSet(c)}>Raise the cap</Button>
        </li>
      ))}
    </ul>
  )
}

function Stat({ label, value, sub, name }: { label: string; value: ReactNode; sub?: ReactNode; name: string }) {
  return (
    <div data-usage-stat={name} className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border px-3 py-2.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-medium tabular-nums">{value}</span>
      {sub ? <span className="text-xs text-muted-foreground tabular-nums">{sub}</span> : null}
    </div>
  )
}

function Totals({ m }: { m: CostPageModel }) {
  const span = m.range > 0 ? "last " + m.range + " days" : "every day kept"
  const before = m.range > 0 ? m.agents.reduce((n, a) => n + a.prev, 0) : 0
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <Stat name="month" label="This month" value={m.month ? usd(m.month.spent) : "Not read"}
        sub={m.month ? (m.month.cap ? "of " + usd(m.month.cap) + " cap" : "No cap") : "The caps could not be read."} />
      <Stat name="spent" label={"Spent, " + span} value={usd(m.total)}
        sub={before > 0 ? change((m.total - before) / before) + " on the " + m.range + " days before" : usd(m.avgDaily) + " a day"} />
      <Stat name="runs" label="Runs" value={m.runs} sub={m.runs ? usd(m.total / m.runs) + " a run" : undefined} />
      <Stat name="cache" label="Read from cache" value={m.cacheHit == null ? "None" : Math.round(m.cacheHit * 100) + "%"}
        sub={m.cacheSaved > 0 ? "about " + usd(m.cacheSaved) + " saved" : undefined} />
    </div>
  )
}

/** Each agent's spend in the period, costliest first; 8, then Show all. */
function Agents({ m, names, onCap }: { m: CostPageModel; names: Record<string, string>; onCap: (id: string) => void }) {
  const [all, setAll] = useState(false)
  if (!m.agents.length) return null
  const rows = all ? m.agents : m.agents.slice(0, SHOW)
  const cols = "grid-cols-[minmax(0,1fr)_5rem_3.5rem] sm:grid-cols-[minmax(0,1fr)_5.5rem_4rem_5rem_5rem_13rem]"
  return (
    <section aria-labelledby="usage-agents" data-usage="agents" className="flex flex-col gap-2">
      <h2 id="usage-agents" className="px-1 text-sm font-medium">By agent <span className="font-normal text-muted-foreground tabular-nums">{m.agents.length}</span></h2>
      <div className="rounded-md border border-border">
        <div aria-hidden="true" className={cn("grid gap-x-3 border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground", cols)}>
          <span>Agent</span><span className="text-right">Spent</span><span className="text-right">Runs</span>
          <span className="hidden text-right sm:block">A run</span><span className="hidden text-right sm:block">Change</span><span className="hidden text-right sm:block">This month</span>
        </div>
        {rows.map((a) => (
          <div key={a.id} data-usage-agent={a.id} className={cn("group grid min-h-9 items-center gap-x-3 border-b border-border px-3 py-1.5 text-[13px] last:border-b-0", cols)}>
            <span className="min-w-0 truncate">{names[a.id] || a.id}{a.unpriced ? <span className="ml-1.5 text-xs text-muted-foreground">{a.unpriced} unpriced</span> : null}</span>
            <span className="text-right tabular-nums">{usd(a.spend)}</span>
            <span className="text-right tabular-nums">{a.runs}</span>
            <span className="hidden text-right tabular-nums text-muted-foreground sm:block">{a.perRun == null ? "" : usd(a.perRun)}</span>
            <span className="hidden text-right tabular-nums text-muted-foreground sm:block">{a.change == null ? "" : change(a.change)}</span>
            <span className="hidden items-center justify-end gap-1.5 sm:flex">
              {a.cap ? <span className="whitespace-nowrap tabular-nums text-xs text-muted-foreground">{usd(a.monthSpent ?? 0)} of {usd(a.cap)}</span> : null}
              <Button size="xs" variant="ghost" className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100" onClick={() => onCap(a.id)}>
                {a.cap ? "Change cap" : "Set a cap"}
              </Button>
            </span>
          </div>
        ))}
      </div>
      {m.agents.length > SHOW ? (
        <Button size="sm" variant="ghost" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show all (" + m.agents.length + ")"}
        </Button>
      ) : null}
    </section>
  )
}

/** Every cap on every machine: spend this month (UTC) against it. */
function Caps({ caps, multi, onSet, onAdd }: { caps: UsageCap[]; multi: boolean; onSet: (c: UsageCap) => void; onAdd: () => void }) {
  return (
    <section aria-labelledby="usage-caps" data-usage="caps" className="flex flex-col gap-2">
      <div className="flex items-center gap-2 px-1">
        <h2 id="usage-caps" className="text-sm font-medium">Monthly caps</h2>
        <Button size="sm" variant="outline" className="ml-auto" onClick={onAdd} disabled={!caps.length}>Set a cap</Button>
      </div>
      <p className="px-1 text-xs text-muted-foreground">A cap pauses the agent, the project or every agent once it is reached, until the month ends or you raise it.</p>
      {caps.length ? (
        <ul className="rounded-md border border-border">
          {caps.map((c) => (
            <li key={c.key} className="group flex min-h-9 items-center gap-3 border-b border-border px-3 py-1.5 text-[13px] last:border-b-0">
              <span className="min-w-0 flex-1 truncate">{c.label}{multi ? <span className="ml-1.5 text-xs text-muted-foreground">{c.machine}</span> : null}</span>
              <span className="tabular-nums">{usd(c.spent)}{c.cap ? " of " + usd(c.cap) : ""}</span>
              <CapBadge state={c.state} />
              <Button size="xs" variant="ghost" className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100" onClick={() => onSet(c)}>Change</Button>
            </li>
          ))}
        </ul>
      ) : <p className="px-1 text-sm text-muted-foreground" role="status">The caps could not be read. Select Refresh to try again.</p>}
    </section>
  )
}

/** Set, change or remove a cap on one machine. */
function CapDialog({ open, onOpenChange, machines, start, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; machines: UsageMachineBudgets[]
  start: { machine?: string; scope?: string }; onSaved: () => void
}) {
  const ok = machines.filter((m) => m.budgets?.fleet)
  const [machine, setMachine] = useState(start.machine ?? ok[0]?.name ?? "")
  const m = ok.find((x) => x.name === machine) ?? ok[0]
  const scopes = capScopes(m?.budgets)
  const [scope, setScope] = useState(start.scope ?? "fleet")
  const picked = scopes.find((s) => s.value === scope) ?? scopes[0]
  const [dollars, setDollars] = useState<string | null>(null)
  const value = dollars ?? (picked?.cap ? String(picked.cap) : "")
  const submit = async (): Promise<Invalid> => {
    if (!m || !picked) return { text: "The caps could not be read." }
    const read = capBody(picked.value, value)
    if ("error" in read) return { field: "usd", text: read.error }
    await saveCap(read.body, m.peer)
    toast.success(read.body.monthlyUsd ? "Saved. It applies now; paused work resumes if the new cap allows it." : "Saved: no cap.")
    onSaved()
  }
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title="Monthly cap" description="Spend this month (UTC) stops at the cap. Leave the dollars empty for no cap." submit="Save" onSubmit={submit}>
      {ok.length > 1 ? (
        <Field label="Machine"><Choice label="Machine" value={m?.name ?? ""} onChange={(v) => { setMachine(v); setScope("fleet"); setDollars(null) }} options={ok.map((x) => ({ value: x.name, label: x.name }))} /></Field>
      ) : null}
      <Field label="Cap for"><Choice label="Cap for" value={picked?.value ?? "fleet"} onChange={(v) => { setScope(v); setDollars(null) }} options={scopes.map((s) => ({ value: s.value, label: s.label }))} /></Field>
      <Field label="Dollars a month">
        <input className={dialogInput + " tabular-nums"} type="number" min={0} max={1000000} step={1} inputMode="decimal" placeholder="No cap" value={value} onChange={(e) => setDollars(e.target.value)} autoFocus />
      </Field>
    </FormDialog>
  )
}

/** Saves the range's days as the old page's CSV. */
function saveCsv(m: CostPageModel) {
  const url = URL.createObjectURL(new Blob([costCsv(m.daily)], { type: "text/csv;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = "agentx-usage-" + (m.range ? m.range + "d" : "all") + "-" + m.today + ".csv"
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Notes({ data }: { data: UsageData }) {
  const m = data.model
  const span = m && m.range > 0 ? "the last " + m.range + " days" : "every day kept"
  const unpriced = m?.unpricedRange ? m.unpricedRange + " run" + (m.unpricedRange === 1 ? "" : "s") + " in " + span + " had no price (a local model, for example): counted in runs, not in dollars."
    : m?.unpriced ? m.unpriced + " run" + (m.unpriced === 1 ? "" : "s") + " this month had no price: not in these totals." : ""
  const missed = data.missed.length ? "Not read: " + data.missed.map((x) => x.name + " (" + x.why + ")").join(", ") + ". " + (data.missed.length === 1 ? "Its" : "Their") + " spend is not in these numbers." : ""
  if (!unpriced && !missed) return null
  return (
    <div className="flex flex-col gap-1 px-1 text-xs text-muted-foreground" role="note" data-usage="notes">
      {missed ? <p>{missed}</p> : null}
      {unpriced ? <p>{unpriced}</p> : null}
    </div>
  )
}

export function UsageBody({ data, names, error, onRetry, onCap }: {
  data?: UsageData; names: Record<string, string>; error: string | null; onRetry: () => void
  onCap: (start: { machine?: string; scope?: string }) => void
}) {
  const caps = useMemo(() => usageCaps(data?.machines ?? []), [data])
  if (error || data?.error) {
    return (
      <EmptyState title="Could not read the usage" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error || data?.error}</span>
      </EmptyState>
    )
  }
  if (!data?.model) return <div className="flex flex-col gap-3 p-4" aria-busy="true"><div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[72px]" />)}</div><Skeleton className="h-40 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-2/3" /></div>
  const m = data.model
  const onSet = (c: UsageCap) => onCap({ machine: c.machine, scope: c.key.slice(c.machine.length + 1) })
  const days = dayParts(m.daily.map((d) => ({ day: d.date, tasks: d.tasks, input: d.input, output: d.output, cacheRead: d.cacheRead, cacheCreate: d.cacheCreate })))
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5 p-4">
      <NeedsYou caps={caps} onSet={onSet} />
      <Totals m={m} />
      <Notes data={data} />
      {!m.runs && !m.agents.length ? <EmptyState icon="gauge" title="Nothing ran in this period">Pick a longer period, or come back after the agents have worked.</EmptyState> : null}
      <Agents m={m} names={names} onCap={(id) => onCap({ machine: machineOf(data.machines, id), scope: "agent:" + id })} />
      {days.length ? <DailyTokens days={days} today={m.today} /> : null}
      <Caps caps={caps} multi={data.machines.filter((x) => x.budgets?.fleet).length > 1} onSet={onSet} onAdd={() => onCap({})} />
    </div>
  )
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** The pane. The machines come from the Wall read Tasks shares. */
export function UsagePane({ agents, phoneBar }: { agents?: ShellAgent[]; phoneBar?: ReactNode }) {
  const [range, setRange] = useState(30)
  const [cap, setCap] = useState<{ machine?: string; scope?: string } | null>(null)
  const qc = useQueryClient()
  const wall = useQuery({ queryKey: ["shell-tasks"], queryFn: () => apiGet<TasksReply & { nodes?: UsageNode[] }>(TASKS_URL), staleTime: 30_000 })
  const nodes = wall.data?.nodes
  const q = useQuery({
    queryKey: ["shell-usage", range, (nodes ?? []).map((n) => n.name + (n.ok === false ? "!" : "")).join(",")],
    queryFn: () => loadUsage(range, nodes),
    enabled: !!wall.data || wall.isError,
  })
  const names = useMemo(() => Object.fromEntries((agents ?? []).map((a) => [a.id, a.name])), [agents])
  const m = q.data?.model
  return (
    <section aria-label="Usage" data-shell="usage" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="truncate text-sm font-medium">Usage</h1>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" aria-label="Save the days as CSV" title="Save the days as CSV" disabled={!m} onClick={() => m && saveCsv(m)}>
            <Icon name="download" className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="size-8" aria-label="Refresh" title="Refresh" disabled={q.isFetching} onClick={() => void q.refetch()}>
            <Icon name="refresh-cw" className={cn("size-4", q.isFetching && "animate-spin")} />
          </Button>
        </div>
      </header>
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-3 py-2">
        <Segmented name="range" label="Period" value={range} items={RANGES} onPick={setRange} />
        {q.data && q.data.read.length > 1 ? <span className="whitespace-nowrap text-xs text-muted-foreground">{q.data.read.length} machines</span> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <UsageBody data={q.data} names={names} error={q.isError ? errText(q.error) : null} onRetry={() => void q.refetch()} onCap={setCap} />
      </div>
      {cap && q.data ? (
        <CapDialog key={(cap.machine ?? "") + (cap.scope ?? "")} open onOpenChange={(v) => { if (!v) setCap(null) }} machines={q.data.machines} start={cap}
          onSaved={() => void qc.invalidateQueries({ queryKey: ["shell-usage"] })} />
      ) : null}
    </section>
  )
}
