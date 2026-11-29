// --- Settings › General (#2101 ST1) ---
//
// The mock's General (shots/2101-settings-mocks, settings/general.html):
// what needs you, the agents with their on/off switch, the machines this hub
// reaches with channels and tokens, and the wiki page curator under
// Advanced. Every change saves at once through the old Settings' endpoints,
// so there is no Save button on this pane.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { apiFetch, apiGet } from "../api"
import {
  Badge, badgeVariants, Button, Icon,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch, Tooltip, TooltipContent, TooltipTrigger,
} from "../ui"
import { agentHash, settingsHash } from "./address"
import {
  ENGINE_CHOICES, activeTokens, channelSummary, engineName, initials, needsYou, nodeChecking, nodeDown, orgNode, restartWaiting,
  type AdminState, type LiveNode, type LiveReply, type OrgReply, type StateAgent, type TokenRow,
} from "./data"
import { Ago, Disclosed, Disclosure, EngineLogo, ErrorLine, PaneHeader, SettingsGroup, SettingsItem, SettingsRow, SkeletonRows, ToneDot } from "./parts"
import { AddAgentDialog } from "./AddAgentDialog"
import { paneDef } from "./panes"
import { waitingHref } from "../waiting"
import type { AgmComputer } from "../../agents/agent-form"

const PANE = "general"
const OWNER_AGENT = "__owner"

/** A write; apiFetch throws with the server's error text when it fails. */
export async function save(method: string, path: string, body: unknown): Promise<{ summary?: string }> {
  return apiFetch(path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })
}

export { EngineLogo }

/** The machines the Add agent form offers, from GET /api/admin/state (#2101 R6):
 *  this one alone when the daemon is older and does not send them. */
export function computersOf(state?: AdminState): AgmComputer[] {
  const list = Array.isArray(state?.computers) ? (state!.computers as AgmComputer[]) : []
  return list.length ? list : [{ id: "", name: typeof state?.nodeName === "string" && state.nodeName ? state.nodeName : "This computer", here: true }]
}

export function useGeneralData() {
  const state = useQuery({ queryKey: ["settings", "state"], queryFn: () => apiGet<AdminState>("/api/admin/state") })
  const org = useQuery({ queryKey: ["settings", "org"], queryFn: () => apiGet<OrgReply>("/api/admin/org") })
  const live = useQuery({ queryKey: ["settings", "live"], queryFn: () => apiGet<LiveReply>("/api/live?quick=1"), refetchInterval: 60_000 })
  const tokens = useQuery({ queryKey: ["settings", "tokens"], queryFn: () => apiGet<TokenRow[]>("/api/admin/tokens") })
  return { state, org, live, tokens }
}

export default function GeneralPane() {
  const pane = paneDef(PANE)
  const { state, org, live, tokens } = useGeneralData()
  const [adding, setAdding] = useState(false)
  const agents = state.data?.agents ?? []
  const fixes = needsYou(live.data, agents, org.data)
  return (
    <>
      <PaneHeader pane={pane} />
      <div className="flex flex-col gap-8">
        {fixes.length > 0 && (
          <SettingsGroup pane={PANE} row="needs-you" help={fixes.length === 1 ? "1 thing to fix" : `${fixes.length} things to fix`}>
            {fixes.map((f) => (
              <SettingsItem
                key={f.key} id={f.key}
                name={<><ToneDot tone={f.tone} />{f.text}</>}
                meta={f.help}
                control={<Button asChild variant="outline" size="sm"><a href={f.href}>{f.action}</a></Button>}
              />
            ))}
          </SettingsGroup>
        )}
        <AgentsGroup state={state} org={org.data} onAdd={() => setAdding(true)} />
        <MachinesGroup live={live} state={state.data} tokens={tokens.data} tokensFailed={tokens.isError} />
        <section data-slot="settings-group" aria-label="Advanced" className="rounded-xl border border-border bg-card/50 px-5 shadow-xs">
          <Disclosure id="general-advanced" label="Advanced">
            <CuratorRows state={state.data} />
          </Disclosure>
        </section>
      </div>
      <AddAgentDialog open={adding} onOpenChange={setAdding} taken={agents.map((a) => a.id)} computers={computersOf(state.data)} />
    </>
  )
}

function AgentsGroup({ state, org, onAdd }: { state: ReturnType<typeof useGeneralData>["state"]; org?: OrgReply; onAdd: () => void }) {
  const client = useQueryClient()
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string } | null>(null)
  const hold = useMutation({
    mutationFn: (v: { agent: string; paused: boolean }) => save("POST", "/api/admin/wall/settings/org/hold", v),
    onSuccess: (_r, v) => {
      setNote({ tone: "ok", text: v.paused ? `@${v.agent} is off: it starts no run until you turn it back on.` : `@${v.agent} is on.` })
      return client.invalidateQueries({ queryKey: ["settings", "org"] })
    },
    onError: (e, v) => setNote({ tone: "err", text: `@${v.agent} not changed: ${(e as Error).message}` }),
  })
  const agents = state.data?.agents ?? []
  const on = agents.filter((a) => orgNode(org, a.id)?.status !== "paused" && orgNode(org, a.id)?.status !== "waiting").length
  const help = state.data ? `${agents.length} agents · ${on} on · Off stops an agent starting new runs` : undefined
  return (
    <SettingsGroup
      pane={PANE} row="agents" help={help}
      action={<Button variant="outline" size="sm" onClick={onAdd} data-row="add-agent"><Icon name="plus" className="size-3.5" />Add agent</Button>}
    >
      {state.isPending ? <SkeletonRows /> : state.isError ? (
        <ErrorLine text={`Could not read agentx.json: ${(state.error as Error).message}`} onRetry={() => state.refetch()} />
      ) : agents.length === 0 ? (
        <div className="flex items-center justify-between gap-4 py-4 text-sm text-muted-foreground">
          No agents yet.<Button variant="outline" size="sm" onClick={onAdd}>Add agent</Button>
        </div>
      ) : agents.map((a) => <AgentItem key={a.id} agent={a} org={org} busy={hold.isPending && hold.variables?.agent === a.id} onHold={(paused) => hold.mutate({ agent: a.id, paused })} />)}
      {note && <p role="status" className={note.tone === "err" ? "py-2.5 text-xs text-destructive" : "py-2.5 text-xs text-muted-foreground"}>{note.text}</p>}
    </SettingsGroup>
  )
}

function AgentItem({ agent: a, org, busy, onHold }: { agent: StateAgent; org?: OrgReply; busy: boolean; onHold: (paused: boolean) => void }) {
  const node = orgNode(org, a.id)
  const name = a.name || a.id
  const waiting = node?.status === "waiting"
  const isOn = node?.status !== "paused"
  const open = agentHash(a.id)
  return (
    <SettingsItem
      id={"agent-" + a.id}
      muted={!waiting && !isOn}
      lead={<span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-[11px] font-semibold text-muted-foreground">{initials(name)}</span>}
      name={<a href={open} className="font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{name}<span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">@{a.id}</span></a>}
      meta={<>
        {node?.title && <><span>{node.title}</span><span aria-hidden="true">·</span></>}
        <EngineLogo tier={a.tier} /><span>{engineName(a.tier)}</span>
        {a.model && <><span aria-hidden="true">·</span><span className="font-mono text-xs">{a.model}</span></>}
        {a.access === "public" && <><span aria-hidden="true">·</span><span>public API</span></>}
      </>}
      badge={waiting ? (
        <a href={waitingHref()} title="It starts once you approve it" className={badgeVariants({ variant: "warn" })}>Waits for approval</a>
      ) : undefined}
      control={<>
        {!waiting && <Switch checked={isOn} disabled={busy} onCheckedChange={(v) => onHold(!v)} aria-label={(isOn ? "Turn off " : "Turn on ") + name} />}
        <Tooltip>
          <TooltipTrigger asChild>
            <a href={open} aria-label={"Open " + name} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Icon name="chevron-right" className="size-3.5" />
            </a>
          </TooltipTrigger>
          <TooltipContent>Open settings</TooltipContent>
        </Tooltip>
      </>}
    />
  )
}

function machineBadge(n: LiveNode) {
  if (nodeChecking(n)) return <Badge variant="secondary">Checking</Badge>
  if (nodeDown(n)) return <Badge variant="err">Not answering</Badge>
  if (restartWaiting(n)) return <Badge variant="warn">Restart waiting</Badge>
  return <Badge variant="ok">Answering</Badge>
}

function MachinesGroup({ live, state, tokens, tokensFailed }: {
  live: ReturnType<typeof useGeneralData>["live"]; state?: AdminState; tokens?: TokenRow[]; tokensFailed: boolean
}) {
  const nodes = live.data?.nodes ?? []
  const ch = state?.exists === false ? null : state ? channelSummary(state) : undefined
  const off = ch ? ch.set.filter((c) => !ch.on.includes(c)) : []
  const nTokens = activeTokens(tokens)
  const link = (href: string, text: string) => (
    <Button asChild variant="ghost" size="sm"><a href={href}>{text}<Icon name="chevron-right" className="size-3.5" /></a></Button>
  )
  return (
    <SettingsGroup pane={PANE} row="machines">
      {live.isPending ? <SkeletonRows /> : live.isError ? (
        <ErrorLine text="Could not reach the machines just now." onRetry={() => live.refetch()} />
      ) : nodes.map((n) => {
        const who = (n.agents ?? []).map((a) => a.id || a.name).filter(Boolean).join(", ")
        const since = nodeDown(n) && n.staleSince ? <Ago iso={n.staleSince} prefix="Last answered " /> : null
        const meta = [n.version && !since ? `v${n.version}` : "", who].filter(Boolean).join(" · ")
        return <SettingsItem key={n.name} id={"machine-" + n.name} name={<span className="font-mono text-[13px] font-normal">{n.name}</span>} meta={<>{since}{since && meta && <span aria-hidden="true">·</span>}{meta}</>} badge={machineBadge(n)} />
      })}
      <SettingsRow
        pane={PANE} row="channels"
        help={ch ? (ch.set.length ? `${ch.on.join(", ") || "None"} on${off.length ? ` · ${off.join(", ")} off` : ""}` : "None set up yet") : undefined}
        control={ch && link(settingsHash("channels"), `${ch.on.length} of ${ch.set.length} on`)}
      />
      <SettingsRow
        pane={PANE} row="tokens"
        control={tokensFailed ? <span className="text-xs text-muted-foreground">Could not read</span> : nTokens != null && link(settingsHash("mesh"), `${nTokens} active`)}
      />
    </SettingsGroup>
  )
}

function CuratorRows({ state }: { state?: AdminState }) {
  const client = useQueryClient()
  const cur = state?.wikiCurator ?? { enabled: true, agent: "" }
  const [error, setError] = useState("")
  const put = useMutation({
    mutationFn: (v: { enabled: boolean; agent: string }) => save("POST", "/api/admin/wall/settings/wiki/curator", v),
    onSuccess: () => { setError(""); return client.invalidateQueries({ queryKey: ["settings", "state"] }) },
    onError: (e) => setError("Not saved: " + (e as Error).message),
  })
  const enabled = cur.enabled !== false
  const agent = cur.agent || ""
  return (
    <>
      <SettingsRow
        pane={PANE} row="curator"
        help={error ? <span className="text-destructive">{error}</span> : undefined}
        control={<Switch checked={enabled} disabled={!state || put.isPending} onCheckedChange={(v) => put.mutate({ enabled: v, agent })} aria-label="Wiki page curator" />}
      />
      <SettingsRow
        pane={PANE} row="curator-agent"
        control={
          <Select value={agent || OWNER_AGENT} disabled={!state || put.isPending} onValueChange={(v) => put.mutate({ enabled, agent: v === OWNER_AGENT ? "" : v })}>
            <SelectTrigger className="w-[180px]" aria-label="Agent that answers"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={OWNER_AGENT}>The page's owner</SelectItem>
              {(state?.agents ?? []).map((a) => <SelectItem key={a.id} value={a.id}>{a.name || a.id}</SelectItem>)}
            </SelectContent>
          </Select>
        }
      />
    </>
  )
}

// The Add agent dialog moved to AddAgentDialog.tsx (#2101 R6); its fold lives in parts.tsx.
export { Disclosed }
