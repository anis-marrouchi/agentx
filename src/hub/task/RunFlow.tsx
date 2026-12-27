// --- The Task page's Flow tab: how a run spent its tokens, time and cost (#3138) ---
//
// The owner 2026-12-09: "I want to be visible, visual on this thing ... the usage,
// the time it takes, the costs ... all these must be accurate." The tab
// draws the run in view as a waterfall of its model calls, each with the
// tools it called nested under it, then what filled the prompt of call 1,
// then the checks that the boxes add up to what AgentX recorded. While the
// run goes, the flow is read again every few seconds, so it builds as the
// run works. The node reads the run row and its Claude Code log
// (src/traces/flow); this file only draws.
import { useQuery } from "@tanstack/react-query"
import { apiGet } from "../api"
import { AfLoader, Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Icon, RunWaterfall, Skeleton, cn, flowParts, span, tokens } from "../ui"
import type { RunFlow as Flow } from "@/traces/flow/types"
import { isRunning, runNodeUrl, runView, runningTaskIds, sideRun, type RequestRun } from "./runs"
import type { LiveSnapshot, TaskNode } from "./task-data"

const q = (p: Record<string, string>) => new URLSearchParams(p).toString()

/** The flow of one run, from the node that ran it. */
export function flowQuery(node: string, task: string, going: boolean) {
  return {
    queryKey: ["run-flow", node, task],
    queryFn: () => apiGet<Flow>("/api/task/flow?" + q({ node, task })),
    staleTime: going ? 0 : 60_000,
    refetchInterval: going ? 4_000 : (false as const),
  }
}

/** "17 calls, 22 tools · 1 m 49 s · 497 k in, 8.6 k out · $0.751": the run's
 *  totals as the run row has them. */
export function flowSummary(f: Flow): string {
  const calls = f.boxes.filter((b) => b.kind === "call").length
  const tools = f.boxes.filter((b) => b.kind === "tool").length
  const r = f.run
  const inTokens = r.tokens.input + r.tokens.cacheRead + r.tokens.cacheWrite
  const parts = [calls + (calls === 1 ? " call" : " calls") + ", " + tools + (tools === 1 ? " tool" : " tools")]
  if (r.durationMs != null) parts.push(span(r.durationMs))
  if (inTokens || r.tokens.output) parts.push(tokens(inTokens) + " in, " + tokens(r.tokens.output) + " out")
  if (r.costUsd != null) parts.push("$" + r.costUsd.toFixed(3))
  return parts.join(" · ")
}

export default function RunFlow({ runs, taskNode, live, run, watched }: {
  runs: RequestRun[]; taskNode: TaskNode | null | undefined; live: LiveSnapshot | undefined; run: string | null; watched: string | null
}) {
  const running = runningTaskIds(live)
  const shown = sideRun(runView(runs, run, running, watched), null)
  const going = !!shown && isRunning(shown, running)
  const node = runNodeUrl(taskNode, live, shown?.taskId)
  const flow = useQuery({ ...flowQuery(node, shown?.taskId ?? "", going), enabled: !!shown && !!node })

  if (!shown) return <p className="px-1 text-[13px] text-muted-foreground">No run yet. The flow shows once an agent starts on this.</p>
  if (flow.isPending) return <Skeleton aria-label="Loading the flow" className="h-40 w-full rounded-xl" />
  if (flow.isError || !flow.data) {
    return (
      <div className="flex flex-col items-start gap-2 px-1 text-[13px] text-muted-foreground">
        <p>The flow could not be read{flow.error instanceof Error ? ": " + flow.error.message : "."}</p>
        <Button size="sm" variant="outline" onClick={() => void flow.refetch()}><Icon name="rotate-ccw" />Retry</Button>
      </div>
    )
  }
  const f = flow.data
  const { steps, marker } = flowParts(f)
  const prompt = f.boxes.find((b) => b.kind === "prompt")
  return (
    <div data-slot="run-flow" data-state={going ? "running" : "done"} className="flex flex-col gap-4" aria-busy={going || undefined}>
      {going && <AfLoader>Building as the run works</AfLoader>}
      {steps.length ? (
        <RunWaterfall steps={steps} title="How the run spent its tokens" summary={flowSummary(f)} marker={marker} />
      ) : null}
      {prompt?.blocks?.length ? <PromptBlocks total={prompt.tokens?.prompt ?? 0} blocks={prompt.blocks} /> : null}
      {!going && f.checks.length ? <FlowChecks checks={f.checks} /> : null}
      {f.gaps.length ? (
        <ul data-slot="run-flow-gaps" className="flex flex-col gap-1 px-1 text-xs text-muted-foreground">
          {f.gaps.map((g) => <li key={g} className="flex items-start gap-1.5"><Icon name="info" className="mt-0.5 size-3.5 shrink-0" />{g}</li>)}
        </ul>
      ) : null}
    </div>
  )
}

/** What filled the prompt of call 1, biggest marked. Folded by default:
 *  the waterfall answers the tab's question, this explains call 1. */
function PromptBlocks({ total, blocks }: { total: number; blocks: NonNullable<Flow["boxes"][number]["blocks"]> }) {
  const biggest = blocks.reduce((m, b) => (b.chars > m.chars ? b : m), blocks[0])
  return (
    <Collapsible data-slot="run-flow-prompt" className="px-1">
      <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-sm text-[13px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <Icon name="chevron-right" className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
        Prompt of call 1
        <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">{tokens(total)} tokens</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-2 flex flex-col text-xs [&>li]:border-t [&>li]:border-border">
          {blocks.map((b) => (
            <li key={b.name} className="flex items-center gap-2 py-1.5" aria-label={`${b.name}, ${b.chars} characters, about ${b.estTokens} tokens`}>
              <span className="min-w-0 flex-1 truncate" title={b.name}>{b.name}</span>
              {b === biggest && <span className="rounded-sm bg-muted px-1 py-px text-[11px]">Biggest</span>}
              <span className="w-14 text-right text-muted-foreground tabular-nums">~{tokens(b.estTokens)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-[11px] text-muted-foreground">The total is measured. The split is by size, so each part is an estimate.</p>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Whether the boxes add up to what AgentX recorded for the run. */
function FlowChecks({ checks }: { checks: Flow["checks"] }) {
  const ok = checks.every((c) => c.ok)
  return (
    <section data-slot="run-flow-checks" aria-label="Checks" className="flex flex-col gap-1 px-1">
      <h3 className={cn("text-[13px] font-medium", !ok && "text-err-ink")}>{ok ? "The numbers add up" : "Some numbers do not add up"}</h3>
      <ul className="flex flex-col gap-1 text-xs">
        {checks.map((c) => (
          <li key={c.name} className={cn("flex items-start gap-1.5", c.ok ? "text-muted-foreground" : "text-err-ink")}>
            <Icon name={c.ok ? "circle-check" : "circle-x"} className="mt-0.5 size-3.5 shrink-0" />
            <span className="[overflow-wrap:anywhere]">{c.name}{c.ok ? "" : ": off by " + Object.entries(c.detail).filter(([, v]) => v !== 0).map(([k, v]) => k + " " + v).join(", ")}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
