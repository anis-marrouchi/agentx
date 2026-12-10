// --- agentx.json as Settings reads it, for seed-settings.ts (#2665) ---
//
// The replies built from the config itself, each the way its daemon handler
// builds it, so a save to the config shows on the next read:
//   adminState  admin-panel.ts getAdminState      GET /api/admin/state
//   orgReply    admin-panel.ts getOrg             GET /api/admin/org
//   menuReply   hub-menu-routes.ts handleHubMenu  GET /api/admin/wall/menu
// The pure parts are the daemon's own functions (org view, wiki notes,
// ntfy, the Hub layout); the ones that read files or the environment
// (localSettings, screenSettings, whatsappTriageSettings) are copied here.
import type { AgentHold } from "../../../../../src/agents/holds"
import { buildOrgView } from "../../../../../src/business/org-view"
import { orgChoices, readOrgSetup } from "../../../../../src/business/org-edit"
import type { Menu, MenuCatalog, MenuItem, MenuPresetId } from "../../../../../src/daemon/hub-menu"
import { resolveHubLayout } from "../../../../../src/hub/layout"
import type { MenuReply } from "../../../../../src/hub/settings/menu-model"
import { ntfyStatus } from "../../../../../src/notify/ntfy-settings"
import { wikiNotesSettings } from "../../../../../src/wiki/notes-settings"
import type { SeedCtx } from "./seed-types"
import { ACTIONS } from "./seed-settings-data"

/** admin-panel.ts secretRef: a ${NAME} passes, anything else is "in the file". */
function secretRef(v: unknown): string | { literal: true } {
  if (v === undefined || v === null || v === "") return ""
  return typeof v === "string" && /^\$\{\w+\}$/.test(v) ? v : { literal: true }
}

/** GET /api/admin/state (admin-panel.ts getAdminState). */
export function adminState(cfg: any): Record<string, unknown> {
  const agents = Object.entries(cfg.agents || {}).map(([id, a]: [string, any]) => ({
    id, name: a.name, tier: a.tier, model: a.model, mentions: a.mentions || [], workspace: a.workspace,
    access: a.access || "private", systemPrompt: a.systemPrompt || "", maxConcurrent: a.maxConcurrent ?? 1,
    maxExecutionMinutes: a.maxExecutionMinutes ?? 20, permissionMode: a.permissionMode || "default",
    wikiAbsorb: a.wiki?.absorb?.enabled !== false,
    integrations: (a.integrations || []).map((i: any) => {
      const credentials: Record<string, string> = {}
      const credStatus: Record<string, "set" | "unset" | "literal"> = {}
      for (const [k, v] of Object.entries(i.credentials || {})) {
        if (typeof v === "string" && /^[A-Z][A-Z0-9_]*$/.test(v)) { credentials[k] = v; credStatus[k] = "set" }
        else if (typeof v === "string") credStatus[k] = "literal"
      }
      return { kind: i.kind, label: i.label, enabled: i.enabled !== false, credentials, credStatus, metadata: i.metadata || {} }
    }),
  }))
  const ch = cfg.channels || {}
  const notif = cfg.notifications || {}
  const biz = cfg.business || {}
  const triage = cfg.whatsappTriage || {}
  return {
    exists: true,
    agents,
    telegram: {
      enabled: !!ch.telegram?.enabled,
      accounts: Object.entries(ch.telegram?.accounts || {}).map(([id, acc]: [string, any]) => ({ id, botUsername: acc.botUsername || "", agentBinding: acc.agentBinding || "", botTokenRef: secretRef(acc.token) })),
    },
    slack: { enabled: !!ch.slack?.enabled, botTokenRef: secretRef(ch.slack?.botToken), appTokenRef: secretRef(ch.slack?.appToken), agentBinding: ch.slack?.agentBinding || "", allowFrom: Array.isArray(ch.slack?.allowFrom) ? ch.slack.allowFrom : [], channels: Array.isArray(ch.slack?.channels) ? ch.slack.channels : [] },
    discord: { enabled: !!ch.discord?.enabled, tokenRef: secretRef(ch.discord?.token), agentBinding: ch.discord?.agentBinding || "" },
    gitlab: { enabled: !!ch.gitlab?.enabled, host: ch.gitlab?.host || "", webhookPort: ch.gitlab?.webhookPort || 18810, tokenRef: secretRef(ch.gitlab?.token), routeCount: 0, agentMappingCount: 0 },
    whatsapp: { enabled: !!ch.whatsapp?.enabled, sessionDir: ch.whatsapp?.sessionDir || ".agentx/whatsapp-sessions", routeCount: (ch.whatsapp?.routes || []).length },
    email: {
      enabled: !!ch.email?.enabled,
      accounts: Object.entries(ch.email?.accounts || {}).map(([id, a]: [string, any]) => ({
        id, agent: a.agent || "", address: a.address || "", imap: `${a.imap?.host || ""}:${a.imap?.port ?? 993}`, smtp: `${a.smtp?.host || ""}:${a.smtp?.port ?? 465}`,
        passwordRef: secretRef(a.imap?.password), allowFrom: a.allowFrom || [], send: a.send === "auto" ? "auto" : "approve",
      })),
    },
    // whatsapp-triage-admin.ts whatsappTriageSettings (its secret counts as set).
    whatsappTriage: { enabled: !!triage.enabled, secretEnv: triage.secretEnv || "WACLI_WEBHOOK_SECRET", secretSet: true, batchSeconds: triage.batchSeconds ?? 60, allowAutoAck: !!triage.allowAutoAck, rules: triage.rules || [] },
    crons: Object.entries(cfg.crons || {}).map(([id, c]: [string, any]) => ({
      id, schedule: c.schedule, agent: c.agent, model: c.model || "", prompt: (c.prompt || "").slice(0, 200), enabled: c.enabled !== false,
      ...(c.value ? { value: c.value } : {}), kind: c.command ? "command" : "agent", ...(typeof c.goal === "string" ? { goal: c.goal } : {}),
    })),
    sensors: [],
    hostJobs: [],
    webhooks: (cfg.webhooks || []).map((w: any) => ({
      id: w.id, source: w.source, agentId: w.agentId, secretEnv: w.secretEnv || "", description: w.description || "", enabled: w.enabled !== false,
      triggers: w.triggers || {}, defaultWorkflow: w.defaultWorkflow || "",
    })),
    mesh: {
      enabled: !!cfg.mesh?.enabled, discovery: cfg.mesh?.discovery || "static",
      peers: (cfg.mesh?.peers || []).map((p: any) => ({ url: p.url, name: p.name, hasToken: !!p.token })),
      healthCheck: { interval: cfg.mesh?.healthCheck?.interval ?? 60, timeout: cfg.mesh?.healthCheck?.timeout ?? 10 },
    },
    daemonUrl: cfg.dashboard?.daemonUrl || "http://localhost:18800",
    nodeName: cfg.node?.name,
    business: { enabled: !!biz.enabled, timezone: biz.timezone || "UTC", orgChart: biz.orgChart || {}, projects: biz.projects || [], contactMap: biz.contactMap || [], clients: biz.clients || {} },
    boards: (cfg.boards || []).map((b: any) => ({ id: b.id, name: b.name, source: b.source, primaryToolLabel: b.primaryToolLabel || "", timeRangeDays: b.timeRangeDays ?? 30, closedWindowDays: b.closedWindowDays ?? 30, columns: b.columns || [] })),
    notifications: {
      longTaskThreshold: notif.longTaskThreshold ?? 30, destination: notif.destination || null,
      on: { taskComplete: notif.on?.taskComplete !== false, taskError: notif.on?.taskError !== false, taskQueued: !!notif.on?.taskQueued },
      // notify/local.ts localSettings, with its defaults.
      local: { banner: true, sound: true, soundName: "Glass", volume: 0.5, icon: "", ...(notif.local || {}) },
      ntfy: ntfyStatus(ch.ntfy),
    },
    // computer-use/capture-settings.ts screenSettings (DEFAULT_SCREEN).
    screen: {
      maxPixels: 1_200_000, timeoutMs: 5_000, intervalMs: 100, changeThreshold: 0.015, stableMs: 400, ...(cfg.screen || {}),
      regions: { ...(cfg.screen?.regions || {}) }, buffer: { enabled: false, seconds: 10, fps: 2, region: "screen", maxPixels: 300_000, ...(cfg.screen?.buffer || {}) },
    },
    wikiNotes: wikiNotesSettings(cfg.wikiNotes),
    actions: [...ACTIONS].sort((a, b) => a.id.localeCompare(b.id)),
    wikiCurator: { enabled: cfg.wiki?.curator?.enabled !== false, agent: cfg.wiki?.curator?.agent || "" },
    hubLayout: resolveHubLayout(cfg.dashboard?.hub),
    folders: { base: "/Users/leila/olive-co", home: "/Users/leila" },
  }
}

/** GET /api/admin/org (admin-panel.ts getOrg, as the owner). `paused` are
 *  the agents held from Settings this visit. */
export function orgReply(cfg: any, ctx: SeedCtx, paused: Set<string>): Record<string, unknown> {
  const holds: Record<string, AgentHold> = {}
  for (const id of paused) holds[id] = { kind: "paused", at: new Date(ctx.now).toISOString(), by: "the owner" }
  const live = Object.keys(cfg.agents || {}).map((id) => ({ id, active: 0 }))
  const mesh = (cfg.mesh?.peers || []).map((p: any) => ({ peer: String(p.name), healthy: true, skills: [] }))
  return { exists: true, ...buildOrgView(cfg, holds, live, mesh), setup: readOrgSetup(cfg), canEdit: true, choices: orgChoices(cfg) }
}

// --- The Hub's menu ---

/** wall.ts hubMenuCatalog: the nav pages but Settings (WALL_NAV_GROUPS). */
export const MENU_CATALOG: MenuCatalog = [
  { label: "", items: [
    { key: "wall", label: "Hub", icon: "wall", href: "#status=open&view=feed" },
    { key: "needs", label: "Waiting on you", icon: "needs", href: "#status=open&view=decide" },
  ] },
  { label: "Work", items: [
    { key: "jobledger", label: "Jobs", icon: "jobledger", href: "#page=jobledger" },
    { key: "live", label: "Live", icon: "space", href: "#page=live" },
    { key: "projects", label: "Projects", icon: "projects", href: "#status=open&view=projects" },
    { key: "ideas", label: "Ideas", icon: "ideas", href: "#page=home&pane=ideas" },
    { key: "activity", label: "Activity", icon: "activity", href: "#page=activity" },
    { key: "numbers", label: "Numbers", icon: "numbers", href: "#page=numbers" },
  ] },
  { label: "Automation", items: [
    { key: "jobs", label: "Schedules", icon: "jobs", href: "#status=open&view=jobs" },
    { key: "workflows", label: "Workflows", icon: "workflows", href: "#page=workflows" },
    { key: "reviews", label: "Reviews", icon: "reviews", href: "#status=open&view=reviews" },
    { key: "events", label: "Events", icon: "events", href: "#status=open&view=events" },
    { key: "failures", label: "Failures", icon: "failures", href: "#status=open&view=failures" },
  ] },
  { label: "Fleet", items: [
    { key: "agents", label: "Agents", icon: "agents", href: "#page=agents" },
    { key: "people", label: "People", icon: "people", href: "#page=people" },
    { key: "org", label: "Org", icon: "org", href: "#page=org" },
    { key: "operations", label: "Operations", icon: "dashboard", href: "#page=operations" },
    { key: "cost", label: "Cost", icon: "cost", href: "#status=open&view=cost" },
  ] },
]

const PRESETS: Record<MenuPresetId, { label: string; pages: string[] }> = {
  solo: { label: "Solo builder", pages: ["wall", "needs", "ideas", "projects", "live", "agents"] },
  team: { label: "Team / agency", pages: ["wall", "needs", "projects", "live", "agents", "jobledger", "workflows", "reviews", "people", "org"] },
  automation: { label: "Business automation", pages: ["needs", "live", "jobs", "workflows", "events", "failures", "numbers", "activity"] },
  everything: { label: "Everything", pages: [] },
  blank: { label: "Blank", pages: [] },
}

let idSeq = 0
/** hub-menu.ts newId's shape (m_ and 6+ lowercase letters or digits). */
export const menuId = () => "m_" + (++idSeq).toString(36).padStart(6, "0")

/** hub-menu.ts presetItems: "everything" is the catalog with its groups. */
export function presetMenuItems(preset: MenuPresetId): MenuItem[] {
  if (preset === "everything") {
    return MENU_CATALOG.flatMap((g) => [
      ...(g.label ? [{ id: menuId(), kind: "group" as const, label: g.label }] : []),
      ...g.items.map((p) => ({ id: menuId(), kind: "page" as const, page: p.key })),
    ])
  }
  return PRESETS[preset].pages.map((page) => ({ id: menuId(), kind: "page" as const, page }))
}

export function baseMenu(): Menu {
  return { version: 1, revision: 0, preset: "everything", items: presetMenuItems("everything"), bar: [], lastUsed: {} }
}

/** GET /api/admin/wall/menu (hub-menu-routes.ts handleHubMenu). */
export function menuReply(menu: Menu, saved: boolean): MenuReply {
  return {
    menu, saved, damaged: false, catalog: MENU_CATALOG,
    presets: (Object.keys(PRESETS) as MenuPresetId[]).map((id) => ({ id, label: PRESETS[id].label })),
    fixedLinks: [], limits: { items: 40, bar: 4, links: 20 },
  }
}

/** admin-panel.ts editAgent, the fields the Overview sends. */
export function applyAgentPatch(a: any, p: Record<string, unknown>): void {
  if (typeof p.name === "string" && p.name.trim()) a.name = p.name.trim()
  if (typeof p.tier === "string" && p.tier) a.tier = p.tier
  if (typeof p.model === "string") a.model = p.model.trim() || undefined
  if (typeof p.systemPrompt === "string") a.systemPrompt = p.systemPrompt.trim() || undefined
  if (Array.isArray(p.mentions)) a.mentions = p.mentions.map(String)
  else if (typeof p.triggerWords === "string") a.mentions = p.triggerWords.split(/[,\s]+/).map((m) => m.trim().toLowerCase()).filter(Boolean)
  if (typeof p.maxConcurrent === "number" && p.maxConcurrent >= 1) a.maxConcurrent = p.maxConcurrent
  if (typeof p.maxExecutionMinutes === "number" && p.maxExecutionMinutes >= 1 && p.maxExecutionMinutes <= 240) a.maxExecutionMinutes = p.maxExecutionMinutes
  if (typeof p.permissionMode === "string") a.permissionMode = p.permissionMode
  if (p.access === "public" || p.access === "private") a.access = p.access
  if (typeof p.wikiAbsorb === "boolean") a.wiki = { ...(a.wiki || {}), absorb: { enabled: p.wikiAbsorb } }
}
