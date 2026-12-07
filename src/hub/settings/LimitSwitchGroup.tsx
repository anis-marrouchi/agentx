// --- Settings › Machine › Switch on low limit (#2351 PR 4) ---
//
// The owner's settings for moving a held Claude Code agent to another CLI
// with room, and for the smaller-model step (design 7257588874). Read and
// written with /api/admin/hub/limit-switch (agents/limit-switch-view.ts);
// the file is cli-accounts.json. The agent list starts empty: every Claude
// Code agent shows with what the other CLI would not load for it, and the
// owner turns on the CLI it may move to and ticks "may move, losing: …".
// Allowed agents come first; the rest sit under a fold.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { apiFetch, apiGet } from "../api"
import { Switch } from "../ui"
import { WriteNote, type Note } from "./fields"
import { Disclosure, ErrorLine, SettingsGroup, SettingsItem, SettingsRow, SkeletonRows, relTime } from "./parts"

const PANE = "machine"
const API = "/api/admin/hub/limit-switch"
export const LIMIT_SWITCH_KEY = ["settings", "limit-switch"] as const

type Cli = string
interface MoveRecord { from: Cli; to: Cli; model: string; why: string; at: number }
interface AgentView {
  id: string; name?: string; clis: Cli[]; accepted: string[]
  losses: Record<Cli, string[]>; unticked: string[]; lastMove?: MoveRecord; pending?: { cli: Cli; reason: string; at: number }
}
export interface LimitSwitchState {
  cli: boolean; mayDropModel: boolean; spread?: boolean; order: Cli[]
  clis: { provider: Cli; label: string; usable: boolean; why?: string }[]
  agents: AgentView[]
}

/** The line under an agent: where it may move, what it loses, its last move. */
export function limitAgentMeta(a: AgentView, lost: string[], label: (c: Cli) => string, now = Date.now()): string {
  const parts: string[] = []
  if (a.unticked.length) parts.push("Not moved until you tick: " + a.unticked.join(", "))
  else if (a.clis.length) parts.push("May move to " + a.clis.map(label).join(", ") + (lost.length ? ", losing " + lost.join(", ") : ""))
  else parts.push("Stays on Claude Code" + (lost.length ? "; a move would lose " + lost.join(", ") : ""))
  if (a.pending) parts.push("Asked to move to " + label(a.pending.cli))
  if (a.lastMove) parts.push(`Moved to ${label(a.lastMove.to)} ${relTime(a.lastMove.at, now) === "now" ? "now" : relTime(a.lastMove.at, now) + " ago"}: ${a.lastMove.why}`)
  return parts.join(" · ")
}

export default function LimitSwitchGroup() {
  const client = useQueryClient()
  const q = useQuery({ queryKey: LIMIT_SWITCH_KEY, queryFn: () => apiGet<LimitSwitchState>(API) })
  const [note, setNote] = useState<Note>(null)
  const m = useMutation({
    mutationFn: (body: unknown) => apiFetch<LimitSwitchState>(API, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    onSuccess: (v) => { client.setQueryData(LIMIT_SWITCH_KEY, v); setNote({ tone: "ok", text: "Saved. New runs use it; a run under way keeps its CLI." }) },
    onError: (e) => setNote({ tone: "err", text: "Not saved: " + (e as Error).message }),
  })
  const s = q.data
  const off = !s || m.isPending
  const targets = (s?.clis ?? []).filter((c) => c.usable && c.provider !== "claude")
  const label = (c: Cli) => s?.clis.find((x) => x.provider === c)?.label ?? c
  const allowed = (s?.agents ?? []).filter((a) => a.clis.length)
  const others = (s?.agents ?? []).filter((a) => !a.clis.length)

  const agentRow = (a: AgentView) => {
    const lost = [...new Set(targets.flatMap((c) => a.losses[c.provider] ?? []))].sort()
    const ticked = lost.length > 0 && lost.every((l) => a.accepted.includes(l))
    return (
      <SettingsItem
        key={a.id} id={a.id} name={a.name ?? a.id} muted={!s?.cli}
        meta={<span>{limitAgentMeta(a, lost, label)}</span>}
        control={<>
          {targets.map((c) => (
            <label key={c.provider} className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              {c.label}
              <Switch
                checked={a.clis.includes(c.provider)} disabled={off} aria-label={`${a.name ?? a.id} may move to ${c.label}`}
                onCheckedChange={(v) => m.mutate({ agent: { id: a.id, clis: v ? [...a.clis, c.provider] : a.clis.filter((x) => x !== c.provider) } })}
              />
            </label>
          ))}
          {lost.length > 0 && (
            <label className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              May lose these
              <Switch
                checked={ticked} disabled={off} aria-label={`${a.name ?? a.id} may move, losing: ${lost.join(", ")}`}
                onCheckedChange={(v) => m.mutate({ agent: { id: a.id, accepted: v ? lost : [] } })}
              />
            </label>
          )}
        </>}
      />
    )
  }

  return (
    <SettingsGroup pane={PANE} row="ls">
      {q.isPending ? <SkeletonRows /> : q.isError ? (
        <ErrorLine text={`Could not read the switch settings: ${(q.error as Error).message}`} onRetry={() => q.refetch()} />
      ) : <>
        <SettingsRow
          pane={PANE} row="ls-cli"
          control={<Switch checked={!!s?.cli} disabled={off} onCheckedChange={(v) => m.mutate({ cli: v })} aria-label="Move to another CLI" />}
        />
        <SettingsRow
          pane={PANE} row="ls-drop"
          control={<Switch checked={!!s?.mayDropModel} disabled={off} onCheckedChange={(v) => m.mutate({ mayDropModel: v })} aria-label="Smaller model when no CLI has room" />}
        />
        <SettingsRow
          pane={PANE} row="ls-spread"
          control={<Switch checked={!!s?.spread} disabled={off} onCheckedChange={(v) => m.mutate({ spread: v })} aria-label="Spread over the CLIs with room" />}
        />
        <SettingsRow
          pane={PANE} row="ls-agents" layout="stack"
          help={allowed.length ? undefined : "None yet. Turn on the CLI an agent may move to; until then it holds as today."}
        />
        {allowed.map(agentRow)}
        {others.length > 0 && (
          <Disclosure id="ls-others" label={`Other Claude Code agents (${others.length})`}>
            {others.map(agentRow)}
          </Disclosure>
        )}
        <WriteNote note={note} />
      </>}
    </SettingsGroup>
  )
}
