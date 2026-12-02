// --- The Usage page in the simple shell: its data side (#2457) ---
//
// The old Hub's Usage (#view=cost, wall-cost.client.ts) read the cost and
// the month's budgets from every machine the feed reads, added them up and
// let the owner set a monthly cap. This is the same read for the React pane
// (pages/ShellUsage.tsx): the machines come from the Wall reply Tasks
// already reads (TASKS_URL, its `nodes`), each one is asked through the
// dashboard's peer header, and the numbers are wall-cost.ts's own
// (mergeCost, mergeBudgets, costPageModel), so both pages show the same
// figures. No daemon change.
import { apiFetch, apiPost } from "./api"
import {
  COST_RANGES, costCsv, costFetchRange, costPageModel, mergeBudgets, mergeCost,
  type BudgetRowLike, type BudgetsReply, type CostPageModel, type CostReply,
} from "../daemon/ui/pages/wall-cost"

export { COST_RANGES as USAGE_RANGES, costCsv, type CostPageModel }

export const USAGE_COST_URL = "/api/admin/observability/cost?range="
export const USAGE_BUDGETS_URL = "/api/admin/observability/budgets"
export const USAGE_BUDGET_SAVE_URL = "/api/admin/wall/budget"

/** A machine of the Wall reply: this one has no peer. */
export interface UsageNode { name: string; peer?: string | null; ok?: boolean; error?: string }
export interface UsageMachine { name: string; peer: string | null }
export interface UsageMissed { name: string; why: string }

/** The machines to read, and the ones that cannot be, with why (as the old page). */
export function usageMachines(nodes: readonly UsageNode[] | undefined): { read: UsageMachine[]; missed: UsageMissed[] } {
  const read: UsageMachine[] = [], missed: UsageMissed[] = []
  ;(nodes ?? []).forEach((n, i) => {
    if (i === 0 && !n.peer) read.push({ name: n.name, peer: null })
    else if (n.ok && n.peer) read.push({ name: n.name, peer: n.peer })
    else missed.push({ name: n.name, why: n.error && /timed out/.test(n.error) ? "did not answer in time" : "does not answer" })
  })
  if (!read.length) read.push({ name: "this machine", peer: null })
  return { read, missed }
}

/** A failed read in plain words. */
export function usageWhy(e: unknown): string {
  const status = (e as { status?: number })?.status
  if (status === 401 || status === 403) return "refused this dashboard's key"
  if (status === 404) return "has no cost figures to send"
  if (status) return "answered with an error"
  return /timed out/i.test(String((e as Error)?.message)) ? "did not answer in time" : "did not answer"
}

export interface UsageMachineBudgets extends UsageMachine { budgets: BudgetsReply | null }

export interface UsageData {
  model: CostPageModel | null
  /** Machines read for the cost; the ones that were not, with why. */
  read: string[]
  missed: UsageMissed[]
  /** Each machine's budgets, for the caps and the form (null: not read). */
  machines: UsageMachineBudgets[]
  /** Every machine's cost read failed: what to show instead. */
  error: string | null
}

type Get = <T>(path: string, peer: string | null) => Promise<T>
const peerGet: Get = (path, peer) => apiFetch(path, peer ? { headers: { "X-Agentx-Peer": peer } } : {})

/** Reads the cost and the budgets on every machine and adds them up. */
export async function loadUsage(range: number, nodes: readonly UsageNode[] | undefined, get: Get = peerGet, today?: string): Promise<UsageData> {
  const ms = usageMachines(nodes)
  const [costs, budgets] = await Promise.all([
    Promise.allSettled(ms.read.map((m) => get<CostReply>(USAGE_COST_URL + costFetchRange(range), m.peer))),
    Promise.allSettled(ms.read.map((m) => get<BudgetsReply>(USAGE_BUDGETS_URL, m.peer))),
  ])
  const ok: CostReply[] = [], read: string[] = [], missed = [...ms.missed]
  costs.forEach((r, i) => {
    const name = ms.read[i].name
    if (r.status === "fulfilled" && Array.isArray(r.value?.days)) { ok.push(r.value); read.push(name) }
    else missed.push({ name, why: r.status === "rejected" ? usageWhy(r.reason) : "sent no figures" })
  })
  const machines = ms.read.map((m, i) => ({ ...m, budgets: budgets[i].status === "fulfilled" ? (budgets[i] as PromiseFulfilledResult<BudgetsReply>).value : null }))
  const all = mergeBudgets(machines.map((m) => m.budgets))
  return {
    model: ok.length ? costPageModel(mergeCost(ok), all, range, today) : null,
    read, missed, machines,
    error: ok.length ? null : missed.map((m) => m.name + " " + m.why).join("; "),
  }
}

/** Money as the old page writes it, so the figures match. */
export function usd(x: number): string {
  const n = Number.isFinite(Number(x)) ? Number(x) : 0
  if (Math.abs(n) >= 10000) return "$" + (n / 1000).toFixed(1) + "K"
  if (n === 0) return "$0"
  if (Math.abs(n) < 0.01) return "$" + n.toFixed(4)
  return "$" + n.toFixed(2)
}

/** A change as a signed percent: "+12%", "-4%". */
export const change = (x: number) => (x > 0 ? "+" : x < 0 ? "-" : "") + Math.abs(Math.round(x * 100)) + "%"

export type CapState = "paused" | "warn" | "ok" | "none"
/** One status per cap, as the old page: Paused, Near cap, On track, No cap. */
export function capState(b: BudgetRowLike | undefined): CapState {
  if (!b?.capUsd) return "none"
  return b.state === "paused" ? "paused" : b.state === "warn" ? "warn" : "ok"
}
export const CAP_WORDS: Record<CapState, string> = { paused: "Paused", warn: "Near cap", ok: "On track", none: "No cap" }

export interface UsageCap { key: string; machine: string; label: string; spent: number; cap?: number; state: CapState }

/** Every cap and the fleet line on each machine, paused and near cap first. */
export function usageCaps(machines: readonly UsageMachineBudgets[]): UsageCap[] {
  const out: UsageCap[] = []
  for (const m of machines) {
    const b = m.budgets
    if (!b?.fleet) continue
    const add = (key: string, label: string, r: BudgetRowLike) =>
      out.push({ key: m.name + "|" + key, machine: m.name, label, spent: r.spentUsd || 0, ...(r.capUsd ? { cap: r.capUsd } : {}), state: capState(r) })
    add("fleet", "All agents", b.fleet)
    for (const p of b.projects ?? []) if (p.name && (p.capUsd || p.spentUsd)) add("project:" + p.name, "Project " + p.name, p)
    for (const a of b.agents ?? []) if (a.agentId && a.capUsd) add("agent:" + a.agentId, "@" + a.agentId, a)
  }
  const rank: Record<CapState, number> = { paused: 0, warn: 1, ok: 2, none: 3 }
  return out.sort((a, b) => rank[a.state] - rank[b.state])
}

/** What the cap form offers on a machine: every agent and project, and the fleet; with its cap now. */
export function capScopes(b: BudgetsReply | null | undefined): Array<{ value: string; label: string; cap?: number }> {
  if (!b?.fleet) return []
  const out: Array<{ value: string; label: string; cap?: number }> = [{ value: "fleet", label: "All agents", cap: b.fleet.capUsd }]
  for (const p of b.projects ?? []) if (p.name) out.push({ value: "project:" + p.name, label: "Project " + p.name, cap: p.capUsd })
  const ids = [...(b.agentIds ?? [])]
  for (const a of b.agents ?? []) if (a.agentId && !ids.includes(a.agentId)) ids.push(a.agentId)
  for (const id of ids) out.push({ value: "agent:" + id, label: "Agent @" + id, cap: b.agents?.find((a) => a.agentId === id)?.capUsd })
  return out
}

/** The save body for a scope and the dollars typed ("" removes the cap), or an error in words. */
export function capBody(scope: string, raw: string): { body: { scope: string; id?: string; monthlyUsd: number | null } } | { error: string } {
  const t = raw.trim()
  if (t !== "" && !(Number(t) >= 0)) return { error: "Type a number of dollars, or leave it empty for no cap." }
  const cut = scope.indexOf(":")
  return { body: { scope: cut < 0 ? scope : scope.slice(0, cut), ...(cut >= 0 ? { id: scope.slice(cut + 1) } : {}), monthlyUsd: t === "" ? null : Number(t) } }
}

/** Saves a cap on the machine that keeps it. */
export const saveCap = (body: { scope: string; id?: string; monthlyUsd: number | null }, peer: string | null) =>
  apiPost<{ ok?: boolean }>(USAGE_BUDGET_SAVE_URL, body, peer)

/** The machine that runs an agent, for its row's "Set a cap". */
export function machineOf(machines: readonly UsageMachineBudgets[], agentId: string): string | undefined {
  return machines.find((m) => m.budgets && ((m.budgets.agentIds ?? []).includes(agentId) || (m.budgets.agents ?? []).some((a) => a.agentId === agentId)))?.name
}
