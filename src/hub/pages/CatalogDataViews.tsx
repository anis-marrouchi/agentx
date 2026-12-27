// The catalog's data views (#2755): the four examples of orca-design
// advanced-components.md, each fed through its adapter from a record read on
// 30 Nov 2026 from a running AgentX. Times, counts and shares are the real
// ones; step and desk names that named clients are changed.
import {
  DailyTokens, RequestLanes, toast, RunWaterfall, UsageMeter, dayParts, laneParts, usageParts, waterfallParts,
  type LaneStepLike, type RunEntryLike,
} from "../ui"

/** When the records were read: every view draws "now" from it, so shots are stable. */
const NOW = 1796041827520

/** request_plan_steps of a 4-step request on #2755 (daemon db). */
const PLAN: LaneStepLike[] = [
  { idx: 1, name: "Post the research on the issue", agentId: "build-agent", state: "done", dispatchedAt: 1796034959142, updatedAt: 1796034979406 },
  { idx: 2, name: "Write the design note", agentId: "build-agent", state: "done", dispatchedAt: 1796034980411, updatedAt: 1796035637469 },
  { idx: 3, name: "Review the design note", agentId: "review-agent", state: "done", dispatchedAt: 1796036633732, updatedAt: 1796037194694 },
  { idx: 4, name: "First components PR", agentId: "build-agent", state: "active", dispatchedAt: 1796037609937, updatedAt: 1796038744683 },
]
const NAMES: Record<string, string> = { "build-agent": "Builder", "review-agent": "Reviewer" }

/** History of a cx-intake run, 30 Nov 12:30Z (workflows/_runs). */
const RUN: RunEntryLike[] = [
  { nodeId: "whatsapp", status: "ok", startedAt: "2026-11-30T12:30:31.109Z", at: "2026-11-30T12:30:31.718Z", durationMs: 610 },
  { nodeId: "email", status: "ok", startedAt: "2026-11-30T12:30:31.720Z", at: "2026-11-30T12:30:31.885Z", durationMs: 165 },
  { nodeId: "desk_a", status: "ok", startedAt: "2026-11-30T12:30:31.886Z", at: "2026-11-30T12:30:36.764Z", durationMs: 4878 },
  { nodeId: "desk_b", status: "ok", startedAt: "2026-11-30T12:30:36.777Z", at: "2026-11-30T12:30:37.779Z", durationMs: 1002 },
  { nodeId: "collect", status: "ok", startedAt: "2026-11-30T12:30:37.782Z", at: "2026-11-30T12:30:37.991Z", durationMs: 209 },
  { nodeId: "link_check", status: "paused", startedAt: "2026-11-30T12:30:38.003Z", at: "2026-11-30T12:30:38.005Z", durationMs: 4 },
  { nodeId: "link_check", status: "resumed", at: "2026-11-30T12:30:59.235Z" },
  { nodeId: "reply_check", status: "paused", startedAt: "2026-11-30T12:30:59.247Z", at: "2026-11-30T12:30:59.251Z", durationMs: 6 },
  { nodeId: "reply_check", status: "resumed", at: "2026-11-30T12:31:15.137Z" },
  { nodeId: "done", status: "ok", startedAt: "2026-11-30T12:31:15.147Z", at: "2026-11-30T12:31:15.149Z", durationMs: 2 },
]
const STEP_TITLES: Record<string, string> = {
  whatsapp: "Read WhatsApp", email: "Read email", desk_a: "Read help desk A", desk_b: "Read help desk B",
  collect: "Collect requests", link_check: "link check", reply_check: "reply check", done: "Finish",
}

/** The daemon's /usage/plan reading at NOW; the week's rate measured from the stored readings (#3137). */
const USAGE = [{ name: "Claude", active: true, rows: [
  { window: "seven_day", utilization: 0.42, resetsAt: 1796400000412, burnPerHour: 0.6 },
  { window: "seven_day_fable", utilization: 0.01, resetsAt: 1796400000413 },
] }]

/** usage_daily summed over agents and models, 24-30 Nov. */
const DAYS = [
  { day: "2026-11-24", tasks: 462, input: 7929056, output: 2065120, cacheRead: 484743582, cacheCreate: 9648514 },
  { day: "2026-11-25", tasks: 582, input: 12222, output: 2503142, cacheRead: 409277583, cacheCreate: 18948345 },
  { day: "2026-11-26", tasks: 1722, input: 35234, output: 6970105, cacheRead: 1215132929, cacheCreate: 59887119 },
  { day: "2026-11-27", tasks: 1439, input: 27616, output: 5454527, cacheRead: 928476912, cacheCreate: 43967276 },
  { day: "2026-11-28", tasks: 1367, input: 6413649, output: 6528888, cacheRead: 1059531504, cacheCreate: 43887951 },
  { day: "2026-11-29", tasks: 895, input: 18606, output: 3738931, cacheRead: 639626268, cacheCreate: 29925233 },
  { day: "2026-11-30", tasks: 661, input: 12914, output: 2630633, cacheRead: 428844713, cacheCreate: 21677782 },
]
/** usage_daily per agent, same days, the six largest. */
const AGENTS = [
  { name: "Reviewer", tokens: 1626657538 }, { name: "Desk", tokens: 1105797073 }, { name: "Builder", tokens: 1103798952 },
  { name: "Operations", tokens: 956450076 }, { name: "Writer", tokens: 273550830 }, { name: "Assistant", tokens: 152519767 },
]

export function DataViews() {
  return (
    <div className="grid w-full items-start gap-4 lg:grid-cols-2">
      <RequestLanes steps={laneParts(PLAN, (id) => NAMES[id] ?? id)} now={NOW} />
      <RunWaterfall steps={waterfallParts(RUN, (id) => STEP_TITLES[id] ?? id)} />
      <UsageMeter windows={usageParts(USAGE)} now={NOW} onSwitch={() => toast("In the Hub this moves new runs to the next account.")} />
      <DailyTokens days={dayParts(DAYS)} agents={AGENTS} today="2026-11-30" />
    </div>
  )
}
