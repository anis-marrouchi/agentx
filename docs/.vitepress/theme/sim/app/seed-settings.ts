// --- Settings, Workflows and the menu on the fake backend (#2665) ---
//
// Every Settings pane, Workflows and the side menu read these. Each answer
// has the daemon's shape (the handler named on each line); the data is in
// seed-settings-data.ts and the replies built from agentx.json are in
// seed-settings-state.ts. The config is copied once per visit, so a save
// shows on the next read; resetSettings() forgets the copy. One read
// backend.ts already answers carries an extra part from here, which it
// merges in:
//   GET /api/admin/approvals  + approvalsExtras() (Settings › Approvals)
// The streams (logs, live, stream-ticket) are not here: undefined.
import cronstrue from "cronstrue"
import type { Menu, MenuPresetId } from "../../../../../src/daemon/hub-menu"
import { hideConfigSecrets } from "../../../../../src/daemon/config-hidden"
import type { BudgetView } from "../../../../../src/agents/agent-budget"
import { applyHubLayoutPatch, parseHubLayoutPatch, resolveHubLayout } from "../../../../../src/hub/layout"
import { DECISIONS, DECISION_SERVICES, seatServices } from "../../../../../src/decisions/catalogue"
import type { DecisionsView } from "../../../../../src/daemon/decisions-settings"
import type { VoiceSwitchesView } from "../../../../../src/daemon/voice-switches"
import { parseSlackIds } from "../../../../../src/channels/slack-allow"
import type { ApprovalSettings, RequestSettings } from "../../../../../src/hub/settings/work-data"
import type { Token } from "../../../../../src/hub/settings/system-data"
import type { Grant } from "../../../../../src/hub/settings/GuestsPane"
import type { WfRun, Workflow } from "../../../../../src/hub/workflows"
import type { SeedAgent, SeedCtx, SeedRead, SeedWrite } from "./seed-types"
import {
  ACTIONS, DAY, HOUR, activity, approvalSettings, baseConfig, cast, doctor, errors, iso, overview, requestSettings,
  rotations, routing, tokens, wikiNotes, workflowRuns, workflows,
} from "./seed-settings-data"
import { adminState, applyAgentPatch, baseMenu, menuReply, orgReply, presetMenuItems } from "./seed-settings-state"

// --- This visit's copy: what the saves change ---

interface Visit {
  cfg: any
  tokens: Token[]
  menu: Menu
  menuSaved: boolean
  paused: Set<string>
  wfState: Map<string, string>
  files: Map<string, string>
  decisions: { enabled: boolean; keys: Set<string>; seats: Record<string, { mode?: DecisionsView["seats"][number]["mode"]; backend?: string; second?: string }> }
  /** The switches of the Mac app's menu: Lumen's two and the orb's. */
  switches: { on: boolean; opens: boolean; orbSide: boolean }
}
let visit: Visit | null = null

function current(ctx: SeedCtx): Visit {
  if (!visit) visit = { cfg: baseConfig(ctx), tokens: tokens(ctx), menu: baseMenu(), menuSaved: false, paused: new Set(), wfState: new Map(), files: new Map(), switches: { on: true, opens: false, orbSide: true }, decisions: { enabled: false, keys: new Set(["local"]), seats: {} } }
  return visit
}

/** For tests: forget this visit's saves. */
export function resetSettings(): void { visit = null }

/** The `settings` of GET /api/admin/approvals (approvals-panel.ts), which
 *  backend.ts answers: Settings › Approvals reads them from there. */
export function approvalsExtras(): { settings: ApprovalSettings } {
  return { settings: approvalSettings() }
}

// --- An agent's files (file-ops.ts listAgentFiles, readAgentFile) ---

const IDENTITY = ["CLAUDE.md", "SOUL.md", "IDENTITY.md", "PERSONA.md", "AGENT.md", "BOOTSTRAP.md"]

function agentFiles(cfg: any, agent: string): Record<string, string> {
  const a = cfg.agents?.[agent]
  if (!a) return {}
  return {
    "CLAUDE.md": `# ${a.name}\n\n${a.systemPrompt ?? ""}\n\n## The shop\n\n- Olive & Co sells olive oil online: 3 L tins, 1 L tins and gift boxes.\n- Orders ship within two days from the shop in Nice.\n`,
    "NOTES.md": "# Notes\n\n- Green Table café orders a case of 12 bottles each month.\n- Leila signs off refunds over 50 EUR.\n",
    ".claude/skills/order-replies/SKILL.md": "# Order replies\n\nHow to answer a customer about an order: say where it is, when it ships, and sign as Olive & Co.\n",
  }
}

function fileList(cfg: any, agent: string, v: Visit) {
  const files = agentFiles(cfg, agent)
  const text = (p: string) => v.files.get(agent + "/" + p) ?? files[p]
  const identity = [...IDENTITY, ...Object.keys(files).filter((p) => !p.includes("/") && !IDENTITY.includes(p))].map((p) => {
    const t = text(p)
    return t == null ? { path: p, title: p, size: 0, exists: false } : { path: p, title: t.split("\n")[0].replace(/^#+\s*/, ""), size: t.length, exists: true }
  })
  const skills = Object.keys(files).filter((p) => p.startsWith(".claude/skills/")).map((p) => {
    const slug = p.split("/")[2]
    return { slug, title: text(p).split("\n")[0].replace(/^#+\s*/, ""), size: text(p).length, path: p }
  })
  return { identity, skills }
}

// --- Side reads ---

function budgets(ctx: SeedCtx, cfg: any): BudgetView & { agentIds: string[] } {
  const spent = [41.2, 12.6, 5.9]
  const ids = Object.keys(cfg.agents || {})
  const agents = ids.map((agentId, i) => {
    const capUsd = cfg.agents[agentId].budget?.monthlyUsd as number | undefined
    const spentUsd = spent[i] ?? 2
    return { agentId, spentUsd, warnRatio: 0.8, ...(capUsd ? { capUsd, ratio: spentUsd / capUsd, state: spentUsd / capUsd >= 0.8 ? "warn" as const : "ok" as const } : { state: "uncapped" as const }) }
  })
  const total = agents.reduce((s, a) => s + a.spentUsd, 0)
  return { month: iso(ctx.now).slice(0, 7), agents, projects: [], fleet: { spentUsd: total, warnRatio: 0.8, state: "uncapped" }, agentIds: [...ids].sort() }
}

/**
 * observability-panel.ts buildCost, as Usage reads it (#2457): a day per
 * date over the range ("all" = 30 days here), each agent's share, and the
 * KPIs worked out from the days as the API does.
 */
function cost(ctx: SeedCtx, cfg: any, q: URLSearchParams) {
  const range = q.get("range") === "all" ? 30 : Math.max(1, Math.min(90, Number(q.get("range")) || 30))
  const ids = Object.keys(cfg.agents || {})
  const share = [0.55, 0.3, 0.15]
  const days = Array.from({ length: range }, (_, i) => {
    const date = iso(ctx.now - (range - 1 - i) * DAY).slice(0, 10)
    const dayCost = Math.round((1.2 + ((i * 7) % 5) * 0.35) * 100) / 100
    const agents: Record<string, { tasks: number; cost: number; input: number; output: number; cacheRead: number; cacheCreate: number; unpriced: number }> = {}
    ids.forEach((id, j) => {
      const c = Math.round(dayCost * (share[j] ?? 0.05) * 100) / 100
      const tasks = 2 + ((i + j) % 4)
      agents[id] = { tasks, cost: c, input: tasks * 4_000, output: tasks * 1_200, cacheRead: tasks * 30_000, cacheCreate: tasks * 2_500, unpriced: 0 }
    })
    const sum = (k: keyof (typeof agents)[string]) => Object.values(agents).reduce((s, a) => s + a[k], 0)
    return { date, cost: sum("cost"), tasks: sum("tasks"), input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheCreate: sum("cacheCreate"), unpriced: 0, agents }
  })
  const since = (n: number) => days.slice(-n).reduce((s, d) => s + d.cost, 0)
  return { generatedAt: iso(ctx.now), kpis: { spendToday: since(1), spend7d: since(7) }, days }
}

/** One saved live talk with a guest (#2979), as hub-talks-routes.ts sends it. */
function demoTalk(ctx: SeedCtx) {
  const [host, guest] = ctx.agents
  const start = ctx.now - 2 * HOUR
  const at = (s: number) => iso(start + s * 1000)
  const you = (s: number, text: string) => ({ at: at(s), speaker: "owner", name: "You", text })
  const by = (a: SeedAgent, s: number, text: string) => ({ at: at(s), speaker: a.id, name: a.name, text })
  const members = [host, guest].filter(Boolean).map((a) => ({ id: a.id, name: a.name }))
  const lines = [
    you(0, "What is left before the shop opens on Friday?"),
    by(host, 6, "Two things: the price list and the delivery slots."),
    ...(guest ? [you(21, "Ask the other agent about the slots."), by(guest, 30, "The slots are set: nine to noon, then two to six.")] : []),
    you(48, "Good. Send me the price list tonight."),
    by(host, 54, "I will send it by eight."),
  ]
  return { id: "live-demo-friday-open", agent: host.id, members, via: "orb" as const, startedAt: at(0), endedAt: at(70), reason: "close_requested", lines }
}

function talksReply(path: string, ctx: SeedCtx) {
  const talk = demoTalk(ctx)
  if (path === "/api/admin/wall/talks") return { talks: [{ ...talk, lines: talk.lines.length, heard: true }] }
  return path === `/api/admin/wall/talks/${talk.id}` ? { talk } : undefined
}

/** A few demo ideas, newest first: two open, one started, one dropped. */
function ideasReply(ctx: SeedCtx) {
  const at = (h: number) => iso(ctx.now - h * HOUR)
  const idea = (n: number, text: string, h: number, more: Record<string, string> = {}) => ({ id: `idea_demo0000000${n}`, text, createdAt: at(h), updatedAt: at(h), state: "open", ...more })
  return {
    ideas: [
      idea(1, "Send a short weekly summary of open tasks every Friday", 2),
      idea(2, "Add a price list page to the shop site", 26),
      idea(3, "Check the shop's broken links", 50, { state: "done", request: "wp-demo-1", agent: cast(ctx).all[0]?.id ?? "coder", project: "example/shop" }),
      idea(4, "Move the blog to a new theme", 90, { state: "dropped" }),
    ],
    revision: 4, damaged: false, limits: { text: 2000, open: 500, doneWhen: 300 },
  }
}

function grants(ctx: SeedCtx): Grant[] {
  const { second } = cast(ctx)
  return [
    { id: "g-greentable", name: "Green Table supply", guest: "Sami at Green Table", guestNode: { name: "green-table" }, agentId: second.id, folders: ["~/olive-co/" + second.id + "/green-table"], skills: [], commands: [],
      level: "report", state: "active", expiresAt: iso(ctx.now + 20 * DAY), usage: { turns: 14, tokens: 182_000, lastAt: iso(ctx.now - 5 * HOUR) },
      trail: [{ at: iso(ctx.now - 9 * DAY), event: "created" }, { at: iso(ctx.now - 9 * DAY + HOUR), event: "joined" }] },
    { id: "g-bookkeeper", name: "Books for November", guest: "Nadia (bookkeeper)", agentId: cast(ctx).lead.id, level: "report", state: "pending", expiresAt: iso(ctx.now + 6 * DAY), trail: [{ at: iso(ctx.now - DAY), event: "created" }] },
  ]
}

function workflowsNow(ctx: SeedCtx, v: Visit): Workflow[] {
  return workflows(ctx).map((w) => (v.wfState.has(w.id) ? { ...w, state: v.wfState.get(w.id) } : w))
}

/** board-dashboard.ts GET /api/workflows/runs: newest first, `before` pages, summary slims. */
function runsPage(ctx: SeedCtx, q: URLSearchParams): WfRun[] {
  const limit = Math.max(1, Math.min(500, Number(q.get("limit")) || 50))
  const before = q.get("before")
  const wf = q.get("workflowId")
  const summary = q.get("summary") === "1" || q.get("summary") === "true"
  return workflowRuns(ctx)
    .filter((r) => (!before || r.updatedAt < before) && (!wf || r.workflowId === wf))
    .slice(0, limit)
    .map((r) => (summary ? { ...r, history: (r.history ?? []).slice(-5), context: undefined } : r))
}

/** observability-panel.ts: rows newest first, for one agent when asked, at most `limit`. */
function rows<T extends { agent_id?: string }>(all: T[], q: URLSearchParams): { rows: T[] } {
  const agent = q.get("agent")
  return { rows: all.filter((r) => !agent || r.agent_id === agent).slice(0, Math.max(1, Number(q.get("limit")) || 50)) }
}

/** Settings › Decisions (daemon/decisions-settings.ts decisionsSettingsView):
 *  all off at first, as on a new computer. */
function decisionsReply({ decisions: d }: Visit): DecisionsView {
  return {
    enabled: d.enabled,
    services: DECISION_SERVICES.map((s) => ({ id: s.id, label: s.label, needsKey: s.keyEnv !== null, keySet: d.keys.has(s.id) })),
    seats: DECISIONS.map(({ seat }) => ({ seat, mode: d.seats[seat]?.mode ?? "off", pinned: false, ...seatServices(seat, d.seats[seat], "local"), lacks: false })),
  }
}

/** Its saves: the main switch, one decision, a key. */
function decisionsWrite({ decisions: d }: Visit, what: string, b: Record<string, any>) {
  if (what === "test") return { ok: d.keys.has(b.service) }
  if (what === "key") { d.keys.add(String(b.service)); return { ok: true } }
  if (b.seat === undefined) d.enabled = b.enabled === true
  else d.seats[b.seat] = { ...d.seats[b.seat], ...(b.mode && { mode: b.mode }), ...(b.service && { backend: b.service }), ...(b.second && { second: b.second }) }
  return { ok: true }
}

/** Settings › Voice, Orb and Lumen (daemon/voice-switches.ts): a Mac with both apps open. */
function switchesReply({ switches: s, decisions: d }: Visit): VoiceSwitchesView {
  const mode = d.seats["orb-side"]?.mode ?? "off"
  return { mac: true, lumen: { installed: true, running: true, on: s.on, opens: s.opens }, orb: { running: true, side: s.orbSide, decision: d.enabled && mode !== "off" } }
}

// --- The reads ---

export const settingsRead: SeedRead = (path, q, ctx) => {
  const v = current(ctx)
  const cfg = v.cfg
  // agentx.json with its secrets as refs (admin-panel.ts getAdminState).
  if (path === "/api/admin/state") return adminState(cfg)
  // Settings › Machine › agentx.json (admin-panel.ts readConfigHidden).
  if (path === "/api/admin/config/hidden") {
    const { config, hidden } = hideConfigSecrets(cfg)
    return { exists: true, raw: JSON.stringify(config, null, 2), hidden }
  }
  // Settings › Machine › Switch on low limit (agents/limit-switch-view.ts): off, no agent allowed yet.
  if (path === "/api/admin/hub/limit-switch") {
    const claude = Object.entries(cfg.agents || {}).filter(([, a]) => !a.tier || a.tier === "claude-code")
    return {
      cli: false, mayDropModel: false, order: [],
      clis: [{ provider: "claude", label: "Claude Code", usable: true }, { provider: "codex", label: "Codex", usable: true }, { provider: "antigravity", label: "Antigravity", usable: false }],
      agents: claude.map(([id, a]) => ({ id, ...(a.name && { name: a.name }), clis: [], accepted: [], losses: { codex: [] }, unticked: [] })),
    }
  }
  // General and Business › the org chart (admin-panel.ts getOrg).
  if (path === "/api/admin/org") return orgReply(cfg, ctx, v.paused)
  if (path === "/api/admin/decisions/settings") return decisionsReply(v)
  if (path === "/api/admin/voice/switches") return switchesReply(v)
  // General and Mesh › tokens (admin-panel.ts listTokens).
  if (path === "/api/admin/tokens") return v.tokens
  // Diagnostics › Doctor (commands/doctor.ts runDoctorChecks).
  if (path === "/api/admin/doctor") return doctor()
  // Diagnostics' tabs and the agent's budget line (observability-panel.ts handleObservabilityApi).
  if (path === "/api/admin/observability/overview" || path === "/api/admin/observability/summary") return overview(ctx)
  if (path === "/api/admin/observability/activity") return activity(ctx)
  if (path === "/api/admin/observability/errors") return rows(errors(ctx), q)
  if (path === "/api/admin/observability/routing") return rows(routing(ctx), q)
  if (path === "/api/admin/observability/rotations") return rows(rotations(ctx), q)
  if (path === "/api/admin/observability/budgets") return budgets(ctx, cfg)
  // Usage (#2457): the cost read (observability-panel.ts buildCost).
  if (path === "/api/admin/observability/cost") return cost(ctx, cfg, q)
  // Ideas (#2156): the owner's inbox and what Start can pick (hub-ideas-routes.ts).
  if (path === "/api/admin/wall/ideas") return ideasReply(ctx)
  if (path === "/api/admin/wall/ideas/choices") return { agents: Object.entries(cfg.agents || {}).map(([id, a]: [string, any]) => ({ id, name: a?.name || id })), projects: ["example/shop", "example/site"] }
  // Talks (#2979): saved live talks (hub-talks-routes.ts), one with a guest.
  if (path.startsWith("/api/admin/wall/talks")) return talksReply(path, ctx)
  // Settings › Menu and the side menu (hub-menu-routes.ts handleHubMenu).
  if (path === "/api/admin/wall/menu") return menuReply(v.menu, v.menuSaved)
  // Jobs › wiki notes (the daemon's /wiki/notes, proxied).
  if (path === "/api/admin/wiki-notes/list") return { notes: wikiNotes(ctx) }
  // Settings › Approvals › requests (requests-panel.ts GET): settings, no open cards.
  if (path === "/api/admin/approvals/requests") {
    const settings: RequestSettings = requestSettings(ctx)
    return { items: [], agents: cast(ctx).all.map((a) => ({ id: a.id, name: a.name })), settings, stalled: {}, goals: [], projects: [] }
  }
  // Workflows and Actions (workflows-api.ts, board-dashboard.ts /api/workflows/runs).
  if (path === "/api/workflows") return { workflows: workflowsNow(ctx, v) }
  if (path === "/api/workflows/runs") return { runs: runsPage(ctx, q) }
  const run = /^\/api\/workflows\/runs\/([^/]+)$/.exec(path)
  if (run) {
    const r = workflowRuns(ctx).find((x) => x.id === decodeURIComponent(run[1]))
    return r ? { run: r } : undefined
  }
  const wf = /^\/api\/workflows\/([^/]+)$/.exec(path)
  if (wf) {
    const w = workflowsNow(ctx, v).find((x) => x.id === decodeURIComponent(wf[1]))
    return w ? { workflow: w } : undefined
  }
  // Settings › WhatsApp: paired, its chats and contacts (the daemon's /whatsapp/*).
  if (path === "/api/admin/channels/whatsapp/state") return { connection: "open", qr: null, statusUpdatedAt: iso(ctx.now - 3 * DAY) }
  if (path === "/api/admin/channels/whatsapp/chats") {
    return { chats: [
      { jid: "shop-team@g.us", name: "Shop team", isGroup: true, unreadCount: 2 },
      { jid: "suppliers@g.us", name: "Suppliers", isGroup: true, unreadCount: 0 },
      { jid: "33612345678@s.whatsapp.net", name: "Omar", isGroup: false, unreadCount: 0 },
      { jid: "33698765432@s.whatsapp.net", name: "Grove in the hills", isGroup: false, unreadCount: 1 },
    ] }
  }
  if (path === "/api/admin/channels/whatsapp/contacts") {
    return { contacts: [
      { jid: "33612345678@s.whatsapp.net", name: "Omar", phone: "+33 6 12 34 56 78" },
      { jid: "33698765432@s.whatsapp.net", name: "Grove in the hills", phone: "+33 6 98 76 54 32" },
      { jid: "33645001122@s.whatsapp.net", name: "Green Table café", phone: "+33 6 45 00 11 22" },
    ] }
  }
  // Channels › Calls (the daemon's /webrtc/history): none yet.
  if (path === "/api/admin/channels/webrtc/history") return { active: [], history: [] }
  // Settings › Guests (the daemon's /mesh/guests).
  if (path === "/api/guests") return { grants: grants(ctx) }
  // An agent's latest conversation (mesh-drill.ts latestThread): its Hub chat.
  if (path === "/api/mesh/latest") return { found: false, agent: q.get("agent") || "", runs: [] }
  // Agent › Files (file-ops.ts listAgentFiles, readAgentFile).
  if (path === "/api/admin/files") return fileList(cfg, q.get("agent") || "", v)
  if (path === "/api/admin/files/read") {
    const agent = q.get("agent") || ""
    const p = q.get("path") || ""
    return { path: p, content: v.files.get(agent + "/" + p) ?? agentFiles(cfg, agent)[p] ?? "" }
  }
  // Agent › Handovers (agent-panel.ts listHandovers): none open.
  if (/^\/api\/admin\/agent\/[^/]+\/handovers$/.test(path)) return { incoming: [], outgoing: [] }
  return undefined
}

// --- The writes ---

const SETTINGS = "/api/admin/wall/settings/"

export const settingsWrite: SeedWrite = (method, path, body, ctx) => {
  const v = current(ctx)
  const b = (body ?? {}) as Record<string, any>
  // Workflows › the on/off switch (workflows-api.ts PUT /api/workflows/<id>).
  const wf = method === "PUT" && /^\/api\/workflows\/([^/]+)$/.exec(path)
  if (wf) {
    const id = decodeURIComponent(wf[1])
    if (typeof b.state === "string") v.wfState.set(id, b.state)
    return { ok: true, workflow: workflowsNow(ctx, v).find((w) => w.id === id) }
  }
  // Settings › Menu (hub-menu-routes.ts: save, reset, used → { ok, menu }).
  if (method === "POST" && path.startsWith("/api/admin/wall/menu")) {
    const rest = path.slice("/api/admin/wall/menu".length)
    if (rest === "/used") return { ok: true, menu: v.menu }
    const items = rest === "/reset" ? presetMenuItems(b.preset as MenuPresetId) : Array.isArray(b.items) ? b.items : v.menu.items
    const preset = rest === "/reset" ? b.preset as MenuPresetId : v.menu.preset
    v.menu = { ...v.menu, revision: v.menu.revision + 1, preset, items, bar: Array.isArray(b.bar) ? b.bar.map(String) : rest === "/reset" ? [] : v.menu.bar }
    v.menuSaved = true
    return { ok: true, menu: v.menu }
  }
  if (method === "POST" && path === "/api/admin/voice/switches") {
    for (const k of ["on", "opens", "orbSide"] as const) if (typeof b[k] === "boolean") v.switches[k] = b[k]
    return { ok: true, switches: switchesReply(v) }
  }
  if (method === "POST" && path.startsWith("/api/admin/decisions/")) return decisionsWrite(v, path.slice("/api/admin/decisions/".length), b)
  if (!path.startsWith(SETTINGS)) return undefined
  const rest = path.slice(SETTINGS.length)
  // Telegram's writes are #2664's.
  if (rest.startsWith("channels/telegram")) return undefined
  const cfg = v.cfg
  const agent = cfg.agents?.[String(b.id ?? b.agent ?? "")]
  // Agent › Overview (admin-panel.ts editAgent, setAgentAccess).
  if (method === "PATCH" && rest === "agents" && agent) { applyAgentPatch(agent, b.patch ?? {}); return { summary: `agent "${b.id}" updated` } }
  if (method === "POST" && rest === "agents/access" && agent) { agent.access = b.access === "public" ? "public" : "private"; return { summary: `agent "${b.id}" is now ${agent.access}` } }
  // Agent › Test drive (admin-panel.ts testDriveAgent).
  if (rest === "agents/test") return { response: { content: "Hello. I'm here and I can see the shop's orders. What do you need?" } }
  // Channels › Slack (admin-panel.ts configureSlack, toggleSlack; #2118).
  if (method === "POST" && rest === "channels/slack") {
    const allow = b.allowFrom === undefined ? null : parseSlackIds(b.allowFrom, "people")
    const only = b.channels === undefined ? null : parseSlackIds(b.channels, "channels")
    const bad = allow?.error ?? only?.error
    if (bad) throw new Error(bad)
    const sl = cfg.channels.slack = { ...(cfg.channels.slack || {}), enabled: true, botToken: "${" + b.botTokenEnv + "}", appToken: "${" + b.appTokenEnv + "}" }
    if (b.agentBinding) sl.agentBinding = String(b.agentBinding)
    if (allow) sl.allowFrom = allow.ids
    if (only) sl.channels = only.ids
    return { summary: "configured slack connector" }
  }
  if (method === "POST" && rest === "channels/slack/toggle") { cfg.channels.slack = { ...(cfg.channels.slack || {}), enabled: !!b.enabled }; return { summary: `slack ${b.enabled ? "enabled" : "disabled"}` } }
  // Settings › Layout (admin-panel.ts updateHubLayout).
  if (rest === "hub-layout") {
    const summary = applyHubLayoutPatch(cfg, parseHubLayoutPatch(b))
    return { summary, layout: resolveHubLayout(cfg.dashboard.hub) }
  }
  // General › the wiki curator (admin-panel.ts updateWikiCurator).
  if (rest === "wiki/curator") {
    cfg.wiki = { ...(cfg.wiki || {}), curator: { ...(cfg.wiki?.curator || {}), ...("enabled" in b ? { enabled: !!b.enabled } : {}), ...(b.agent ? { agent: String(b.agent) } : {}) } }
    return { summary: "wiki curator updated" }
  }
  // Pause or resume an agent (admin-panel.ts setOrgHold).
  if (rest === "org/hold" && agent) {
    if (b.paused) v.paused.add(String(b.agent)); else v.paused.delete(String(b.agent))
    return { summary: b.paused ? `${b.agent} paused: it starts no run until you resume it` : `${b.agent} resumed` }
  }
  // Agent › Files (file-ops.ts writeAgentFile, createAgentSkill).
  if (method === "PUT" && rest === "files") { v.files.set(b.agent + "/" + b.path, String(b.content ?? "")); return { path: b.path, bytes: String(b.content ?? "").length } }
  if (method === "POST" && rest === "files/skill") {
    const p = `.claude/skills/${b.slug}/SKILL.md`
    v.files.set(b.agent + "/" + p, `# ${b.title || b.slug}\n`)
    return { path: p }
  }
  // Actions › Run (admin-panel.ts runActionFromAdmin).
  if (rest === "actions/run") {
    const a = ACTIONS.find((x) => x.id === b.id)
    const output = a?.kind === "http" ? "200 OK\n{\"status\":\"up\",\"orders_today\":23}" : "Wrote orders-2026-11-29.csv (31 orders)."
    return { result: { ok: true, status: 0, durationMs: 840, output } }
  }
  // Jobs › the schedule's next runs (admin-panel.ts previewCron).
  if (rest === "crons/preview") {
    const spec = String(b.schedule ?? "")
    let human = spec
    try { human = cronstrue.toString(spec, { use24HourTimeFormat: true }) } catch { /* the spec itself */ }
    return { human, next: [1, 2, 3].map((d) => iso(ctx.now + d * DAY)), timezone: cfg.business?.timezone ?? "UTC" }
  }
  // Mesh › tokens (admin-panel.ts createToken, revokeToken).
  if (rest === "tokens" && method === "POST") {
    const record: Token = { id: "tok_" + (v.tokens.length + 1), name: String(b.name ?? ""), prefix: "agx_5be1", scopes: b.scopes ?? [], createdAt: iso(ctx.now), expiresAt: null, revokedAt: null, lastUsedAt: null }
    v.tokens = [record, ...v.tokens]
    return { summary: `created token "${record.name}"`, token: "agx_5be1c0ffee7a90d4e2b8", record }
  }
  if (rest === "tokens" && method === "DELETE") {
    v.tokens = v.tokens.map((t) => (t.id === b.id ? { ...t, revokedAt: iso(ctx.now) } : t))
    return { summary: `revoked token ${b.id}` }
  }
  // WhatsApp › read the chats into the wiki (the daemon's /whatsapp/ingest).
  if (rest === "channels/whatsapp/ingest") {
    return b.dryRun ? { scannedContacts: 3, scannedGroups: 2, dryRunEntries: [{}, {}, {}], skippedUnchanged: 2 } : { scannedContacts: 3, scannedGroups: 2, wroteContacts: 1, wroteGroups: 1, wroteDmWindows: 1, skippedUnchanged: 2 }
  }
  // Guests › pause, resume, end (the daemon's /mesh/guests/<id>/<op>).
  const guest = /^guests\/([^/]+)\/(pause|resume|end)$/.exec(rest)
  if (guest) {
    const g = grants(ctx).find((x) => x.id === guest[1])
    return { grant: g ? { ...g, state: guest[2] === "pause" ? "paused" : guest[2] === "end" ? "ended" : "active" } : undefined }
  }
  // Every other Settings save: the classic handler's reply, its summary.
  return { ok: true, summary: "Saved" }
}
