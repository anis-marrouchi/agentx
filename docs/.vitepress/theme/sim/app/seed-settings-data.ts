// --- The made-up agentx.json and side data behind seed-settings.ts (#2665) ---
//
// One small online olive oil shop, Olive & Co, as its owner's computer would
// hold it after a few months of use. `baseConfig` is agentx.json itself; the
// reads in seed-settings.ts derive every reply from it the way the daemon
// does (admin-panel.ts getAdminState, readConfigHidden, getOrg), so a save
// that changes it shows on the next read. The rest (actions, workflows,
// runs, diagnostics) are files and databases the daemon reads elsewhere.
import { SEED_MODELS } from "../../../../../src/agents/conventions/seed-models"
import type { ActionDef } from "../../../../../src/hub/settings/agent-data"
import type { Activity, Doctor, Failure, Overview, RotationRow, RouteRow, Token } from "../../../../../src/hub/settings/system-data"
import type { ApprovalSettings, RequestSettings, WikiNote } from "../../../../../src/hub/settings/work-data"
import type { Workflow, WfRun } from "../../../../../src/hub/workflows"
import type { SeedAgent, SeedCtx } from "./seed-types"

export const MIN = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000
export const iso = (t: number) => new Date(t).toISOString()
const SONNET = SEED_MODELS["claude-code"].find((m) => m.choice === "sonnet")?.id ?? SEED_MODELS["claude-code"][0].id

/** The example's agents, three at least: a short list repeats its last one
 *  in the roles, an empty one gets a single Assistant. */
export function cast(ctx: SeedCtx): { all: SeedAgent[]; lead: SeedAgent; second: SeedAgent; third: SeedAgent } {
  const all = ctx.agents.length ? ctx.agents : [{ id: "assistant", name: "Assistant" }]
  return { all, lead: all[0], second: all[1] ?? all[0], third: all[2] ?? all[1] ?? all[0] }
}

/** agentx.json, as the daemon reads it. Secrets are ${VAR} references. */
export function baseConfig(ctx: SeedCtx): any {
  const { all, lead, second, third } = cast(ctx)
  const agents: Record<string, any> = {}
  all.forEach((a, i) => {
    agents[a.id] = {
      name: a.name, tier: "claude-code", model: a.model ?? SONNET, mentions: [a.id, a.name.toLowerCase()],
      workspace: `~/olive-co/${a.id}`, access: i === 0 ? "public" : "private",
      systemPrompt: `You are ${a.name} at Olive & Co, a small shop that sells olive oil online. ${a.role ?? "Help the team with the shop."} Keep answers short and plain.`,
      maxConcurrent: i === 0 ? 2 : 1, maxExecutionMinutes: 20, permissionMode: "default",
      ...(i === 0 ? { budget: { monthlyUsd: 60 } } : {}),
      integrations: i === 0
        ? [{ kind: "shopify", label: "Shop orders", credentials: { token: "SHOP_API_TOKEN" }, metadata: { store: "olive-co" } }]
        : i === 1 ? [{ kind: "github", label: "Shop site repo", credentials: { token: "GITHUB_TOKEN" }, metadata: { repo: "olive-co/shop-site" } }] : [],
    }
  })
  return {
    node: { name: ctx.node },
    agents,
    people: [{ id: "leila", name: "Leila Haddad", role: "owner" }, { id: "omar", name: "Omar", role: "packing" }],
    channels: {
      telegram: { enabled: false, accounts: {} },
      whatsapp: { enabled: true, sessionDir: ".agentx/whatsapp-sessions", routes: [{ chat: "Shop team", agent: lead.id }, { chat: "Suppliers", agent: second.id }] },
      email: { enabled: true, accounts: { orders: {
        agent: lead.id, address: "orders@oliveandco.example", imap: { host: "imap.oliveandco.example", port: 993, password: "${ORDERS_MAIL_PASSWORD}" },
        smtp: { host: "smtp.oliveandco.example", port: 465 }, allowFrom: ["*@oliveandco.example"], send: "approve",
      } } },
      slack: { enabled: false }, discord: { enabled: false }, gitlab: { enabled: false },
      ntfy: { enabled: true, server: "https://ntfy.sh", topic: "${NTFY_TOPIC}" },
    },
    crons: {
      "morning-orders": { schedule: "0 8 * * *", agent: lead.id, prompt: "List last night's orders and flag any that need a reply.", value: { why: "No order waits more than a night", metric: "orders answered before 10:00" }, goal: "fast-replies" },
      "stock-check": { schedule: "0 9 * * 1", agent: second.id, prompt: "Check stock of each oil and say what runs out within two weeks.", value: { why: "We never sell oil we do not have", metric: "out-of-stock days" } },
      "weekly-post": { schedule: "0 10 * * 5", agent: third.id, prompt: "Draft the Friday post about this week's harvest notes.", enabled: false },
    },
    webhooks: [
      { id: "shop-orders", source: "custom", agentId: lead.id, secretEnv: "", description: "New orders from the shop", enabled: true, triggers: {}, defaultWorkflow: "new-order-check" },
      { id: "site-repo", source: "github", agentId: second.id, secretEnv: "GITHUB_HOOK_SECRET", description: "Shop site pushes", enabled: true, triggers: { push: "deploy-check" }, defaultWorkflow: "" },
    ],
    mesh: { enabled: true, discovery: "static", peers: [{ url: "http://back-office.local:18800", name: "back-office", token: "${MESH_BACK_OFFICE}" }], healthCheck: { interval: 60, timeout: 10 } },
    dashboard: { daemonUrl: "http://localhost:18800", hub: { layout: "full" } },
    business: {
      enabled: true, timezone: "Europe/Paris",
      roles: {
        support: { title: "Customer care", responsibilities: ["Answers customers and keeps orders moving"] },
        ops: { title: "Shop operations", responsibilities: ["Keeps the shop site, stock and shipping running"] },
        content: { title: "Content", responsibilities: ["Writes the newsletter and product pages"] },
      },
      orgChart: {
        [lead.id]: { role: "support", reportsTo: "person:leila", schedule: { start: "08:00", end: "19:00", days: ["mon", "tue", "wed", "thu", "fri", "sat"] } },
        ...(second.id !== lead.id ? { [second.id]: { role: "ops", reportsTo: "person:leila" } } : {}),
        ...(third.id !== second.id ? { [third.id]: { role: "content", reportsTo: lead.id } } : {}),
      },
      orgPeople: { leila: { role: "owner" }, omar: { role: "packing" } },
      relations: [{ from: "person:omar", to: "person:leila", type: "reports-to" }],
      projects: [
        { id: "olive-co/shop", name: "Online shop", pm: "person:leila", lead: lead.id, team: [lead.id, second.id] },
        { id: "olive-co/newsletter", name: "Newsletter", lead: third.id, team: [third.id] },
        { id: "green-table/supply", name: "Green Table supply", client: "green-table", pm: "person:leila", lead: second.id, team: [second.id] },
      ],
      contactMap: [
        { channel: "whatsapp", chatId: "shop-team@g.us", client: "olive-co", project: "olive-co/shop", displayName: "Shop team" },
        { channel: "email", username: "orders@greentable.example", client: "green-table", project: "green-table/supply", displayName: "Green Table orders" },
      ],
      clients: {
        "olive-co": { name: "Olive & Co", kind: "own", respondWithin: "4h", standing: ["Ship within two days"] },
        "green-table": { name: "Green Table café", kind: "client", respondWithin: "1d", standing: ["Monthly case of 12 bottles"] },
      },
    },
    boards: [{ id: "shop", name: "Shop work", source: { type: "gitlab", projects: ["olive-co/shop-site"] }, primaryToolLabel: "", timeRangeDays: 30, closedWindowDays: 14, columns: [
      { id: "todo", title: "To do", kind: "open-backlog", scopedPrefix: "Status" },
      { id: "doing", title: "Doing", kind: "scoped-label", scopedLabel: "Status::Doing" },
      { id: "done", title: "Done", kind: "closed" },
    ] }],
    notifications: {
      longTaskThreshold: 45, destination: { channel: "whatsapp", chatId: "shop-team@g.us" },
      on: { taskComplete: true, taskError: true, taskQueued: false },
      local: { banner: true, sound: true, soundName: "Glass", volume: 0.4, icon: "" },
    },
    screen: { regions: { shop: { x: 0, y: 80, width: 1280, height: 720 } } },
    wikiNotes: { enabled: true, inbox: lead.id, crons: ["morning-orders"], absorbAgent: third.id, maxNotesPerRun: 20, maxDeferrals: 3 },
    wiki: { curator: { enabled: true, agent: third.id } },
    whatsappTriage: { enabled: true, secretEnv: "WACLI_WEBHOOK_SECRET", batchSeconds: 60, allowAutoAck: false, rules: [
      { id: "suppliers", agent: second.id, enabled: true, chats: ["Suppliers"], quietHours: { start: "21:00", end: "07:00" }, prompt: "Note price changes and delivery dates." },
    ] },
  }
}

/** The action registry (.agentx/actions). */
export const ACTIONS: ActionDef[] = [
  { id: "export-orders", title: "Export orders", kind: "shell", description: "Writes yesterday's orders to a CSV for the books.", inputs: [{ name: "day", type: "string", required: false }], timeoutMs: 30_000, command: "node scripts/export-orders.mjs --day {{day}}" },
  { id: "shop-status", title: "Shop status", kind: "http", description: "Asks the shop site if it is up.", inputs: [], timeoutMs: 10_000, url: "https://shop.oliveandco.example/health", method: "GET" },
]

export function approvalSettings(): ApprovalSettings {
  return { defaultExpiryDays: 3, maxExpiryDays: 14, laterHours: 4, notifyAgent: true, digest: { enabled: true, time: "18:00", destination: { channel: "whatsapp", chatId: "shop-team@g.us" } }, desk: { phone: "urgent", computer: "all" } }
}

export function requestSettings(ctx: SeedCtx): RequestSettings {
  return {
    enabled: true, from: ["owner"], channels: ["hub", "whatsapp", "email"], staleAfterHours: 24, retentionDays: 30, headlines: { enabled: true },
    plans: { enabled: true, stallMinutes: 30, maxNudges: 2, approveKinds: ["refund"], disabledAgents: [], requireForWork: [], requireOverMinutes: 20 },
    checkers: { enabled: ["links"], checkEveryMinutes: 15 },
  }
}

/** The workflows (/api/workflows); ids match seed-pages' routines. */
export function workflows(ctx: SeedCtx): Workflow[] {
  const { lead, third } = cast(ctx)
  return [
    { id: "weekly-newsletter", title: "Weekly newsletter", description: "Drafts the Friday newsletter and waits for Leila's yes.", project: "olive-co/newsletter", state: "active", nodes: [
      { id: "start", type: "trigger.cron", config: { spec: "0 9 * * 5" } },
      { id: "draft", type: "agent", config: { agentId: third.id, title: "Draft the newsletter" } },
      { id: "approve", type: "approval", config: { title: "Leila approves" } },
    ] },
    { id: "new-order-check", title: "New order check", description: "Checks each new order and sends the thank-you note.", project: "olive-co/shop", state: "active", nodes: [
      { id: "start", type: "trigger.poll", config: { actionId: "shop-status", every: "5m" } },
      { id: "check", type: "agent", config: { agentId: lead.id, title: "Check the order" } },
      { id: "export", type: "action.run", config: { actionId: "export-orders", title: "Export orders" } },
    ] },
  ]
}

export function workflowRuns(ctx: SeedCtx): WfRun[] {
  const run = (id: string, wf: string, ago: number, status: string, nodes: string[], took: number): WfRun => ({
    id, workflowId: wf, status, createdAt: iso(ctx.now - ago), updatedAt: iso(ctx.now - ago + took), homeNode: ctx.node,
    history: nodes.map((n, i) => ({ nodeId: n, status: status === "failed" && i === nodes.length - 1 ? "failed" : "ok", durationMs: Math.round(took / nodes.length) })),
    ...(status === "failed" ? { context: { error: "The shop site took too long to answer." } } : {}),
  })
  return [
    run("run-noc-41", "new-order-check", 12 * MIN, "completed", ["start", "check", "export"], 48_000),
    run("run-noc-40", "new-order-check", 95 * MIN, "completed", ["start", "check", "export"], 52_000),
    run("run-noc-39", "new-order-check", 7 * HOUR, "failed", ["start", "check"], 31_000),
    run("run-wn-12", "weekly-newsletter", 3 * DAY, "completed", ["start", "draft", "approve"], 4 * HOUR),
    run("run-wn-11", "weekly-newsletter", 10 * DAY, "completed", ["start", "draft", "approve"], 2 * HOUR),
  ]
}

export function tokens(ctx: SeedCtx): Token[] {
  return [
    { id: "tok_phone", name: "Leila's phone", prefix: "agx_9f2c", scopes: ["dashboard:read", "dashboard:write"], createdAt: iso(ctx.now - 40 * DAY), expiresAt: null, revokedAt: null, lastUsedAt: iso(ctx.now - 2 * HOUR) },
    { id: "tok_backoffice", name: "back-office (mesh)", prefix: "agx_41ab", scopes: ["mesh:peer"], createdAt: iso(ctx.now - 60 * DAY), expiresAt: null, revokedAt: null, lastUsedAt: iso(ctx.now - 5 * MIN) },
    { id: "tok_old", name: "Old laptop", prefix: "agx_07de", scopes: ["dashboard:read"], createdAt: iso(ctx.now - 120 * DAY), expiresAt: null, revokedAt: iso(ctx.now - 70 * DAY), lastUsedAt: iso(ctx.now - 72 * DAY) },
  ]
}

// --- Diagnostics (operational SQLite in the daemon) ---

export function overview(ctx: SeedCtx): Overview {
  const { all } = cast(ctx)
  return {
    kpis: { tasksToday: 23, tasksDelta: 4, errorsToday: 1, errorRate: 0.043, avgDurationMs: 41_000, p50DurationMs: 28_000, p95DurationMs: 140_000, spendToday: 1.84, spendDelta: 0.22 },
    perAgent: all.map((a, i) => ({ agent_id: a.id, tasks: [12, 7, 4][i] ?? 1, errors: i === 1 ? 1 : 0, avg_duration_ms: 30_000 + i * 9_000, last_active: iso(ctx.now - (i + 1) * 14 * MIN) })),
    perChannel: [{ channel: "whatsapp", tasks: 11, errors: 0 }, { channel: "email", tasks: 6, errors: 0 }, { channel: "cron", tasks: 4, errors: 1 }, { channel: "hub", tasks: 2, errors: 0 }],
    idleAgents: [],
    recentErrors: errors(ctx).slice(0, 1),
  }
}

export function activity(ctx: SeedCtx): Activity {
  const { all } = cast(ctx)
  const hourly = Array.from({ length: 12 }, (_, i) => ({ hour: iso(ctx.now - i * 2 * HOUR).slice(0, 13), tasks: [3, 2, 4, 1, 0, 0, 1, 5, 3, 2, 2, 1][i], errors: i === 3 ? 1 : 0 }))
  const daily = Array.from({ length: 7 }, (_, i) => ({ day: iso(ctx.now - i * DAY).slice(0, 10), tasks: [23, 19, 26, 21, 9, 7, 24][i], errors: i === 2 ? 2 : i === 0 ? 1 : 0 }))
  return { hourly, daily, perAgent: all.map((a, i) => ({ agent_id: a.id, tasks_24h: [12, 7, 4][i] ?? 1, tasks_7d: [70, 41, 18][i] ?? 3, errors_7d: i === 1 ? 2 : 0, avg_duration_ms: 30_000 + i * 9_000, last_active: iso(ctx.now - (i + 1) * 14 * MIN) })) }
}

export function errors(ctx: SeedCtx): (Failure & Record<string, unknown>)[] {
  const { second } = cast(ctx)
  return [{ started_at: iso(ctx.now - 7 * HOUR), agent_id: second.id, channel: "cron", message_preview: "Check stock of each oil", error: "timeout after 1200s", plain: "It ran out of time" }]
}

export function routing(ctx: SeedCtx): RouteRow[] {
  const { lead, second } = cast(ctx)
  return [
    { at: iso(ctx.now - 12 * MIN), channel: "whatsapp", chat_id: "shop-team@g.us", kind: "message", deciding_stage: "route", agent_id: lead.id, reason: "chat route: Shop team" },
    { at: iso(ctx.now - 40 * MIN), channel: "email", chat_id: "orders", kind: "message", deciding_stage: "account", agent_id: lead.id, reason: "mailbox orders belongs to " + lead.id },
    { at: iso(ctx.now - 2 * HOUR), channel: "whatsapp", chat_id: "suppliers@g.us", kind: "message", deciding_stage: "triage", agent_id: second.id, reason: "watched chat: Suppliers" },
  ]
}

export function rotations(ctx: SeedCtx): RotationRow[] {
  const { lead } = cast(ctx)
  return [{ rotated_at: iso(ctx.now - 26 * HOUR), agent_id: lead.id, channel: "whatsapp", reason: "context full", last_turn_input_tokens: 182_400 }]
}

export function doctor(): Doctor {
  const checks: Doctor["checks"] = [
    { severity: "ok", group: "Setup", title: "agentx.json is valid" },
    { severity: "ok", group: "Setup", title: "Claude Code is installed and signed in" },
    { severity: "ok", group: "Daemon", title: "The daemon answers on port 18800" },
    { severity: "ok", group: "Channels", title: "WhatsApp is paired" },
    { severity: "ok", group: "Channels", title: "The orders mailbox signs in" },
    { severity: "warn", group: "Channels", title: "Telegram has no bot yet", detail: "No Telegram account is set up.", fix: "Add one in Settings › Channels › Telegram." },
    { severity: "ok", group: "Mesh", title: "back-office answers" },
  ]
  return { checks, summary: { ok: checks!.filter((c) => c.severity === "ok").length, warnings: 1, errors: 0 } }
}

export function wikiNotes(ctx: SeedCtx): WikiNote[] {
  const { lead, second, third } = cast(ctx)
  return [
    { id: "note-118", status: "waiting", from: lead.id, date: iso(ctx.now - 3 * HOUR).slice(0, 10), change: "Green Table now wants deliveries on Tuesdays." },
    { id: "note-117", status: "patched", from: second.id, date: iso(ctx.now - DAY).slice(0, 10), change: "The 5 l tin of Picual is back in stock.", handled: { outcome: "patched", by: third.id, reason: "Added to Products › Picual." } },
    { id: "note-115", status: "rejected", from: lead.id, date: iso(ctx.now - 3 * DAY).slice(0, 10), change: "Shipping to Norway is free.", handled: { outcome: "rejected", by: third.id, reason: "Only orders over 80 euros ship free." } },
  ]
}
