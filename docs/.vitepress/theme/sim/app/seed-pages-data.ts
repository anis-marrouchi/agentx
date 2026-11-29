// --- The side pages' data: Olive & Co's past week (#2665) ---
//
// Plain data for seed-pages.ts: the Hub feed's past requests (baseFeed),
// the shop repo's open issues and PRs, what runs on its own, the projects,
// and the runs the Activity page lists. Invented: Olive & Co sells olive
// oil online. Every time is relative to ctx.now; every agent comes from
// ctx.agents, so an example with other agents still works.
import type { ForgeTask, ForgeTasksReply } from "../../../../../src/daemon/hub-forge-tasks"
import type { LiveCron, LiveCronRun, LiveRoutine } from "../../../../../src/hub/automations"
import type { ProjectRow } from "../../../../../src/hub/projects"
import type { ActivityRun } from "../../../../../src/hub/activity"
import type { SeedAgent, SeedCtx } from "./seed-types"

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
/** The node the Hub's runs are on (backend.ts SIM_NODE; kept here so this
 *  file does not load the backend). */
export const NODE_URL = "sim"
export const REPO = "olive-co/shop"

/** The example's nth agent, round the list (an example may have one agent). */
export function agentAt(ctx: SeedCtx, i: number): SeedAgent {
  const list = ctx.agents.length ? ctx.agents : [{ id: "agent", name: "Agent" }]
  return list[i % list.length]
}

const iso = (ms: number) => new Date(ms).toISOString()

// --- The Hub feed: past requests ---

/** A request as backend.ts keeps it (its `Req`: WallPost, WallEvent and
 *  WallPlanStep, the parts drawn), with the project, update time and need
 *  the Tasks pane and feed also read. */
export interface SeedReq {
  post: {
    id: string; state: string; headline: string; need?: string; owner: string; askedBy: string
    project: string | null; createdAt: number; lastMoveAt: number; updatedAt: number
    runs: number; runMs: number; lastRun: { taskId: string; agentId: string } | null
    result: { text: string; at: number; from: "reply"; taskId: string | null; agentId: string | null } | null
    closedAt: number | null; node: { name: string; peer: null; daemonUrl: string }
  }
  events: { at: number; kind: string; who: string | null; text: string; status?: string | null; ref?: string; durationMs?: number | null }[]
  plan: { idx: number; name: string; agentId: string; state: string; doneWhen: string; evidence: null; note: null; updatedAt: number }[]
}

/** One past run: its record's ask, transcript and reply (GET /api/task/history). */
export interface PastRun { taskId: string; agentId: string; ask: string; startedAt: number; durationMs: number; transcript: string; reply: string }

const call = (tool: string, input: object, result: string) => `→ ${tool}(${JSON.stringify(input)})\n← ${result}\n`

interface ReqSpec {
  id: string; headline: string; agent: number; state: "done" | "waiting_owner" | "in_progress"; project: string | null
  askedAgo: number; need?: string; steps: [string, "done" | "active" | "pending"][]
  run?: { id: string; ago: number; ms: number; lines: string; reply: string }
}

const SPECS: ReqSpec[] = [
  {
    id: "req-sales-week-48", headline: "Write the sales report for week 48", agent: 1, state: "done", project: "Shop", askedAgo: 26 * HOUR,
    steps: [["Read the week's orders", "done"], ["Write the report", "done"]],
    run: {
      id: "run-sales-week-48", ago: 25 * HOUR, ms: 4 * MIN,
      lines: call("Read", { file_path: "orders/2026-week-48.csv" }, "212 orders") +
        "💭 Compare with week 47 so the change is clear.\n" +
        call("Write", { file_path: "reports/sales-week-48.md", content: "# Sales, week 48\n\n212 orders, 9,840 EUR." }, "File written"),
      reply: "**Week 48: 212 orders, 9,840 EUR** (up 14% on week 47).\n\n- Best seller: the 3 L tin of early harvest oil (61 sold).\n- Returns: 2, both broken bottles in transit.\n\nThe full report is in reports/sales-week-48.md.",
    },
  },
  {
    id: "req-checkout-phones", headline: "Fix the checkout button on small phones", agent: 0, state: "done", project: "Shop", askedAgo: 5 * HOUR,
    steps: [["Find why the button is hidden", "done"], ["Fix it and check on a small screen", "done"]],
    run: {
      id: "run-checkout-phones", ago: 4 * HOUR, ms: 7 * MIN,
      lines: call("Read", { file_path: "site/checkout.js" }, "184 lines") +
        "💭 The cookie bar covers the button under 380 px wide.\n" +
        call("Edit", { file_path: "site/checkout.js", old_string: "bottom: 0", new_string: "bottom: var(--bar-height)" }, "Edited") +
        call("Edit", { file_path: "site/styles.css", old_string: ".pay { }", new_string: ".pay { position: sticky; }" }, "Edited"),
      reply: "Fixed. The cookie bar covered the **Pay** button on screens under 380 px. The button now sits above it.\n\nChanged site/checkout.js and site/styles.css. Checked on a 360 px screen.",
    },
  },
  {
    id: "req-december-newsletter", headline: "Send the December newsletter", agent: 2, state: "waiting_owner", project: "Newsletter", askedAgo: 3 * HOUR,
    need: "The draft is ready. Say yes and it goes to 412 customers.",
    steps: [["Write the draft", "done"], ["Get a yes", "active"], ["Send it", "pending"]],
    run: {
      id: "run-december-draft", ago: 2 * HOUR, ms: 5 * MIN,
      lines: call("Read", { file_path: "drafts/newsletter-november.md" }, "Last month's letter") +
        call("Write", { file_path: "drafts/newsletter-december.md", content: "# Gifts that taste of the sun\n\nOur gift box is back." }, "File written"),
      reply: "The December draft is ready: the gift box, the new 1 L tin, and order dates for delivery before the holidays. It waits for your yes before it goes out.",
    },
  },
  {
    id: "req-new-tin", headline: "Add the new 1 L tin to the shop", agent: 0, state: "in_progress", project: "Shop", askedAgo: 70 * MIN,
    steps: [["Add the product and its photo", "done"], ["Set the price and stock", "active"], ["Check the product page", "pending"]],
    run: {
      id: "run-new-tin", ago: 50 * MIN, ms: 6 * MIN,
      lines: call("Edit", { file_path: "site/products.json", old_string: "]", new_string: "{ \"id\": \"tin-1l\" }]" }, "Edited") +
        call("Write", { file_path: "site/img/tin-1l.txt", content: "photo: tin-1l.jpg" }, "File written"),
      reply: "The 1 L tin is on the shop with its photo. Next: its price and stock.",
    },
  },
  {
    id: "req-reviews-reply", headline: "Answer this week's product reviews", agent: 1, state: "in_progress", project: null, askedAgo: 25 * MIN,
    steps: [["Read the new reviews", "active"], ["Draft a short answer to each", "pending"]],
  },
]

/** The past runs of the feed's requests, by task id, for their records. */
export function pastRuns(ctx: SeedCtx): Map<string, PastRun> {
  const out = new Map<string, PastRun>()
  for (const s of SPECS) {
    if (!s.run) continue
    out.set(s.run.id, {
      taskId: s.run.id, agentId: agentAt(ctx, s.agent).id, ask: s.headline,
      startedAt: ctx.now - s.run.ago, durationMs: s.run.ms, transcript: s.run.lines + s.run.reply + "\n", reply: s.run.reply,
    })
  }
  return out
}

/** The Hub feed's past requests: two done with a result, one waiting on
 *  you, two at work. Owners come from ctx.agents. */
export function baseFeed(ctx: SeedCtx): SeedReq[] {
  const node = { name: "This computer", peer: null, daemonUrl: NODE_URL }
  return SPECS.map((s) => {
    const owner = agentAt(ctx, s.agent).id
    const at = ctx.now - s.askedAgo
    const runAt = s.run ? ctx.now - s.run.ago : 0
    const end = s.run ? runAt + s.run.ms : at
    const done = s.state === "done"
    const events: SeedReq["events"] = [{ at, kind: "asked", who: "you", text: s.headline }]
    if (s.run) events.push({ at: runAt, kind: "run", who: owner, text: s.run.reply.split("\n")[0].replace(/\*\*/g, ""), status: "ok", ref: s.run.id, durationMs: s.run.ms })
    return {
      post: {
        id: s.id, state: s.state, headline: s.headline, ...(s.need ? { need: s.need } : {}), owner, askedBy: "you", project: s.project,
        createdAt: at, lastMoveAt: end, updatedAt: end, runs: s.run ? 1 : 0, runMs: s.run?.ms ?? 0,
        lastRun: s.run ? { taskId: s.run.id, agentId: owner } : null,
        result: done && s.run ? { text: s.run.reply, at: end, from: "reply", taskId: s.run.id, agentId: owner } : null,
        closedAt: done ? end : null, node,
      },
      events,
      plan: s.steps.map(([name, state], idx) => ({ idx, name, agentId: owner, state, doneWhen: "", evidence: null, note: null, updatedAt: state === "pending" ? at : end })),
    }
  })
}

// --- Tasks: the shop repo's open issues and PRs (GET /api/admin/hub/tasks) ---

export function forgeTasks(ctx: SeedCtx): ForgeTasksReply {
  const a = (i: number) => agentAt(ctx, i).id
  const item = (kind: "issue" | "pr", number: number, title: string, ago: number, more: Partial<ForgeTask> = {}): ForgeTask => ({
    id: `github:${REPO}${kind === "pr" ? "!" : "#"}${number}`, forge: "github", kind, project: REPO, number, title,
    url: `https://github.com/${REPO}/${kind === "pr" ? "pull" : "issues"}/${number}`, author: "olive-co", assignees: [], labels: [],
    updatedAt: ctx.now - ago, ...more,
  })
  return {
    items: [
      item("pr", 58, "Keep the Pay button above the cookie bar", 4 * HOUR, { author: a(0), labels: ["checkout"], review: "review_required" }),
      item("pr", 57, "Add the 1 L tin to the product list", 50 * MIN, { author: a(0), draft: true }),
      item("issue", 56, "Gift box: let buyers add a short card message", 2 * DAY, { labels: ["idea"] }),
      item("issue", 55, "Shipping price wrong for the islands", 1 * DAY, { assignees: [a(0)], labels: ["bug"] }),
      item("issue", 53, "Product photos load slowly on the home page", 3 * DAY, { labels: ["speed"] }),
      item("issue", 51, "Add a page about how the oil is made", 5 * DAY, { assignees: [a(2)], labels: ["content"] }),
    ],
    unread: [],
  }
}

// --- Automations: what runs on its own (merged into GET /api/live) ---

export interface LiveExtras { crons: LiveCron[]; cronRuns: LiveCronRun[]; routines: LiveRoutine[] }

/** The jobs and workflows the Automations page lists, with their runs. */
export function liveExtras(ctx: SeedCtx): LiveExtras {
  const now = ctx.now
  const day0 = Date.parse(new Date(now).toISOString().slice(0, 10) + "T08:00:00Z")
  const last8 = day0 <= now ? day0 : day0 - DAY
  const q15 = Math.floor(now / (15 * MIN)) * 15 * MIN
  const monday = last8 - ((new Date(last8).getUTCDay() + 6) % 7) * DAY - HOUR
  const okRuns = (n: number, last: number, step: number, fail = -1) =>
    Array.from({ length: n }, (_, i) => ({ at: iso(last - i * step), status: i === fail ? "failed" : "success" }))
  const sales = agentAt(ctx, 1).id, ops = agentAt(ctx, 2).id, writer = agentAt(ctx, 1).id, coder = agentAt(ctx, 0).id
  return {
    crons: [
      { id: "morning-sales-summary", enabled: true, schedule: "0 8 * * *", timezone: "Europe/Paris", agent: sales, nextRun: iso(last8 + DAY), consecutiveErrors: 0, value: { why: "Yesterday's orders and sales, before the shop opens" } },
      { id: "check-shop-is-up", enabled: true, schedule: "*/15 * * * *", agent: ops, nextRun: iso(q15 + 15 * MIN), consecutiveErrors: 0, value: { why: "The shop answers and checkout works" } },
    ],
    cronRuns: [
      { jobId: "check-shop-is-up", startedAt: iso(q15), status: "success", responseSummary: "Shop up. Checkout answered in 0.4 s." },
      { jobId: "morning-sales-summary", startedAt: iso(last8), status: "success", responseSummary: "31 orders yesterday, 1,420 EUR." },
    ],
    routines: [
      {
        id: "cron:morning-sales-summary", source: "cron", kind: "schedule", name: "morning-sales-summary", trigger: { schedule: "0 8 * * *", timezone: "Europe/Paris" },
        agent: sales, enabled: true, state: "enabled", nextRunAt: iso(last8 + DAY), lastRun: { at: iso(last8), status: "success", summary: "31 orders yesterday, 1,420 EUR." },
        consecutiveFailures: 0, flags: [], recent: okRuns(7, last8, DAY),
      },
      {
        id: "cron:check-shop-is-up", source: "cron", kind: "schedule", name: "check-shop-is-up", trigger: { schedule: "*/15 * * * *" },
        agent: ops, enabled: true, state: "enabled", nextRunAt: iso(q15 + 15 * MIN), lastRun: { at: iso(q15), status: "success", summary: "Shop up. Checkout answered in 0.4 s." },
        consecutiveFailures: 0, flags: [], recent: okRuns(7, q15, 15 * MIN, 4),
      },
      {
        id: "workflow:weekly-newsletter", source: "workflow", kind: "schedule", name: "Weekly newsletter draft", trigger: { schedule: "0 7 * * 1", timezone: "Europe/Paris" },
        agent: writer, enabled: true, state: "active", nextRunAt: iso(monday + 7 * DAY), lastRun: { at: iso(monday), status: "success", summary: "Draft ready for your yes." },
        consecutiveFailures: 0, flags: [], recent: okRuns(6, monday, 7 * DAY),
      },
      {
        id: "workflow:new-order-check", source: "workflow", kind: "event", name: "Check each new order", trigger: { event: "on:webhook" },
        agent: coder, enabled: true, state: "active", nextRunAt: null, lastRun: { at: iso(now - 38 * MIN), status: "success", summary: "Order 1187: paid, stock reserved." },
        consecutiveFailures: 0, flags: [], recent: okRuns(7, now - 38 * MIN, 2 * HOUR),
      },
    ],
  }
}

// --- Projects (the `projects` rows of GET /api/admin/wall) ---

export const BASE_PROJECTS: ProjectRow[] = [
  { project: "Shop", open: 2, inProgress: 1, blocked: 0, stalled: 0 },
  { project: "Newsletter", open: 1, inProgress: 0, blocked: 0, stalled: 0 },
  { project: null, open: 1, inProgress: 1, blocked: 0, stalled: 0 },
]

// --- Activity (GET /api/monitor/activity) ---

/** The runs of the last days, newest first: the feed's own runs, the jobs, chats. */
export function activityRuns(ctx: SeedCtx, hours: number): Omit<ActivityRun, "node" | "nodeUrl">[] {
  const from = ctx.now - hours * HOUR
  const feed = [...pastRuns(ctx).values()].map((r) => ({
    id: r.taskId, agentId: r.agentId, channel: "wall", project: r.ask.includes("newsletter") ? "Newsletter" : "Shop",
    startedAt: r.startedAt, durationMs: r.durationMs, costUsd: 0.12, status: "ok", preview: r.ask,
  }))
  const jobs = Array.from({ length: 6 }, (_, i) => ({
    id: `act-up-${i}`, agentId: agentAt(ctx, 2).id, channel: "cron", project: "Shop",
    startedAt: Math.floor(ctx.now / (15 * MIN)) * 15 * MIN - i * 15 * MIN, durationMs: 20_000, costUsd: 0.01, status: i === 4 ? "error" : "ok",
    preview: "Check the shop is up",
  }))
  const chats = [
    { id: "act-chat-1", agentId: agentAt(ctx, 0).id, channel: "dashboard", chatId: "assistant", startedAt: ctx.now - 3 * HOUR, durationMs: 90_000, costUsd: 0.05, status: "ok", preview: "How many tins are left in stock?" },
    { id: "act-sales-1", agentId: agentAt(ctx, 1).id, channel: "cron", project: "Shop", startedAt: ctx.now - 101 * MIN, durationMs: 60_000, costUsd: 0.03, status: "ok", preview: "Morning sales summary" },
  ]
  return [...feed, ...jobs, ...chats].filter((r) => r.startedAt >= from).sort((a, b) => b.startedAt - a.startedAt)
}
