import { existsSync, readFileSync, writeFileSync, rmSync, rmdirSync, mkdirSync, copyFileSync, readdirSync, statSync, accessSync, constants as fsConstants } from "fs"
import { dirname, resolve, sep } from "path"
import { INSTRUCTIONS_MAX, agmFieldProblem, type AgmComputer } from "@/agents/agent-form"
import type { IncomingMessage, ServerResponse } from "http"
import { mutateAgentxConfig, reloadLocalDaemon } from "./config-mutate"
import { SettingsError, saveTelegramAccount, type TelegramSaveDeps } from "@/channels/telegram-settings"
import { readDotenv } from "@/utils/dotenv"
import { applyConfigMutation } from "./config-mutator"
import { EnvSecretError, referencedEnvNames, writeEnvSecret } from "./secrets-env"
import { modelAfterSwitch } from "@/agents/engine-model"
import { HIDDEN_SECRET, hideConfigSecrets, restoreConfigSecrets } from "./config-hidden"
import { configRelationsProblem, memberKey } from "@/business/relations"
import { cronValueOf } from "@/crons/value-line"
import { cronExtras, sensorsView } from "@/crons/schedule-view"
import { expiredHostJobs } from "@/crons/host-jobs"
import { withdrawGoalCards } from "@/crons/goal-card"
import { addWatchRule, deleteWatchRule, editWatchRule, updateWhatsappTriage, whatsappTriageSettings } from "./whatsapp-triage-admin"
import { TokenStore } from "./token-store"
import { providerFor } from "@/integrations/providers"
import { integrationStatus } from "@/integrations/status"
import { crossFieldProblems, daemonConfigSchema, expandEnvVars, loadDaemonConfig, setOutsideDotEnv } from "./config"
import { localSettings, patchLocal } from "@/notify/local"
import { patchScreen, screenSettings } from "@/computer-use/capture-settings"
import { patchWikiNotes, wikiNotesSettings, type WikiNotesPatch } from "@/wiki/notes-settings"
import { setWikiAbsorb } from "@/wiki/absorb-agents"
import { ntfyStatus, patchNtfy } from "@/notify/ntfy-settings"
import { listAgentFiles, readAgentFile, writeAgentFile, createAgentSkill, deleteAgentSkill } from "./file-ops"
import { getWhatsAppState } from "./whatsapp-state"
import { emailAccountBlock, passwordEnvFor } from "@/channels/email/settings"
import { holdAgent, holdsRoot, readHolds, releaseAgent } from "@/agents/holds"
import { buildOrgView } from "@/business/org-view"
import { leadKey, projectWriteProblem } from "@/business/org-projects"
import { applyOrgEdit, orgChoices, readOrgSetup } from "@/business/org-edit"
import { applyHubLayoutPatch, parseHubLayoutPatch, resolveHubLayout } from "@/hub/layout"
import { LiveKeyError, saveQwenLiveKey } from "@/voice/live-settings"
import { decisionKeyNames, saveDecisionKey } from "./decisions-settings"
import { saveProviderKey, type ProviderKeyDeps } from "@/voice/providers/keys"
import { parseSlackIds } from "@/channels/slack-allow"

// --- /admin panel: form-driven management for agents, channels, crons ---
//
// Built for the business operator who opened the dashboard and wants to
// change something without editing JSON. Shares the same safe-write machinery
// as `agentx board add` and the setup wizard.
//
// Tabs:
//   - Agents:   list, add, delete
//   - Channels: Telegram accounts (add, toggle, delete)
//   - Crons:    schedules (add with plain-English timing, delete)
//   - Advanced: raw agentx.json editor with validate + backup-on-save

// ========================================================================
// HTTP entry points
// ========================================================================

export async function handleAdminConfigGet(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  const cfg = readConfigRaw()
  res.writeHead(200, { "Content-Type": "application/json" })
  res.end(JSON.stringify(cfg))
}

export interface AdminApiOpts {
  /** The caller is this install's owner (#1420): only the owner may set up
   *  the org chart. Unset counts as not the owner. */
  owner?: boolean
}

export async function handleAdminApi(req: IncomingMessage, res: ServerResponse, path: string, opts: AdminApiOpts = {}): Promise<void> {
  try {
    // Non-JSON carve-out: the WhatsApp QR rendered as SVG. Proxies to the
    // daemon process (different memory space) where the adapter actually
    // emits the QR.
    if (req.method === "GET" && path === "/api/admin/channels/whatsapp/qr.svg") {
      await proxyDaemonSvg(res, "/whatsapp/qr.svg")
      return
    }
    const body = req.method === "GET" ? undefined : await readJsonBody(req)
    const dispatch: Record<string, () => unknown> = {
      "GET /api/admin/state": () => getAdminState(),
      "POST /api/admin/agents": () => addAgent(body, opts.owner === true),
      "PATCH /api/admin/agents": () => editAgent(body),
      "DELETE /api/admin/agents": () => deleteAgent(body),
      "POST /api/admin/agents/access": () => setAgentAccess(body),
      "GET /api/admin/org": () => getOrg(opts.owner === true),
      "POST /api/admin/org/chart": () => editOrgChart(body, opts.owner === true),
      "POST /api/admin/org/hold": () => setOrgHold(body),
      "POST /api/admin/channels/telegram": () => addTelegramAccount(body),
      "DELETE /api/admin/channels/telegram": () => deleteTelegramAccount(body),
      "POST /api/admin/channels/telegram/toggle": () => toggleTelegram(body),
      "GET /api/admin/channels/telegram/blocked": () => telegramBlocked(req, opts.owner === true),
      "POST /api/admin/crons": () => addCron(body),
      "DELETE /api/admin/crons": () => deleteCron(body),
      "POST /api/admin/config/raw": () => replaceConfigRaw(body),
      // agentx.json for the Hub's Settings › Advanced (#1428): its literal
      // secrets hidden (config-hidden.ts); the save above gives them back.
      "GET /api/admin/config/hidden": () => readConfigHidden(),
      "GET /api/admin/tokens": () => listTokens(),
      "POST /api/admin/tokens": () => createToken(body),
      "DELETE /api/admin/tokens": () => revokeToken(body),
      "POST /api/admin/agents/test": () => testDriveAgent(body),
      "POST /api/admin/agents/integrations": () => addIntegration(body),
      "DELETE /api/admin/agents/integrations": () => removeIntegration(body),
      "PATCH /api/admin/agents/integrations": () => editIntegration(body),
      "PATCH /api/admin/channels/telegram": () => editTelegramAccount(body),
      "POST /api/admin/channels/slack": () => configureSlack(body),
      "POST /api/admin/channels/slack/toggle": () => toggleSlack(body),
      "POST /api/admin/channels/email": () => addEmailAccount(body),
      "DELETE /api/admin/channels/email": () => deleteEmailAccount(body),
      "POST /api/admin/channels/email/toggle": () => toggleEmail(body),
      "POST /api/admin/channels/discord": () => configureDiscord(body),
      "POST /api/admin/channels/discord/toggle": () => toggleDiscord(body),
      "POST /api/admin/channels/gitlab": () => configureGitLab(body),
      "POST /api/admin/channels/gitlab/toggle": () => toggleGitLab(body),
      "GET /api/admin/channels/whatsapp/state": () => proxyDaemonJson("/whatsapp/state"),
      // WebRTC bot history — active calls + ring buffer of recently-completed
      // sessions. Lives on the daemon (BotManager owns it); the dashboard
      // proxies the read-only view here.
      "GET /api/admin/channels/webrtc/history": () => proxyDaemonJson("/webrtc/history"),
      // Action registry — list/upsert/delete + on-demand run.
      "POST /api/admin/actions":   () => upsertAction(body),
      "DELETE /api/admin/actions": () => deleteAction(body),
      "POST /api/admin/actions/run": () => runActionFromAdmin(body),
      "GET /api/admin/channels/whatsapp/chats": () => proxyDaemonJson("/whatsapp/chats"),
      "GET /api/admin/channels/whatsapp/contacts": () => proxyDaemonJson("/whatsapp/contacts"),
      "POST /api/admin/channels/whatsapp/ingest": () => proxyDaemonPostJson("/whatsapp/ingest", body),
      "POST /api/admin/crons/preview": () => previewCron(body),
      "POST /api/admin/webhooks": () => addWebhook(body),
      "PATCH /api/admin/webhooks": () => editWebhook(body),
      "DELETE /api/admin/webhooks": () => deleteWebhook(body),
      // Watched WhatsApp chats — mirrors `agentx whatsapp triage`.
      "POST /api/admin/whatsapp-triage": () => updateWhatsappTriage(body),
      "POST /api/admin/whatsapp-triage/rules": () => addWatchRule(body),
      "PATCH /api/admin/whatsapp-triage/rules": () => editWatchRule(body),
      "DELETE /api/admin/whatsapp-triage/rules": () => deleteWatchRule(body),
      "POST /api/admin/mesh/peers": () => addMeshPeer(body),
      "DELETE /api/admin/mesh/peers": () => deleteMeshPeer(body),
      "POST /api/admin/mesh/toggle": () => toggleMesh(body),
      "GET /api/admin/files": () => listFilesForAgent(req),
      "GET /api/admin/files/read": () => readFileForAgent(req),
      "PUT /api/admin/files": () => writeFileForAgent(body),
      "POST /api/admin/files/skill": () => addSkillForAgent(body),
      "DELETE /api/admin/files/skill": () => removeSkillForAgent(body),
      // Business layer — orgChart / projects / contactMap (mirrors `agentx business`).
      "POST /api/admin/business/orgchart":     () => upsertOrgEntry(body),
      "DELETE /api/admin/business/orgchart":   () => deleteOrgEntry(body),
      "POST /api/admin/business/project":      () => upsertProject(body),
      "DELETE /api/admin/business/project":    () => deleteProject(body),
      "POST /api/admin/business/client":       () => upsertClient(body),
      "DELETE /api/admin/business/client":     () => deleteClient(body),
      "POST /api/admin/business/contact":      () => upsertContact(body),
      "DELETE /api/admin/business/contact":    () => deleteContact(body),
      // Boards — mirrors `agentx board` + `agentx board column` CLI.
      "POST /api/admin/boards":          () => upsertBoard(body),
      "DELETE /api/admin/boards":        () => deleteBoard(body),
      "POST /api/admin/boards/columns":  () => upsertBoardColumn(body),
      "DELETE /api/admin/boards/columns":() => deleteBoardColumn(body),
      // Notifications — single mutation endpoint that takes a partial body
      // (destination?, on?, longTaskThreshold?). Mirrors `agentx notifications`.
      "POST /api/admin/notifications":   () => updateNotifications(body),
      "POST /api/admin/wiki/curator":    () => updateWikiCurator(body),
      "POST /api/admin/screen":          () => updateScreen(body),
      // The Hub's layout (#2226 S1, src/hub/layout.ts): simple or full, and
      // each hidden item's switch. The Hub reads agentx.json as it is now,
      // so it shows the change at once: no restart.
      "POST /api/admin/hub-layout":      () => updateHubLayout(body, opts.owner === true),
      // Wiki notes inbox (#825) — mirrors `agentx wiki notes config`;
      // the note list is read from the daemon, which owns the inbox.
      "POST /api/admin/wiki-notes":      () => updateWikiNotes(body),
      "GET /api/admin/wiki-notes/list":  () => proxyDaemonJson("/wiki/notes?status=all&limit=20"),
      // Webhook triggers + defaultWorkflow editor (in addition to existing
      // /api/admin/webhooks add/edit/delete).
      "POST /api/admin/webhooks/triggers": () => updateWebhookTriggers(body),
      // Mesh health-check cadence — mirrors `agentx mesh health`.
      "POST /api/admin/mesh/health":     () => updateMeshHealth(body),
      // Projects aggregator — read-side join over project rules,
      // workflows, channel routes, contacts. Implementation lives on
      // the daemon (needs ProjectRulesStore + workflowStore); the
      // dashboard simply forwards.
      "GET /api/admin/projects":         () => proxyDaemonJson("/api/admin/projects"),
      // Projects mutations — link/unlink a workflow to/from a project
      // by toggling its top-level `project:` field. Same forwarder
      // pattern; daemon owns the on-disk write.
      "POST /api/admin/projects/workflows/link":   () => proxyDaemonPostJson("/api/admin/projects/workflows/link", body),
      "POST /api/admin/projects/workflows/unlink": () => proxyDaemonPostJson("/api/admin/projects/workflows/unlink", body),
      // Header (kind/displayName/homeUrl/runbook/agent), contact list,
      // create, delete — all daemon-side mutations on the rule YAML.
      "POST /api/admin/projects/header":           () => proxyDaemonPostJson("/api/admin/projects/header", body),
      "POST /api/admin/projects/clauses":          () => proxyDaemonPostJson("/api/admin/projects/clauses", body),
      "POST /api/admin/projects/contacts/link":    () => proxyDaemonPostJson("/api/admin/projects/contacts/link", body),
      "POST /api/admin/projects/contacts/unlink":  () => proxyDaemonPostJson("/api/admin/projects/contacts/unlink", body),
      "POST /api/admin/projects/create":           () => proxyDaemonPostJson("/api/admin/projects/create", body),
      "POST /api/admin/projects/delete":           () => proxyDaemonPostJson("/api/admin/projects/delete", body),
      // Settings › Voice (#2796): the daemon's one voice settings API
      // (voice-settings-api.ts), which the Mac Voice window uses too. The
      // Qwen Live key goes to .env, never through that API.
      "GET /api/admin/voice/settings":  () => proxyDaemonJson("/voice/settings"),
      "POST /api/admin/voice/settings": () => saveViaDaemon("/voice/settings", body),
      "GET /api/admin/voice/switches":  () => proxyDaemonJson("/voice/switches"),
      "POST /api/admin/voice/switches": () => saveViaDaemon("/voice/switches", body),
      "POST /api/admin/voice/key":      () => saveQwenLiveKey(body, voiceKeyDeps()),
      // Settings › Decisions (#3962): the daemon says and saves who decides
      // what; a service's key goes to .env here.
      "GET /api/admin/decisions/settings":  () => proxyDaemonJson("/decisions/settings"),
      "POST /api/admin/decisions/settings": () => saveViaDaemon("/decisions/settings", body),
      "POST /api/admin/decisions/test":     () => proxyDaemonPostJson("/decisions/test", body),
      "POST /api/admin/decisions/key":      () => saveDecisionKey(body, {
        ...secretDeps(decisionKeyNames(readConfigRaw())),
        setOutside: (name) => setOutsideDotEnv(name),
      }),
      // Voice providers (#2859): one key per provider, to .env like Qwen's;
      // a provider's models and voices for a job, read by the daemon,
      // which holds the keys.
      "POST /api/admin/voice/provider-key": () => saveProviderKey(String(body?.provider ?? ""), body, voiceKeyDeps()),
      "GET /api/admin/voice/options":   () => proxyDaemonJson(`/voice/providers/options?provider=${encodeURIComponent(queryParam(req, "provider"))}&job=${encodeURIComponent(queryParam(req, "job"))}`),
      "GET /api/admin/voice/talk-models": () => proxyDaemonJson("/voice/talk-models"),
      "POST /api/admin/voice/test":     () => proxyDaemonPostJson("/voice/live/test", {}),
      "POST /api/admin/voice/stt-models": () => proxyDaemonPostJson("/voice/stt-models", body),
      "GET /api/admin/voice/usage":     () => proxyDaemonJson("/voice/live/usage"),
    }
    const key = `${req.method} ${path}`
    const handler = dispatch[key]
    if (!handler) { sendJson(res, 404, { error: `unknown admin endpoint: ${key}` }); return }
    const result = await handler()
    sendJson(res, 200, result)
  } catch (e: any) {
    // A refusal may carry facts the page acts on (a busy remove's `running`).
    sendJson(res, e.status ?? 400, { ...(e.extra || {}), error: e.message || "admin op failed" })
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" })
  res.end(JSON.stringify(data))
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((ok, err) => {
    let raw = ""
    req.on("data", (c) => { raw += c })
    req.on("end", () => { try { ok(raw ? JSON.parse(raw) : {}) } catch (e) { err(e) } })
    req.on("error", err)
  })
}

// ========================================================================
// Read helpers — /api/admin/state returns everything the panel needs in one call
// ========================================================================

function readJsonDir(relPath: string): any[] {
  const dir = resolve(process.cwd(), relPath)
  if (!existsSync(dir)) return []
  const out: any[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue
    try {
      out.push(JSON.parse(readFileSync(resolve(dir, entry.name), "utf-8")))
    } catch {
      // skip malformed
    }
  }
  return out
}

function readConfigRaw(): any {
  const file = resolve(process.cwd(), "agentx.json")
  if (!existsSync(file)) return null
  return JSON.parse(readFileSync(file, "utf-8"))
}

/** The Org view (#1169): the org chart as a tree, with live status. The
 *  daemon gives working or idle; without it the status is unknown. */
async function getOrg(owner: boolean) {
  const cfg = readConfigRaw()
  if (!cfg) return { exists: false }
  // The daemon's /mesh: each peer's health and the agents it last listed, for
  // the cards of agents on other nodes (grey when their node is down or unseen).
  const [live, mesh] = await Promise.all([
    proxyDaemonJson("/agents").catch(() => null),
    cfg.mesh?.peers?.length ? proxyDaemonJson("/mesh").catch(() => null) : Promise.resolve([]),
  ])
  return {
    exists: true,
    ...buildOrgView(cfg, readHolds(holdsRoot()), Array.isArray(live) ? live : null, Array.isArray(mesh) ? mesh : null),
    // The Wall's org setup (#1420): who is in the chart, and for the owner
    // what may be added.
    setup: readOrgSetup(cfg),
    canEdit: owner,
    ...(owner ? { choices: orgChoices(cfg) } : {}),
  }
}

/** One change to the org chart from the Wall's setup page (#1420): checked
 *  against the whole chart, then written with a backup, and the daemon
 *  reloads it. Owner only. */
function editOrgChart(body: any, owner: boolean) {
  if (!owner) throw Object.assign(new Error("Only the owner can change the org chart."), { status: 403 })
  const { summary, backupPath } = mutateAgentxConfig((cfg) => applyOrgEdit(cfg, body))
  return { summary, backupPath }
}

/** Pause or resume one agent from the Org view. An agent that waits for
 *  approval is decided in Approvals, not here. */
function setOrgHold(body: any) {
  const id = String(body?.agent || "").trim()
  const cfg = readConfigRaw()
  if (!cfg?.agents?.[id]) throw new Error(`Unknown agent "${id}".`)
  const hold = readHolds(holdsRoot())[id]
  if (hold?.kind === "approval") throw new Error(`"${id}" waits for your approval in Approvals.`)
  if (body?.paused) {
    holdAgent(holdsRoot(), id, "paused", "the owner")
    return { summary: `${id} paused: it starts no run until you resume it` }
  }
  releaseAgent(holdsRoot(), id, "paused")
  return { summary: `${id} resumed` }
}

/**
 * A secret field in agentx.json, as the state endpoint may show it: a
 * `${NAME}` reference passes through; anything else is a value typed into
 * the file, so only `{ literal: true }` leaves the daemon. Empty is "".
 * The name pattern matches the daemon's own expansion (`expandEnvVars`), so
 * a lowercase `${name}` is still a reference, not a literal.
 */
export type SecretRef = string | { literal: true }
export function secretRef(v: unknown): SecretRef {
  if (v === undefined || v === null || v === "") return ""
  return typeof v === "string" && /^\$\{\w+\}$/.test(v) ? v : { literal: true }
}

/** What the phone's agent form reads (#2144 PR 2): the saved agents' form
 *  fields, which agent the Slack and Discord bots answer as, the org
 *  chart's members (their roles) and each hold (paused, waiting). No integrations, tokens or channel refs. */
export function agentFormState() {
  const cfg = readConfigRaw()
  if (!cfg) return { exists: false, agents: [], slack: { agentBinding: "" }, discord: { agentBinding: "" }, members: [], holds: {} }
  const agents = Object.entries(cfg.agents || {}).map(([id, a]: [string, any]) => ({
    id, name: a.name, tier: a.tier, model: a.model, mentions: a.mentions || [], workspace: a.workspace,
    access: a.access || "private", systemPrompt: a.systemPrompt || "",
  }))
  return {
    exists: true, agents,
    slack: { agentBinding: cfg.channels?.slack?.agentBinding || "" },
    discord: { agentBinding: cfg.channels?.discord?.agentBinding || "" },
    members: readOrgSetup(cfg).members,
    // Where a workspace resolves, under the field (as GET /api/admin/state).
    folders: { base: process.cwd(), home: process.env.HOME || "" },
    // Paused or waiting for approval, per agent: Pause or Resume in its menu.
    holds: Object.fromEntries(Object.entries(readHolds(holdsRoot())).map(([id, h]) => [id, h.kind === "approval" ? "waiting" : h.kind])),
  }
}

/** Removes the empty folders a refused create made, from the workspace up
 *  to `first` (the first one mkdir made). A folder someone wrote in
 *  meanwhile is not empty: it stays, and so do its parents. */
export function removeMadeFolders(leaf: string, first: string): void {
  let dir = resolve(leaf)
  const stop = resolve(first)
  if (dir !== stop && !dir.startsWith(stop + sep)) return
  for (;;) {
    try { rmdirSync(dir) } catch (rmErr) { void rmErr; return }
    if (dir === stop) return
    dir = dirname(dir)
  }
}

function getAdminState() {
  const cfg = readConfigRaw()
  if (!cfg) return { exists: false }
  const agents = Object.entries(cfg.agents || {}).map(([id, a]: [string, any]) => ({
    id,
    name: a.name,
    tier: a.tier,
    model: a.model,
    mentions: a.mentions || [],
    workspace: a.workspace,
    access: a.access || "private",
    // Edit-form fields — cheap to include, saves a second round-trip.
    systemPrompt: a.systemPrompt || "",
    maxConcurrent: a.maxConcurrent ?? 1,
    maxExecutionMinutes: a.maxExecutionMinutes ?? 20,
    permissionMode: a.permissionMode || "default",
    // Bulk wiki absorb for this agent (#850); on unless set to false.
    wikiAbsorb: a.wiki?.absorb?.enabled !== false,
    // Per-agent integrations registry. Each entry: { kind, label, credentials, metadata, enabled }.
    // Credentials carry env-var REFS (uppercase identifier) — not values.
    // The integration list endpoint also resolves env-set status server-side
    // so the UI can render ✓/✗ without leaking secrets.
    integrations: (Array.isArray(a.integrations) ? a.integrations : []).map((i: any) => {
      // A value typed into the file instead of a ref never leaves the
      // daemon: only its "literal" status does (#2420).
      const creds: Record<string, string> = {}
      const credStatus: Record<string, "set" | "unset" | "literal"> = {}
      for (const [k, v] of Object.entries(i.credentials || {})) {
        if (typeof v === "string" && /^[A-Z][A-Z0-9_]*$/.test(v)) {
          creds[k] = v
          credStatus[k] = process.env[v] ? "set" : "unset"
        } else if (typeof v === "string") {
          credStatus[k] = "literal"
        }
      }
      return {
        kind: i.kind,
        label: i.label,
        enabled: i.enabled !== false,
        credentials: creds,
        credStatus,
        metadata: i.metadata || {},
        // Outside-API sign-in (#1696): connected, expiry, missing scopes.
        // Token-free by construction (integrationStatus never returns one).
        ...(() => {
          const spec = providerFor(i.kind)
          if (!spec) return {}
          const st = integrationStatus(id, i, spec)
          return { oauth: { title: spec.title, connected: st.connected, store: st.store, expiresAt: st.expiresAt, refreshes: st.refreshes, missingScopes: st.missingScopes, problems: st.problems } }
        })(),
      }
    }),
  }))
  const telegramAccounts = cfg.channels?.telegram?.accounts || {}
  const telegram = {
    enabled: !!cfg.channels?.telegram?.enabled,
    accounts: Object.entries(telegramAccounts).map(([id, acc]: [string, any]) => ({
      id,
      botUsername: acc.botUsername || "",
      agentBinding: acc.agentBinding || "",
      botTokenRef: secretRef(acc.token),
      // Who may write (#2487 C1); unset: the shared list below applies.
      ...(Array.isArray(acc.allowFrom) ? { allowFrom: acc.allowFrom } : {}),
    })),
    policyAllowFrom: Array.isArray(cfg.channels?.telegram?.policy?.allowFrom) ? cfg.channels.telegram.policy.allowFrom : [],
  }
  const slack = {
    enabled: !!cfg.channels?.slack?.enabled,
    botTokenRef: secretRef(cfg.channels?.slack?.botToken),
    appTokenRef: secretRef(cfg.channels?.slack?.appToken),
    agentBinding: cfg.channels?.slack?.agentBinding || "",
    allowFrom: Array.isArray(cfg.channels?.slack?.allowFrom) ? cfg.channels.slack.allowFrom : [],
    channels: Array.isArray(cfg.channels?.slack?.channels) ? cfg.channels.slack.channels : [],
  }
  const discord = {
    enabled: !!cfg.channels?.discord?.enabled,
    tokenRef: secretRef(cfg.channels?.discord?.token),
    agentBinding: cfg.channels?.discord?.agentBinding || "",
  }
  const gitlab = {
    enabled: !!cfg.channels?.gitlab?.enabled,
    host: cfg.channels?.gitlab?.host || "",
    webhookPort: cfg.channels?.gitlab?.webhookPort || 18810,
    tokenRef: secretRef(cfg.channels?.gitlab?.token),
    routeCount: Array.isArray(cfg.channels?.gitlab?.routes) ? cfg.channels.gitlab.routes.length : 0,
    agentMappingCount: Array.isArray(cfg.channels?.gitlab?.agentMappings) ? cfg.channels.gitlab.agentMappings.length : 0,
  }
  const email = {
    enabled: !!cfg.channels?.email?.enabled,
    // Addresses and servers only: the password is a ${VAR} reference or a
    // literal marker (secretRef), never the value.
    accounts: Object.entries(cfg.channels?.email?.accounts || {}).map(([id, a]: [string, any]) => ({
      id,
      agent: a?.agent || "",
      address: a?.address || "",
      imap: `${a?.imap?.host || ""}:${a?.imap?.port ?? 993}`,
      smtp: `${a?.smtp?.host || ""}:${a?.smtp?.port ?? 465}`,
      passwordRef: secretRef(a?.imap?.password),
      allowFrom: Array.isArray(a?.allowFrom) ? a.allowFrom : [],
      send: a?.send === "auto" ? "auto" : "approve",
    })),
  }
  const whatsapp = {
    enabled: !!cfg.channels?.whatsapp?.enabled,
    sessionDir: cfg.channels?.whatsapp?.sessionDir || ".agentx/whatsapp-sessions",
    routeCount: Array.isArray(cfg.channels?.whatsapp?.routes) ? cfg.channels.whatsapp.routes.length : 0,
  }
  // Until, verdict, goal-check lines and change log per job (#863).
  const extras = cronExtras(process.cwd(), cfg.crons)
  const crons = Object.entries(cfg.crons || {}).map(([id, c]: [string, any]) => ({
    id,
    schedule: c.schedule,
    agent: c.agent,
    // Its own model, when it names one (#1428): without it, the job follows
    // the agent's model, which Settings says before a model change saves.
    model: c.model || "",
    prompt: (c.prompt || "").slice(0, 200),
    enabled: c.enabled !== false,
    value: cronValueOf(c.value),
    kind: typeof c.command === "string" && c.command.trim() ? "command" : "agent",
    ...(typeof c.goal === "string" ? { goal: c.goal } : {}),
    ...extras[id],
  }))
  // Sensors with their last reading, and host jobs past their until (#863).
  const sensors = sensorsView(process.cwd(), (cfg as any).sensors)
  const hostJobs = expiredHostJobs((cfg as any).allowedHostJobs, Date.now())
  const webhooks = Array.isArray(cfg.webhooks) ? cfg.webhooks.map((w: any) => ({
    id: w.id,
    source: w.source,
    agentId: w.agentId,
    secretEnv: w.secretEnv || "",
    description: w.description || "",
    enabled: w.enabled !== false,
    // Trigger / defaultWorkflow routing — surfaced so the Webhooks tab
    // can render them inline without a second round-trip.
    triggers: (w.triggers && typeof w.triggers === "object") ? w.triggers : {},
    defaultWorkflow: w.defaultWorkflow || "",
  })) : []
  const mesh = {
    enabled: !!cfg.mesh?.enabled,
    discovery: cfg.mesh?.discovery || "static",
    peers: (cfg.mesh?.peers || []).map((p: any) => ({
      url: p.url,
      name: p.name,
      hasToken: !!p.token,
    })),
    healthCheck: {
      interval: cfg.mesh?.healthCheck?.interval ?? 60,
      timeout: cfg.mesh?.healthCheck?.timeout ?? 10,
    },
  }
  // Daemon URL — used by the admin UI to compose full webhook URLs for copy.
  const daemonUrl = cfg.dashboard?.daemonUrl || "http://localhost:18800"
  // Business layer — read straight off the config so the panel stays in
  // sync with `agentx business` CLI mutations.
  const businessCfg = (cfg.business || {}) as any
  const business = {
    enabled: !!businessCfg.enabled,
    timezone: businessCfg.timezone || "UTC",
    orgChart: businessCfg.orgChart || {},
    projects: Array.isArray(businessCfg.projects) ? businessCfg.projects : [],
    contactMap: Array.isArray(businessCfg.contactMap) ? businessCfg.contactMap : [],
    clients: businessCfg.clients && typeof businessCfg.clients === "object" ? businessCfg.clients : {},
  }
  // Notifications — destination + event toggles + long-task threshold.
  const notificationsCfg = (cfg.notifications || {}) as any
  const notifications = {
    longTaskThreshold: notificationsCfg.longTaskThreshold ?? 30,
    destination: notificationsCfg.destination || null,
    on: {
      taskComplete: notificationsCfg.on?.taskComplete !== false,
      taskError: notificationsCfg.on?.taskError !== false,
      taskQueued: !!notificationsCfg.on?.taskQueued,
    },
    local: localSettings(notificationsCfg.local),
    ntfy: ntfyStatus((cfg.channels as any)?.ntfy),
  }
  // Actions — load all registered actions for the Actions tab.
  let actions: Array<any> = []
  try {
    const items = readJsonDir(".agentx/actions")
    actions = items.filter((a: any) => a && typeof a === "object" && a.id).map((a: any) => ({
      id: a.id,
      title: a.title,
      kind: a.kind,
      description: a.description || "",
      inputs: Array.isArray(a.inputs) ? a.inputs : [],
      timeoutMs: a.timeoutMs ?? 30_000,
      // Surface the kind-specific summary fields the tab renders.
      command: a.kind === "shell" ? a.command : undefined,
      url: a.kind === "http" ? a.url : undefined,
      method: a.kind === "http" ? a.method : undefined,
    })).sort((a: any, b: any) => a.id.localeCompare(b.id))
  } catch { /* empty registry is fine */ }
  // Boards — list with column metadata so the admin tab can edit them.
  const boards = (Array.isArray(cfg.boards) ? cfg.boards : []).map((b: any) => ({
    id: b.id,
    name: b.name,
    source: b.source || { type: "gitlab", projects: [] },
    primaryToolLabel: b.primaryToolLabel || "",
    timeRangeDays: b.timeRangeDays ?? 30,
    closedWindowDays: b.closedWindowDays ?? 30,
    columns: Array.isArray(b.columns) ? b.columns : [],
  }))
  return { exists: true, agents, telegram, slack, discord, gitlab, whatsapp, email, whatsappTriage: whatsappTriageSettings(cfg), crons, sensors, hostJobs, webhooks, mesh, daemonUrl, nodeName: cfg.node?.name, business, boards, notifications, screen: screenSettings((cfg as any).screen), wikiNotes: wikiNotesSettings((cfg as any).wikiNotes), actions, wikiCurator: wikiCuratorSettings(cfg), hubLayout: resolveHubLayout((cfg as any).dashboard?.hub),
    // Where a new agent's workspace resolves (#2144): the daemon's folder and the home folder.
    folders: { base: process.cwd(), home: process.env.HOME || "" },
    computers: computerChoices(cfg) }
}

/** The machines the Add agent form offers (#2101 R6): this one first, then
 *  each `dashboard.daemons` entry with a token, the ones the dashboard's
 *  peer proxy (board-dashboard.ts findPeer) can send the create to. A mesh
 *  peer the dashboard holds no token for is left out: the proxy would
 *  refuse it. Names and addresses only, never the token. */
export function computerChoices(cfg: any): AgmComputer[] {
  const out: AgmComputer[] = [{ id: "", name: String(cfg?.node?.name || "This computer"), here: true }]
  const seen = new Set<string>()
  for (const d of Array.isArray(cfg?.dashboard?.daemons) ? cfg.dashboard.daemons : []) {
    const id = String(d?.url || "").trim().replace(/\/+$/, "")
    if (!id || seen.has(id) || !(d?.dashboardToken || d?.token)) continue
    seen.add(id)
    out.push({ id, name: String(d?.name || id) })
  }
  return out
}

// ========================================================================
// Mutations
// ========================================================================

function setAgentAccess(body: any) {
  const id = String(body?.id || "").trim()
  const access = body?.access === "public" ? "public" : "private"
  if (!id) throw new Error("Agent id is required.")
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.agents?.[id]) throw new Error(`Agent "${id}" not found.`)
    cfg.agents[id].access = access
    return `agent "${id}" is now ${access}`
  })
  return { summary }
}

function listTokens() {
  return new TokenStore().list().map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scopes: r.scopes,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
    lastUsedAt: r.lastUsedAt,
  }))
}

function createToken(body: any) {
  const name = String(body?.name || "").trim()
  const scopes = Array.isArray(body?.scopes) ? body.scopes.map(String) : []
  const expiresInDays = body?.expiresInDays ? Number(body.expiresInDays) : undefined
  const { token, record } = new TokenStore().create({ name, scopes, expiresInDays })
  // Return the secret in the body exactly once — the UI must surface it
  // immediately and then forget it (no re-display after refresh).
  return { summary: `created token "${name}"`, token, record }
}

function revokeToken(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Token id is required.")
  const rec = new TokenStore().revoke(id)
  if (!rec) throw new Error(`Token "${id}" not found.`)
  return { summary: `revoked token ${id} (${rec.name})` }
}

/**
 * Admin-only shortcut that sends a message to an agent and returns the full
 * reply. Used by the dashboard's "Test drive" chat modal so operators can
 * sanity-check a freshly configured agent before wiring a real channel.
 *
 * Routes through the daemon's /task endpoint (unchanged runtime semantics)
 * and labels the run with channel="test-drive" so it's obvious in the task
 * history / dashboard. A stable chatId lets the agent's session carry
 * context across follow-up messages within one modal sitting.
 */
async function testDriveAgent(body: any) {
  const id = String(body?.agent || body?.id || "").trim()
  const message = String(body?.message || "").trim()
  const chatId = String(body?.chatId || "").trim() || `admin-${Date.now()}`
  if (!id) throw new Error("Agent id is required.")
  if (!message) throw new Error("Message is required.")

  // Resolve the primary daemon URL from config. Fall back to the local default.
  let daemonUrl = "http://127.0.0.1:18800"
  let daemonToken: string | undefined
  try {
    const cfg = loadDaemonConfig()
    daemonUrl = cfg.dashboard.daemonUrl.replace(/\/+$/, "") || daemonUrl
    daemonToken = cfg.dashboard.token
  } catch { /* missing config shouldn't block test-drive */ }

  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (daemonToken) headers["Authorization"] = `Bearer ${daemonToken}`

  const r = await fetch(`${daemonUrl}/task`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      agent: id,
      message,
      context: { channel: "test-drive", sender: "admin", chatId },
    }),
  })
  const text = await r.text()
  let parsed: any
  try { parsed = JSON.parse(text) } catch { parsed = { content: text } }
  if (!r.ok) {
    throw new Error(parsed?.error || `daemon HTTP ${r.status}`)
  }
  return { chatId, response: parsed }
}

/** Where a new agent works (#2144): the folder the form names (`~/` is the
 *  home folder, a relative path is under the daemon's folder), or
 *  agents/<id>. `custom` says the owner picked it. */
export function agentWorkspace(raw: unknown, id: string, home = process.env.HOME || ""): { path: string; custom: boolean } {
  const s = typeof raw === "string" ? raw.trim() : ""
  if (!s) return { path: resolve(process.cwd(), "agents", id), custom: false }
  if (s.length > 500 || /[\0\r\n]/.test(s)) throw new Error("The workspace is a folder path on one line.")
  if ((s === "~" || s.startsWith("~/")) && !home) throw new Error("No home folder is known here: write the workspace as a full path.")
  return { path: s === "~" ? home : s.startsWith("~/") ? resolve(home, s.slice(2)) : resolve(process.cwd(), s), custom: true }
}

/** A new agent. With `reportsTo` (an `agent:` or `person:` ref) and `role`,
 *  "Add agent here" (#1678): the agent, its place in the org chart and its
 *  reports-to line are one write, so a refused line leaves nothing behind.
 *  With `role` alone (the Hub's Agents form, #2144) it joins the chart with
 *  that role and no line. The org part is the owner's, as on POST
 *  /api/admin/org/chart. `workspace` picks its folder (agentWorkspace), also
 *  the owner's only. */
// The longest instructions and their sentence come from the one agent form
// (src/agents/agent-form.ts), so the server and the forms say the same thing.
export { INSTRUCTIONS_MAX }
const INSTRUCTIONS_TOO_LONG = agmFieldProblem("instructions", "x".repeat(INSTRUCTIONS_MAX + 1))

/** Why an agent cannot work in `path`, or "" (#2144 C1): it is a file, or
 *  the nearest folder that exists above it cannot be written. Checked before
 *  any config write, so a refused path saves nothing. */
export function workspaceProblem(path: string): string {
  let at = path
  for (;;) {
    let st
    try { st = statSync(at) } catch { const up = dirname(at); if (up === at) return "The workspace folder cannot be made: no folder above it exists."; at = up; continue }
    if (!st.isDirectory()) return at === path ? "The workspace is a file, not a folder: " + path + "." : "The workspace cannot be made: " + at + " is a file."
    if (at === path) return ""
    try { accessSync(at, fsConstants.W_OK) } catch { return "The workspace cannot be made: AgentX cannot write in " + at + "." }
    return ""
  }
}

function addAgent(body: any, owner: boolean) {
  const id = String(body?.id || "").trim()
  const name = String(body?.name || "").trim()
  const tier = ["claude-code", "codex-cli", "opencode", "sdk", "orchestrator"].includes(body?.tier) ? body.tier : "claude-code"
  const mentions = normaliseMentions(body?.triggerWords)
  const model = body?.model ? String(body.model).trim() : undefined
  const personality = body?.personality ? String(body.personality).trim() : undefined
  if (personality && personality.length > INSTRUCTIONS_MAX) throw new Error(INSTRUCTIONS_TOO_LONG)
  const reportsTo = body?.reportsTo ? String(body.reportsTo).trim() : ""
  const role = typeof body?.role === "string" ? body.role.trim() : ""
  const bad = agmFieldProblem("id", id) || agmFieldProblem("name", name)
  if (bad) throw new Error(bad)
  if (mentions.length === 0) throw new Error("At least one trigger word is required.")
  if ((reportsTo || role) && !owner) throw Object.assign(new Error("Only the owner can change the org chart."), { status: 403 })
  // Any folder but agents/<id> is the owner's choice, as the org chart is.
  if (typeof body?.workspace === "string" && body.workspace.trim() && !owner) throw Object.assign(new Error("Only the owner can pick an agent's workspace."), { status: 403 })

  const { path: workspace, custom } = agentWorkspace(body?.workspace, id)
  // A folder the owner picked that exists already is theirs: nothing is written in it.
  const scaffold = !custom || !existsSync(workspace)
  const wsBad = workspaceProblem(workspace)
  if (wsBad) throw Object.assign(new Error(wsBad), { extra: { field: "workspace" } })
  // The folder is made before agentx.json changes (#2144 C1): if it cannot
  // be, the error goes back and nothing is saved.
  const made = scaffold && !existsSync(workspace)
  // The first folder mkdir made (the workspace or a parent): a rollback
  // removes up to it, so no empty parent stays behind (#2144 N1).
  let firstMade: string | undefined
  if (made) {
    try { firstMade = mkdirSync(workspace, { recursive: true }) } catch (e: any) {
      throw Object.assign(new Error("The workspace cannot be made: " + (e?.code || e?.message || e) + "."), { extra: { field: "workspace" } })
    }
  }
  let summary: string
  try {
    summary = mutateAgentxConfig((cfg) => {
      cfg.agents = cfg.agents || {}
      if (cfg.agents[id]) throw new Error(`Agent "${id}" already exists.`)
      const block: any = {
        name, workspace, tier, mentions, maxConcurrent: 2, permissionMode: "default",
      }
      if (model) block.model = model
      if (personality) block.systemPrompt = personality
      cfg.agents[id] = block
      if (!reportsTo && !role) return `added agent "${id}"`
      if (!reportsTo) return `added agent "${id}": ${applyOrgEdit(cfg, { op: "add-member", member: `agent:${id}`, role })}`
      applyOrgEdit(cfg, { op: "add-member", member: `agent:${id}`, role: body?.role })
      return `added agent "${id}": ${applyOrgEdit(cfg, { op: "add-relation", from: `agent:${id}`, type: "reports-to", to: reportsTo })}`
      }).summary
  } catch (e) {
    // A refused save (the id is taken, a bad org line) leaves no empty folder behind.
    if (made) removeMadeFolders(workspace, firstMade ?? workspace)
    throw e
  }
  // The agent's CLAUDE.md, in a folder AgentX made or chose (agents/<id>).
  const claudeMd = resolve(workspace, "CLAUDE.md")
  if (scaffold && !existsSync(claudeMd)) {
    try { writeFileSync(claudeMd, `# ${name}\n\n${personality || "You are " + name + "."}\n`) } catch (e: any) {
      return { summary, warning: "Saved, but its CLAUDE.md could not be written: " + (e?.code || e?.message || e) + "." }
    }
  }
  return { summary }
}

function editAgent(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Agent id is required.")
  const patch = body?.patch || {}
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.agents?.[id]) throw new Error(`Agent "${id}" not found.`)
    const a = cfg.agents[id]
    // Whitelist every field the admin UI is allowed to change. Anything outside
    // this list requires the raw JSON editor — keeps the simple form from
    // silently nuking nested config shapes.
    if (typeof patch.name === "string" && patch.name.trim()) a.name = patch.name.trim()
    if (typeof patch.model === "string") a.model = patch.model.trim() || undefined
    if (typeof patch.tier === "string" && ["claude-code", "codex-cli", "opencode", "sdk", "orchestrator"].includes(patch.tier)) {
      // An engine switch drops a saved model the new engine cannot run
      // (#2101 B1), unless this same save picks the model too.
      if (patch.tier !== a.tier && typeof patch.model !== "string") a.model = modelAfterSwitch(a.model, patch.tier)
      a.tier = patch.tier
    }
    if (typeof patch.systemPrompt === "string") {
      // Instructions saved longer before the limit stay as they are until changed.
      if (patch.systemPrompt.trim() !== (a.systemPrompt || "") && patch.systemPrompt.trim().length > INSTRUCTIONS_MAX) throw new Error(INSTRUCTIONS_TOO_LONG)
      a.systemPrompt = patch.systemPrompt.trim() || undefined
    }
    if (Array.isArray(patch.mentions)) {
      a.mentions = patch.mentions.map((m: any) => String(m).trim()).filter(Boolean)
    } else if (typeof patch.triggerWords === "string") {
      a.mentions = normaliseMentions(patch.triggerWords)
    }
    if (typeof patch.maxConcurrent === "number" && patch.maxConcurrent >= 1) a.maxConcurrent = patch.maxConcurrent
    if (typeof patch.maxExecutionMinutes === "number" && patch.maxExecutionMinutes >= 1 && patch.maxExecutionMinutes <= 240) {
      a.maxExecutionMinutes = patch.maxExecutionMinutes
    }
    if (typeof patch.permissionMode === "string") a.permissionMode = patch.permissionMode
    if (patch.access === "public" || patch.access === "private") a.access = patch.access
    if (typeof patch.wikiAbsorb === "boolean") setWikiAbsorb(a, patch.wikiAbsorb)
    return `updated agent "${id}"`
  })
  return { summary }
}

/** The runs in flight on this machine's daemon, by agent id (GET
 *  /daemon/restart). Null when the daemon does not answer: then nothing runs
 *  that a restart could cut. */
export type RunningOf = () => Promise<Record<string, number> | null>
async function runningByAgent(): Promise<Record<string, number> | null> {
  try {
    const d = await proxyDaemonJson("/daemon/restart")
    const out: Record<string, number> = {}
    for (const r of (Array.isArray(d?.running) ? d.running : [])) if (r?.agentId) out[r.agentId] = (out[r.agentId] || 0) + 1
    return out
  } catch (e) {
    void e // the daemon is down or restarting: no task of it is running
    return null
  }
}
let runningOf: RunningOf = runningByAgent
/** Tests swap the daemon's running list. */
export function setRunningOfForTest(fn: RunningOf | null): void { runningOf = fn || runningByAgent }

/** Removes an agent from agentx.json (#2144). With tasks running it is
 *  refused with 409 and `running`, unless `force`; the tasks end at the next
 *  restart. Its workspace folder is never touched (C4). */
async function deleteAgent(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Agent id is required.")
  if (body?.force !== true) {
    const n = (await runningOf())?.[id] || 0
    if (n > 0) throw Object.assign(new Error(`@${id} has ${n} ${n === 1 ? "task" : "tasks"} running.`), { status: 409, extra: { running: n } })
  }
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.agents || !cfg.agents[id]) throw new Error(`Agent "${id}" not found.`)
    // Out of the org chart first, with its lines and departments (#2144), so
    // the same id can be created again with a role. A project manager is
    // refused with org-edit's sentence, and nothing is removed.
    const chart = cfg.business?.orgChart && Object.prototype.hasOwnProperty.call(cfg.business.orgChart, id)
      ? applyOrgEdit(cfg, { op: "remove-member", member: `agent:${id}` }) : ""
    delete cfg.agents[id]
    // Also clear any channel bindings pointing at this agent.
    if (cfg.channels?.telegram?.accounts) {
      for (const k of Object.keys(cfg.channels.telegram.accounts)) {
        if (cfg.channels.telegram.accounts[k]?.agentBinding === id) {
          cfg.channels.telegram.accounts[k].agentBinding = ""
        }
      }
    }
    for (const ch of ["slack", "discord"]) {
      if (cfg.channels?.[ch]?.agentBinding === id) cfg.channels[ch].agentBinding = ""
    }
    return `removed agent "${id}"` + (chart ? `; ${chart}` : "")
  })
  return { summary }
}

/** A bot username as typed, saved without spaces or a leading "@" (#2667). */
/** Add or edit a Telegram account from Settings (#2487 C1): the pasted
 *  token goes to .env (secrets-env.ts), "Who may write" to allowFrom,
 *  and the answer says whether it is live or waits for a restart. The
 *  logic is in telegram-settings.ts. */
function telegramSaveDeps(): TelegramSaveDeps {
  return {
    readConfig: readConfigRaw,
    mutate: async (fn) => {
      let summary = ""
      const r = await applyConfigMutation((cfg) => { summary = fn(cfg) }, { reload: false })
      if (!r.success) throw new SettingsError(r.error?.replace(/^Mutator threw: /, "") || "Could not save agentx.json.")
      return { summary }
    },
    writeSecret: async (name, value, replace) => {
      try {
        writeEnvSecret({ name, value, replace }, { envPath: resolve(process.cwd(), ".env"), referenced: referencedEnvNames(readConfigRaw()) })
      } catch (e) {
        if (e instanceof EnvSecretError) throw new SettingsError(e.message, e.status)
        throw new SettingsError("Could not write the token to .env.")
      }
    },
    envHas: (name) => !!readDotenv(resolve(process.cwd(), ".env"))[name],
    reload: reloadLocalDaemon,
  }
}

/** A voice or decisions save, forwarded to the daemon, which checks and
 *  writes agentx.json. Its refusal ("The region must be …") reaches the page as
 *  the daemon wrote it, with its status. */
async function saveViaDaemon(path: string, body: any): Promise<any> {
  const { url, headers } = daemonTarget()
  const r = await fetch(url + path, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body || {}) })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(typeof data?.error === "string" ? data.error : `The daemon refused the save (${r.status}).`), { status: r.status })
  return data
}

/** Settings › Voice saves the Qwen Live key (#2796) as a Telegram token is
 *  saved: to .env, never echoed. */
const voiceKeyDeps = (): ProviderKeyDeps => secretDeps()

/** `names`: keys agentx.json uses by name rather than as `${NAME}`, which
 *  Replace may change too. */
function secretDeps(names: readonly string[] = []): ProviderKeyDeps {
  return {
    readConfig: readConfigRaw,
    has: (name) => !!readDotenv(resolve(process.cwd(), ".env"))[name] || !!process.env[name],
    mutate: async (fn) => {
      const r = await applyConfigMutation(fn, { reload: false })
      if (!r.success) throw new LiveKeyError(r.error?.replace(/^Mutator threw: /, "") || "Could not save agentx.json.")
    },
    writeSecret: (name, value, replace) => {
      try {
        return writeEnvSecret({ name, value, replace }, { envPath: resolve(process.cwd(), ".env"), referenced: new Set([...referencedEnvNames(readConfigRaw()), ...names]) }).replaced
      } catch (e) {
        if (e instanceof EnvSecretError) throw new LiveKeyError(e.message, e.status)
        throw new LiveKeyError("Could not write the key to .env.", 500)
      }
    },
    reload: reloadLocalDaemon,
  }
}

function addTelegramAccount(body: any) {
  return saveTelegramAccount(body, false, telegramSaveDeps())
}

function editTelegramAccount(body: any) {
  return saveTelegramAccount(body, true, telegramSaveDeps())
}

/** The senders a bot refused lately, for "Who may write" (#2487 C1).
 *  The owner's only: ids and names of people who wrote to the bot. */
async function telegramBlocked(req: IncomingMessage, owner: boolean) {
  if (!owner) throw Object.assign(new Error("Only the owner can see who wrote to a bot."), { status: 403 })
  const account = new URL(req.url || "/", "http://x").searchParams.get("account") || ""
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(account)) throw new Error("Give the account.")
  return proxyDaemonJson(`/channels/telegram/blocked?account=${encodeURIComponent(account)}`)
}

/**
 * Forward a GET to the daemon and return its JSON body. Used for state
 * that lives in the daemon process (WhatsApp QR/connection, etc.) since the
 * board server is a separate process with separate memory.
 */
async function proxyDaemonJson(pathOnDaemon: string): Promise<any> {
  const { url, headers } = daemonTarget()
  const r = await fetch(url + pathOnDaemon, { headers })
  const text = await r.text()
  if (!r.ok) throw new Error(`daemon ${r.status}: ${text.slice(0, 200)}`)
  try { return JSON.parse(text) } catch { return { raw: text } }
}

/** POST variant — forwards a JSON body to a daemon endpoint and returns
 *  the parsed JSON. Used to reach daemon-process-owned operations like
 *  WhatsApp ingest from the dashboard process. */
async function proxyDaemonPostJson(pathOnDaemon: string, body: any): Promise<any> {
  const { url, headers } = daemonTarget()
  const r = await fetch(url + pathOnDaemon, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`daemon ${r.status}: ${text.slice(0, 200)}`)
  try { return JSON.parse(text) } catch { return { raw: text } }
}

/**
 * Proxy a non-JSON response (SVG, binary) from the daemon straight through.
 */
async function proxyDaemonSvg(res: ServerResponse, pathOnDaemon: string): Promise<void> {
  try {
    const { url, headers } = daemonTarget()
    const r = await fetch(url + pathOnDaemon, { headers })
    const body = await r.text()
    res.writeHead(r.status, {
      "Content-Type": r.headers.get("content-type") || "image/svg+xml",
      "Cache-Control": "no-store",
    })
    res.end(body)
  } catch (e: any) {
    res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" })
    res.end("daemon unreachable: " + (e?.message || "unknown"))
  }
}

function daemonTarget(): { url: string; headers: Record<string, string> } {
  let url = "http://127.0.0.1:18800"
  const headers: Record<string, string> = {}
  try {
    const cfg = loadDaemonConfig()
    url = cfg.dashboard.daemonUrl?.replace(/\/+$/, "") || url
    if (cfg.dashboard.token) headers["Authorization"] = `Bearer ${cfg.dashboard.token}`
  } catch { /* */ }
  return { url, headers }
}

// --- per-agent file operations ---------------------------------------------

function workspaceFor(agentId: string): string {
  const cfg = readConfigRaw()
  const def = cfg?.agents?.[agentId]
  if (!def) throw new Error(`Unknown agent "${agentId}".`)
  if (!def.workspace) throw new Error(`Agent "${agentId}" has no workspace configured.`)
  return def.workspace
}

function queryParam(req: IncomingMessage, name: string): string {
  try {
    const url = new URL(req.url || "/", "http://localhost")
    return url.searchParams.get(name) || ""
  } catch { return "" }
}

function listFilesForAgent(req: IncomingMessage) {
  const agentId = queryParam(req, "agent").trim()
  if (!agentId) throw new Error("agent= query param is required.")
  const overview = listAgentFiles(workspaceFor(agentId))
  return { agentId, ...overview }
}

function readFileForAgent(req: IncomingMessage) {
  const agentId = queryParam(req, "agent").trim()
  const path = queryParam(req, "path").trim()
  if (!agentId || !path) throw new Error("agent= and path= query params are required.")
  return readAgentFile(workspaceFor(agentId), path)
}

function writeFileForAgent(body: any) {
  const agentId = String(body?.agent || "").trim()
  const path = String(body?.path || "").trim()
  const content = typeof body?.content === "string" ? body.content : ""
  if (!agentId || !path) throw new Error("agent and path are required.")
  const r = writeAgentFile(workspaceFor(agentId), path, content)
  return { summary: `saved ${path} (${r.bytes} bytes)`, ...r }
}

function addSkillForAgent(body: any) {
  const agentId = String(body?.agent || "").trim()
  const slug = String(body?.slug || "").trim()
  const title = body?.title ? String(body.title) : undefined
  const content = body?.content ? String(body.content) : undefined
  if (!agentId) throw new Error("agent is required.")
  const r = createAgentSkill(workspaceFor(agentId), slug, { title, content })
  return { summary: `added skill "${slug}"`, ...r }
}

function removeSkillForAgent(body: any) {
  const agentId = String(body?.agent || "").trim()
  const slug = String(body?.slug || "").trim()
  if (!agentId || !slug) throw new Error("agent and slug are required.")
  const r = deleteAgentSkill(workspaceFor(agentId), slug)
  return { summary: `removed skill "${slug}"`, ...r }
}

// --- Per-agent integration registry (agents[].integrations) ---
//
// Mirrors the dashboard's Integrations tab. Keeps secrets out of the JSON —
// only env-var refs and non-secret metadata are persisted. The CLI
// (`agentx agent integrations`) and this admin panel converge on the same
// mutator path through mutateAgentxConfig.

function addIntegration(body: any) {
  const agentId = String(body?.agentId || "").trim()
  const kind = String(body?.kind || "").trim()
  const label = String(body?.label || "").trim()
  if (!agentId) throw new Error("agentId is required")
  if (!kind) throw new Error("kind is required")
  if (!label) throw new Error("label is required")
  const credentials: Record<string, string> = {}
  const c = (body?.credentials || {}) as Record<string, unknown>
  for (const k of ["tokenEnv", "privateAppTokenEnv", "apiKeyEnv", "refreshTokenEnv", "clientIdEnv", "clientSecretEnv"]) {
    const v = c[k]
    if (typeof v === "string" && v.trim()) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(v.trim())) {
        throw new Error(`${k} must be uppercase identifier (got "${v}")`)
      }
      credentials[k] = v.trim()
    }
  }
  if (c.auth === "keyring") credentials.auth = "keyring"
  if (typeof c.sessionDir === "string" && c.sessionDir.trim()) credentials.sessionDir = c.sessionDir.trim()
  if (Object.keys(credentials).length === 0) throw new Error("at least one credential field required")
  const metadata: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries((body?.metadata || {}) as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") metadata[k] = v
  }
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.agents?.[agentId]) throw new Error(`Unknown agent "${agentId}"`)
    cfg.agents[agentId].integrations = Array.isArray(cfg.agents[agentId].integrations)
      ? cfg.agents[agentId].integrations
      : []
    if (cfg.agents[agentId].integrations.find((i: any) => i.kind === kind && i.label === label)) {
      throw new Error(`integration (${kind}, ${label}) already exists on ${agentId}`)
    }
    cfg.agents[agentId].integrations.push({ kind, label, credentials, metadata, enabled: true })
    return `added ${kind} integration "${label}" to ${agentId}`
  })
  return { summary }
}

function removeIntegration(body: any) {
  const agentId = String(body?.agentId || "").trim()
  const kind = String(body?.kind || "").trim()
  const label = String(body?.label || "").trim()
  if (!agentId) throw new Error("agentId is required")
  if (!kind || !label) throw new Error("kind and label are required")
  const { summary } = mutateAgentxConfig((cfg) => {
    const a = cfg.agents?.[agentId]
    if (!a) throw new Error(`Unknown agent "${agentId}"`)
    const list = (a.integrations as any[] | undefined) || []
    const idx = list.findIndex((i: any) => i.kind === kind && i.label === label)
    if (idx === -1) throw new Error(`integration (${kind}, ${label}) not found on ${agentId}`)
    list.splice(idx, 1)
    return `removed ${kind} integration "${label}" from ${agentId}`
  })
  return { summary }
}

function editIntegration(body: any) {
  const agentId = String(body?.agentId || "").trim()
  const kind = String(body?.kind || "").trim()
  const label = String(body?.label || "").trim()
  if (!agentId) throw new Error("agentId is required")
  if (!kind || !label) throw new Error("kind and label are required")
  const patch = body?.patch || {}
  const { summary } = mutateAgentxConfig((cfg) => {
    const a = cfg.agents?.[agentId]
    if (!a) throw new Error(`Unknown agent "${agentId}"`)
    const list = (a.integrations as any[] | undefined) || []
    const i = list.find((x: any) => x.kind === kind && x.label === label)
    if (!i) throw new Error(`integration (${kind}, ${label}) not found on ${agentId}`)
    if (typeof patch.enabled === "boolean") i.enabled = patch.enabled
    if (patch.metadata && typeof patch.metadata === "object") {
      i.metadata = { ...(i.metadata || {}), ...patch.metadata }
    }
    return `updated integration (${kind}, ${label}) on ${agentId}`
  })
  return { summary }
}

const WEBHOOK_SOURCES = ["gitlab", "github", "sentry", "stripe", "vercel", "odoo", "hubspot", "discord", "slack", "custom"] as const

function addWebhook(body: any) {
  const id = String(body?.id || "").trim()
  const source = String(body?.source || "").trim()
  const agentId = String(body?.agentId || "").trim()
  const secretEnv = String(body?.secretEnv || "").trim()
  const description = String(body?.description || "").trim()
  const node = String(body?.node || "").trim()
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error("Webhook id must be lowercase (letters, digits, -, _).")
  if (!WEBHOOK_SOURCES.includes(source as any)) throw new Error(`Unknown source: ${source}`)
  if (!agentId) throw new Error("Pick an agent to bind the webhook to.")
  const { summary } = mutateAgentxConfig((cfg) => {
    // Mesh-routed entries point at an agent on a remote peer; the local
    // daemon doesn't need to know about that agent. We still validate the
    // peer exists in mesh.peers so a typo doesn't silently 404 forever.
    if (node) {
      const peers = cfg.mesh?.peers || []
      if (!peers.find((p: any) => p.name === node)) {
        throw new Error(`Mesh peer "${node}" not found in mesh.peers. Add the peer first or remove the node field.`)
      }
    } else if (!cfg.agents?.[agentId]) {
      throw new Error(`Unknown agent "${agentId}". Add it locally, or set --node <peer> to forward to a mesh peer.`)
    }
    cfg.webhooks = Array.isArray(cfg.webhooks) ? cfg.webhooks : []
    if (cfg.webhooks.find((w: any) => w.id === id)) throw new Error(`Webhook "${id}" already exists.`)
    const entry: any = { id, source, agentId, enabled: true }
    if (secretEnv) entry.secretEnv = secretEnv
    if (description) entry.description = description
    if (node) entry.node = node
    cfg.webhooks.push(entry)
    return `added webhook "${id}" (${source} → ${agentId}${node ? ` @ ${node}` : ""})`
  })
  return { summary }
}

function editWebhook(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Webhook id is required.")
  const patch = body?.patch || {}
  const { summary } = mutateAgentxConfig((cfg) => {
    const w = (cfg.webhooks || []).find((x: any) => x.id === id)
    if (!w) throw new Error(`Webhook "${id}" not found.`)
    if (typeof patch.source === "string" && WEBHOOK_SOURCES.includes(patch.source as any)) w.source = patch.source
    if (typeof patch.agentId === "string" && patch.agentId.trim()) {
      if (!cfg.agents?.[patch.agentId]) throw new Error(`Unknown agent "${patch.agentId}".`)
      w.agentId = patch.agentId.trim()
    }
    if (typeof patch.secretEnv === "string") w.secretEnv = patch.secretEnv.trim() || undefined
    if (typeof patch.description === "string") w.description = patch.description.trim() || undefined
    if (typeof patch.enabled === "boolean") w.enabled = patch.enabled
    return `updated webhook "${id}"`
  })
  return { summary }
}

function addMeshPeer(body: any) {
  const url = String(body?.url || "").trim().replace(/\/+$/, "")
  const name = String(body?.name || "").trim()
  const token = String(body?.token || "").trim() || undefined
  if (!url || !/^https?:\/\//.test(url)) throw new Error("Peer URL must start with http:// or https://")
  if (!name) throw new Error("Peer name is required.")
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.mesh = cfg.mesh || { enabled: true, peers: [], discovery: "static", healthCheck: { interval: 60, timeout: 10 } }
    cfg.mesh.enabled = true
    cfg.mesh.peers = Array.isArray(cfg.mesh.peers) ? cfg.mesh.peers : []
    if (cfg.mesh.peers.find((p: any) => p.url === url)) throw new Error(`Peer at ${url} already registered.`)
    const entry: any = { url, name }
    if (token) entry.token = token
    cfg.mesh.peers.push(entry)
    return `added mesh peer "${name}"`
  })
  return { summary }
}

function deleteMeshPeer(body: any) {
  const url = String(body?.url || "").trim().replace(/\/+$/, "")
  if (!url) throw new Error("Peer URL is required.")
  const { summary } = mutateAgentxConfig((cfg) => {
    const before = (cfg.mesh?.peers || []).length
    cfg.mesh = cfg.mesh || { enabled: false, peers: [], discovery: "static", healthCheck: { interval: 60, timeout: 10 } }
    cfg.mesh.peers = (cfg.mesh.peers || []).filter((p: any) => p.url.replace(/\/+$/, "") !== url)
    if (cfg.mesh.peers.length === before) throw new Error(`Peer at ${url} not found.`)
    return `removed mesh peer ${url}`
  })
  return { summary }
}

function toggleMesh(body: any) {
  const enabled = !!body?.enabled
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.mesh = cfg.mesh || { enabled, peers: [], discovery: "static", healthCheck: { interval: 60, timeout: 10 } }
    cfg.mesh.enabled = enabled
    return `mesh ${enabled ? "enabled" : "disabled"}`
  })
  return { summary }
}

function deleteWebhook(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Webhook id is required.")
  const { summary } = mutateAgentxConfig((cfg) => {
    const before = (cfg.webhooks || []).length
    cfg.webhooks = (cfg.webhooks || []).filter((w: any) => w.id !== id)
    if (cfg.webhooks.length === before) throw new Error(`Webhook "${id}" not found.`)
    return `removed webhook "${id}"`
  })
  return { summary }
}

/** This machine has one Slack bot and one Discord bot (#2144). Binding it to
 *  `to` while it answers as another agent that still exists takes it away
 *  from that agent: refused unless the caller says so (`moveBot: true`). */
function botMoveCheck(cfg: any, ch: "slack" | "discord", label: string, to: string, move: boolean): void {
  const now = String(cfg.channels?.[ch]?.agentBinding || "")
  if (!to || !now || now === to || !cfg.agents?.[now] || move) return
  throw Object.assign(new Error(`${label}'s bot answers as @${now} now. Confirm to move it to @${to}: @${now} then stops answering on ${label}.`), { status: 409 })
}

function configureSlack(body: any) {
  const botTokenEnv = String(body?.botTokenEnv || "").trim()
  const appTokenEnv = String(body?.appTokenEnv || "").trim()
  const agentBinding = String(body?.agentBinding || "").trim()
  if (!botTokenEnv) throw new Error("Bot token env-var name is required (e.g. SLACK_BOT_TOKEN).")
  if (!appTokenEnv) throw new Error("App-level token env-var name is required (e.g. SLACK_APP_TOKEN).")
  // Who may write and Channels (#2118 PR 2): left out of the body, they stay as they are.
  const allow = body?.allowFrom === undefined ? null : parseSlackIds(body.allowFrom, "people")
  const only = body?.channels === undefined ? null : parseSlackIds(body.channels, "channels")
  const bad = allow?.error ?? only?.error
  if (bad) throw new Error(bad)
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.slack = cfg.channels.slack || { enabled: false }
    botMoveCheck(cfg, "slack", "Slack", agentBinding, body?.moveBot === true)
    cfg.channels.slack.enabled = true
    cfg.channels.slack.botToken = "${" + botTokenEnv + "}"
    cfg.channels.slack.appToken = "${" + appTokenEnv + "}"
    if (agentBinding) {
      if (!cfg.agents?.[agentBinding]) throw new Error(`Unknown agent "${agentBinding}".`)
      cfg.channels.slack.agentBinding = agentBinding
    }
    if (allow) cfg.channels.slack.allowFrom = allow.ids
    if (only) cfg.channels.slack.channels = only.ids
    return "configured slack connector"
  })
  return { summary, hint: `Add ${botTokenEnv}=xoxb-… and ${appTokenEnv}=xapp-… to your .env.` }
}

function toggleSlack(body: any) {
  const enabled = !!body?.enabled
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.slack = cfg.channels.slack || { enabled: false }
    cfg.channels.slack.enabled = enabled
    return `slack ${enabled ? "enabled" : "disabled"}`
  })
  return { summary }
}

/** Settings › Channels › Email (#1287): add or replace one account. The
 *  password is never sent here: only the name of its .env variable. */
function addEmailAccount(body: any) {
  const id = String(body?.id || "").trim()
  const agent = String(body?.agent || "").trim()
  const address = String(body?.address || "").trim().toLowerCase()
  const imapHost = String(body?.imapHost || "").trim()
  const smtpHost = String(body?.smtpHost || imapHost).trim()
  const imapPort = Number(body?.imapPort || 993)
  const smtpPort = Number(body?.smtpPort || 465)
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error("Account id: letters, numbers, - and _ (e.g. support).")
  if (!/^\S+@\S+\.\S+$/.test(address)) throw new Error("Enter the address customers write to.")
  if (!imapHost) throw new Error("Enter the IMAP server (imap.gmail.com for Gmail).")
  if (!Number.isInteger(imapPort) || !Number.isInteger(smtpPort)) throw new Error("Ports must be numbers.")
  const passwordEnv = String(body?.passwordEnv || "").trim() || passwordEnvFor(id)
  if (!/^[A-Z_][A-Z0-9_]*$/.test(passwordEnv)) throw new Error("Password variable: capital letters, numbers and _ (e.g. EMAIL_SUPPORT_PASSWORD).")
  const allowFrom = String(body?.allowFrom ?? "*").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.agents?.[agent]) throw new Error(`Unknown agent "${agent}".`)
    cfg.channels = cfg.channels || {}
    cfg.channels.email = cfg.channels.email || { enabled: false, accounts: {} }
    cfg.channels.email.enabled = true
    cfg.channels.email.accounts = cfg.channels.email.accounts || {}
    cfg.channels.email.accounts[id] = emailAccountBlock({
      agent, address, imapHost, imapPort, smtpHost, smtpPort,
      user: String(body?.user || "").trim() || undefined,
      passwordEnv, allowFrom, send: body?.send === "auto" ? "auto" : "approve",
    })
    return `email account ${id} (${address}) answered by ${agent}`
  })
  return { summary, hint: `Add ${passwordEnv}=<password> to your .env (for Gmail, an app password), then restart the daemon. To check the login first, use \`agentx connect email\` instead.` }
}

function deleteEmailAccount(body: any) {
  const id = String(body?.id || "").trim()
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.channels?.email?.accounts?.[id]) throw new Error(`No email account "${id}".`)
    delete cfg.channels.email.accounts[id]
    return `email account ${id} removed`
  })
  return { summary }
}

function toggleEmail(body: any) {
  const enabled = !!body?.enabled
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.email = cfg.channels.email || { enabled: false, accounts: {} }
    cfg.channels.email.enabled = enabled
    return `email ${enabled ? "enabled" : "disabled"}`
  })
  return { summary }
}

function configureDiscord(body: any) {
  const tokenEnv = String(body?.tokenEnv || "").trim()
  const agentBinding = String(body?.agentBinding || "").trim()
  if (!tokenEnv) throw new Error("Bot token env-var name is required (e.g. DISCORD_BOT_TOKEN).")
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.discord = cfg.channels.discord || { enabled: false }
    botMoveCheck(cfg, "discord", "Discord", agentBinding, body?.moveBot === true)
    cfg.channels.discord.enabled = true
    cfg.channels.discord.token = "${" + tokenEnv + "}"
    if (agentBinding) {
      if (!cfg.agents?.[agentBinding]) throw new Error(`Unknown agent "${agentBinding}".`)
      cfg.channels.discord.agentBinding = agentBinding
    }
    return "configured discord connector"
  })
  return { summary, hint: `Add ${tokenEnv}=<bot-token> to your .env.` }
}

function toggleDiscord(body: any) {
  const enabled = !!body?.enabled
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.discord = cfg.channels.discord || { enabled: false }
    cfg.channels.discord.enabled = enabled
    return `discord ${enabled ? "enabled" : "disabled"}`
  })
  return { summary }
}

function configureGitLab(body: any) {
  const host = String(body?.host || "").trim().replace(/\/+$/, "")
  const tokenEnv = String(body?.tokenEnv || "").trim()
  const webhookPort = parseInt(String(body?.webhookPort || "18810"), 10)
  if (!host || !/^https?:\/\//.test(host)) throw new Error("Host must start with http:// or https://")
  if (!tokenEnv) throw new Error("Admin token env-var name is required (e.g. GITLAB_TOKEN).")
  if (!Number.isFinite(webhookPort) || webhookPort < 1 || webhookPort > 65535) throw new Error("Webhook port must be between 1 and 65535.")
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.gitlab = cfg.channels.gitlab || { enabled: false, routes: [], agentMappings: [] }
    cfg.channels.gitlab.enabled = true
    cfg.channels.gitlab.host = host
    cfg.channels.gitlab.token = "${" + tokenEnv + "}"
    cfg.channels.gitlab.webhookPort = webhookPort
    return "configured gitlab connector"
  })
  return { summary, hint: `Add ${tokenEnv}=<personal-access-token> to your .env. Per-project routes + per-agent tokens stay in the Advanced JSON editor.` }
}

function toggleGitLab(body: any) {
  const enabled = !!body?.enabled
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.gitlab = cfg.channels.gitlab || { enabled: false, routes: [], agentMappings: [] }
    cfg.channels.gitlab.enabled = enabled
    return `gitlab ${enabled ? "enabled" : "disabled"}`
  })
  return { summary }
}

async function previewCron(body: any) {
  const expr = String(body?.schedule || "").trim()
  if (!expr) throw new Error("schedule is required")
  const { getNextCronDate } = await import("@/crons/scheduler")
  let human: string | undefined
  try {
    const cronstrue = (await import("cronstrue")).default
    human = cronstrue.toString(expr, { use24HourTimeFormat: false })
  } catch (e: any) {
    throw new Error(`Invalid cron: ${e.message || "unknown"}`)
  }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const next: string[] = []
  let cursor = new Date()
  try {
    for (let i = 0; i < 3; i++) {
      cursor = getNextCronDate(expr, cursor, tz)
      next.push(cursor.toISOString())
    }
  } catch (e: any) {
    throw new Error(`Cron preview failed: ${e.message}`)
  }
  return { human, next, timezone: tz }
}

function deleteTelegramAccount(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Account id is required.")
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.channels?.telegram?.accounts?.[id]) throw new Error(`Account "${id}" not found.`)
    delete cfg.channels.telegram.accounts[id]
    return `removed telegram account "${id}"`
  })
  return { summary }
}

function toggleTelegram(body: any) {
  const enabled = !!body?.enabled
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.channels = cfg.channels || {}
    cfg.channels.telegram = cfg.channels.telegram || { enabled: false, accounts: {}, policy: { dm: "pair", group: "mention-required" } }
    cfg.channels.telegram.enabled = enabled
    return `telegram ${enabled ? "enabled" : "disabled"}`
  })
  return { summary }
}

function addCron(body: any) {
  const id = String(body?.id || "").trim()
  const schedule = String(body?.schedule || "").trim()
  const agent = String(body?.agent || "").trim()
  const prompt = String(body?.prompt || "").trim()
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error("Cron id must be lowercase (letters, digits, -, _).")
  if (!schedule) throw new Error("Cron expression is required (e.g. '0 9 * * 1' for Mondays at 9am).")
  if (!agent) throw new Error("Pick an agent to run this schedule.")
  if (!prompt) throw new Error("A prompt is required (what should the agent do?).")
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.crons = cfg.crons || {}
    if (cfg.crons[id]) throw new Error(`Cron "${id}" already exists.`)
    if (!cfg.agents?.[agent]) throw new Error(`Unknown agent "${agent}".`)
    cfg.crons[id] = { schedule, agent, prompt, enabled: true }
    return `added cron "${id}"`
  })
  return { summary }
}

function deleteCron(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("Cron id is required.")
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.crons?.[id]) throw new Error(`Cron "${id}" not found.`)
    delete cfg.crons[id]
    return `removed cron "${id}"`
  })
  // A deleted job's goal card never expires: withdraw it (#863, n158092).
  withdrawGoalCards(process.cwd(), id, "was deleted")
  return { summary }
}

/** agentx.json as text with its literal secrets hidden, for the Hub. */
function readConfigHidden(): { exists: boolean; raw?: string; hidden?: number } {
  const cfg = readConfigRaw()
  if (!cfg) return { exists: false }
  const { config, hidden } = hideConfigSecrets(cfg)
  return { exists: true, raw: JSON.stringify(config, null, 2), hidden }
}

function replaceConfigRaw(body: any): { summary: string; backupPath?: string } {
  const raw = String(body?.raw || "")
  if (!raw.trim()) throw new Error("Config body is empty.")
  let parsed: any
  try { parsed = JSON.parse(raw) }
  catch (e: any) { throw new Error(`Invalid JSON: ${e.message}`) }
  // A secret the Hub's editor showed hidden keeps the file's value. Only
  // then is the file read: classic Advanced may be fixing a broken one.
  if (raw.includes(HIDDEN_SECRET)) {
    let current: unknown = null
    try { current = readConfigRaw() } catch { /* unreadable: nothing to give back */ }
    parsed = restoreConfigSecrets(parsed, current)
  }
  // Rules across sections (#1062): refused here rather than at the next
  // daemon start.
  const checked = daemonConfigSchema.safeParse(expandEnvVars(parsed))
  const crossed = checked.success ? crossFieldProblems(checked.data) : []
  if (crossed.length) throw new Error(crossed.join(" "))
  const file = resolve(process.cwd(), "agentx.json")
  const backupPath = `${file}.bak.${Date.now()}`
  if (existsSync(file)) {
    try { copyFileSync(file, backupPath) } catch { /* best-effort */ }
  }
  writeFileSync(file, JSON.stringify(parsed, null, 2) + "\n", "utf-8")
  // Best-effort /reload; caller can also restart the daemon.
  try {
    const cfg = loadDaemonConfig()
    const url = cfg.dashboard.daemonUrl?.replace(/\/+$/, "") || "http://127.0.0.1:18800"
    fetch(`${url}/reload`, { method: "POST" }).catch(() => null)
  } catch { /* daemon may not be running */ }
  return { summary: "agentx.json replaced", backupPath }
}

function normaliseMentions(s: any): string[] {
  return String(s || "")
    .split(/[,\s]+/)
    .map((m) => m.trim())
    .filter(Boolean)
    .filter((m, i, a) => a.indexOf(m) === i)
}

// ========================================================================
// Business layer — admin write handlers (mirrors `agentx business`)
// ========================================================================

async function upsertOrgEntry(body: any) {
  const agentId = String(body?.agentId || "").trim()
  const role = String(body?.role || "").trim()
  if (!agentId) throw new Error("agentId required")
  if (!role) throw new Error("role required")
  const days = Array.isArray(body?.days) && body.days.length > 0
    ? body.days
    : ["mon", "tue", "wed", "thu", "fri"]
  const start = String(body?.start || "09:00")
  const end = String(body?.end || "17:00")
  const reportsTo = body?.reportsTo ? String(body.reportsTo).trim() : ""
  const utilization = typeof body?.utilizationTarget === "number" ? body.utilizationTarget : 0.8
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.business = cfg.business || {}
    cfg.business.orgChart = cfg.business.orgChart || {}
    cfg.business.orgChart[agentId] = {
      role,
      ...(reportsTo ? { reportsTo } : {}),
      schedule: { days, start, end },
      utilizationTarget: utilization,
    }
    // Refuse a bad reportsTo now, not at the next daemon start (#1427).
    const problem = configRelationsProblem(cfg)
    if (problem) throw new Error(problem)
    return `orgChart "${agentId}" upserted`
  })
  return { summary }
}

async function deleteOrgEntry(body: any) {
  const agentId = String(body?.agentId || "").trim()
  if (!agentId) throw new Error("agentId required")
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.business?.orgChart || !(agentId in cfg.business.orgChart)) {
      throw new Error(`no orgChart entry for "${agentId}"`)
    }
    delete cfg.business.orgChart[agentId]
    return `orgChart "${agentId}" removed`
  })
  return { summary }
}

async function upsertProject(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("project id required")
  const pm = body?.pm ? String(body.pm).trim() : ""
  const client = body?.client ? String(body.client).trim() : ""
  // #1687: name, lead and team. A field left out or blank keeps what is
  // saved; `clear` names the ones to remove, e.g. ["lead", "team"].
  const name = body?.name ? String(body.name).trim() : ""
  const lead = body?.lead ? String(body.lead).trim() : ""
  const team = [...new Set((Array.isArray(body?.team) ? body.team : String(body?.team ?? "").split(/[\s,]+/))
    .map((x: any) => String(x).trim()).filter(Boolean).map(memberKey))] as string[]
  const clear = new Set((Array.isArray(body?.clear) ? body.clear : []).map(String))
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.business = cfg.business || {}
    cfg.business.projects = cfg.business.projects || []
    const idx = cfg.business.projects.findIndex((p: any) => p.id === id)
    const next: any = { ...(idx >= 0 ? cfg.business.projects[idx] : {}), id, ...(pm ? { pm } : {}), ...(client ? { client } : {}) }
    for (const k of ["name", "lead", "team"]) if (clear.has(k)) delete next[k]
    if (name) next.name = name
    if (lead) next.lead = leadKey(lead)
    if (team.length) next.team = team
    // Refuse an unknown lead or team member this write sets (#1687).
    const problem = projectWriteProblem(cfg, id, { lead, team })
    if (problem) throw new Error(problem)
    if (idx >= 0) cfg.business.projects[idx] = next
    else cfg.business.projects.push(next)
    return idx >= 0 ? `project "${id}" updated` : `project "${id}" added`
  })
  return { summary }
}

/** Clients are derived from projects and contacts, so this only stores
 *  overrides: a display name, what kind of relationship it is, how fast a
 *  wait costs, and what agents may do for it unattended. Writing an entry
 *  never creates a client — it annotates one that already resolves. */
async function upsertClient(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("client id required")
  const kind = String(body?.kind || "").trim()
  if (kind && !["client", "internal", "own"].includes(kind)) throw new Error('kind must be client, internal or own')
  const respondWithin = String(body?.respondWithin || "").trim()
  if (respondWithin && !/^\d+\s*[mhd]$/.test(respondWithin)) throw new Error('respondWithin must look like "4h", "90m" or "2d"')
  const standing = Array.isArray(body?.standing)
    ? body.standing.map((x: any) => String(x).trim()).filter(Boolean)
    : String(body?.standing || "").split(",").map(x => x.trim()).filter(Boolean)
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.business = cfg.business || {}
    cfg.business.clients = cfg.business.clients || {}
    const had = Boolean(cfg.business.clients[id])
    cfg.business.clients[id] = {
      ...(cfg.business.clients[id] || {}),
      ...(body?.name ? { name: String(body.name).trim() } : {}),
      ...(kind ? { kind } : {}),
      ...(respondWithin ? { respondWithin } : {}),
      standing,
    }
    return had ? `client "${id}" updated` : `client "${id}" configured`
  })
  return { summary }
}

async function deleteClient(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("client id required")
  const { summary } = mutateAgentxConfig((cfg) => {
    if (!cfg.business?.clients?.[id]) throw new Error(`no client override "${id}"`)
    delete cfg.business.clients[id]
    return `client "${id}" reset to defaults`
  })
  return { summary }
}

async function deleteProject(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("project id required")
  const { summary } = mutateAgentxConfig((cfg) => {
    const list = cfg.business?.projects || []
    const before = list.length
    cfg.business.projects = list.filter((p: any) => p.id !== id)
    if (cfg.business.projects.length === before) throw new Error(`no project "${id}"`)
    return `project "${id}" removed`
  })
  return { summary }
}

async function upsertContact(body: any) {
  const client = String(body?.client || "").trim()
  if (!client) throw new Error("client required")
  if (!body?.chatId && !body?.username && !body?.senderId) {
    throw new Error("one of chatId / username / senderId required")
  }
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.business = cfg.business || {}
    cfg.business.contactMap = cfg.business.contactMap || []
    const entry: any = { client }
    if (body?.channel) entry.channel = String(body.channel)
    if (body?.chatId) entry.chatId = String(body.chatId)
    if (body?.username) entry.username = String(body.username)
    if (body?.senderId) entry.senderId = String(body.senderId)
    if (body?.project) entry.project = String(body.project)
    if (body?.displayName) entry.displayName = String(body.displayName)
    cfg.business.contactMap.push(entry)
    const key = entry.chatId || entry.username || entry.senderId
    return `contact ${entry.channel ? entry.channel + "/" : ""}${key} → ${client} added`
  })
  return { summary }
}

async function deleteContact(body: any) {
  const filters = ["channel", "chatId", "username", "senderId"]
  const provided = filters.filter((f) => body?.[f])
  if (provided.length === 0) throw new Error("at least one filter (channel/chatId/username/senderId) required")
  const { summary } = mutateAgentxConfig((cfg) => {
    const list = cfg.business?.contactMap || []
    const before = list.length
    cfg.business.contactMap = list.filter((c: any) => {
      // Drop entries that match every provided filter; keep the rest.
      for (const f of provided) {
        if (c[f] !== body[f]) return true
      }
      return false
    })
    if (cfg.business.contactMap.length === before) throw new Error("no matching contact entry")
    return `${before - cfg.business.contactMap.length} contact entry/entries removed`
  })
  return { summary }
}

// ========================================================================
// Boards — admin write handlers (mirrors `agentx board` + `agentx board column`)
// ========================================================================

async function upsertBoard(body: any) {
  const id = String(body?.id || "").trim()
  const name = String(body?.name || "").trim()
  const projectsRaw = String(body?.projects || "").split(/[,\n]/).map((s: string) => s.trim()).filter(Boolean)
  if (!id) throw new Error("id required")
  if (!name) throw new Error("name required")
  if (projectsRaw.length === 0) throw new Error("at least one project path required")
  const primaryToolLabel = body?.primaryToolLabel ? String(body.primaryToolLabel).trim() : ""
  const timeRangeDays = Number.isFinite(Number(body?.timeRangeDays)) ? Number(body.timeRangeDays) : 30
  const closedWindowDays = Number.isFinite(Number(body?.closedWindowDays)) ? Number(body.closedWindowDays) : 30
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.boards = Array.isArray(cfg.boards) ? cfg.boards : []
    const idx = cfg.boards.findIndex((b: any) => b.id === id)
    const next: any = {
      id, name,
      source: { type: "gitlab", projects: projectsRaw },
      timeRangeDays, closedWindowDays,
    }
    if (primaryToolLabel) next.primaryToolLabel = primaryToolLabel
    if (idx >= 0) {
      // Preserve any existing columns / labels — we're only editing top-level fields here.
      const prev = cfg.boards[idx]
      cfg.boards[idx] = { ...prev, ...next, columns: prev.columns, labels: prev.labels }
      return `board "${id}" updated`
    }
    cfg.boards.push(next)
    return `board "${id}" added`
  })
  return { summary }
}

async function deleteBoard(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("id required")
  const { summary } = mutateAgentxConfig((cfg) => {
    const list = Array.isArray(cfg.boards) ? cfg.boards : []
    const before = list.length
    cfg.boards = list.filter((b: any) => b.id !== id)
    if (cfg.boards.length === before) throw new Error(`board "${id}" not found`)
    return `board "${id}" removed`
  })
  return { summary }
}

async function upsertBoardColumn(body: any) {
  const boardId = String(body?.boardId || "").trim()
  const columnId = String(body?.columnId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-")
  const title = String(body?.title || "").trim()
  const kind = String(body?.kind || "scoped-label")
  if (!boardId) throw new Error("boardId required")
  if (!columnId) throw new Error("columnId required")
  if (!title) throw new Error("title required")
  if (!["open-backlog", "scoped-label", "closed", "label"].includes(kind)) {
    throw new Error("kind must be open-backlog | scoped-label | closed | label")
  }
  const { summary } = mutateAgentxConfig((cfg) => {
    const list = Array.isArray(cfg.boards) ? cfg.boards : []
    const b = list.find((x: any) => x.id === boardId)
    if (!b) throw new Error(`board "${boardId}" not found`)
    b.columns = Array.isArray(b.columns) ? b.columns : []
    const col: any = { id: columnId, title, kind, scopedPrefix: body?.scopedPrefix || "Status" }
    if (kind === "scoped-label") {
      if (!body?.scopedLabel) throw new Error("scopedLabel required for kind=scoped-label")
      col.scopedLabel = String(body.scopedLabel)
    }
    if (kind === "label") {
      if (!body?.mapsToLabel) throw new Error("mapsToLabel required for kind=label")
      col.mapsToLabel = String(body.mapsToLabel)
    }
    if (body?.accent) col.accent = String(body.accent)
    const idx = b.columns.findIndex((c: any) => c.id === columnId)
    if (idx >= 0) { b.columns[idx] = { ...b.columns[idx], ...col }; return `column "${columnId}" updated` }
    b.columns.push(col)
    return `column "${columnId}" added to board "${boardId}"`
  })
  return { summary }
}

async function deleteBoardColumn(body: any) {
  const boardId = String(body?.boardId || "").trim()
  const columnId = String(body?.columnId || "").trim()
  if (!boardId || !columnId) throw new Error("boardId and columnId required")
  const { summary } = mutateAgentxConfig((cfg) => {
    const list = Array.isArray(cfg.boards) ? cfg.boards : []
    const b = list.find((x: any) => x.id === boardId)
    if (!b) throw new Error(`board "${boardId}" not found`)
    const before = (b.columns || []).length
    b.columns = (b.columns || []).filter((c: any) => c.id !== columnId)
    if (b.columns.length === before) throw new Error(`column "${columnId}" not found`)
    return `column "${columnId}" removed from board "${boardId}"`
  })
  return { summary }
}

// ========================================================================
// Action registry — admin write + run handlers
// ========================================================================
//
// Mirrors the `agentx actions` CLI: upsert / delete / run actions stored
// under `.agentx/actions/<id>.json`. The runner returns the same shape
// the CLI prints, capped at 32KB per stream.

async function upsertAction(body: any) {
  const { ActionStore } = await import("@/actions/store")
  const { actionSchema } = await import("@/actions/types")
  if (!body || typeof body !== "object") throw new Error("body required")
  const parsed = actionSchema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`${issue.path.join(".") || "<root>"}: ${issue.message}`)
  }
  const saved = new ActionStore().save(parsed.data)
  return { summary: `action "${saved.id}" saved (${saved.kind})`, action: saved }
}

async function deleteAction(body: any) {
  const { ActionStore } = await import("@/actions/store")
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("id required")
  if (!new ActionStore().delete(id)) throw new Error(`action "${id}" not found`)
  return { summary: `action "${id}" removed` }
}

async function runActionFromAdmin(body: any) {
  const { ActionStore } = await import("@/actions/store")
  const { runAction } = await import("@/actions/runner")
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("id required")
  const action = new ActionStore().get(id)
  if (!action) throw new Error(`action "${id}" not found`)
  const inputs = (body?.inputs && typeof body.inputs === "object") ? body.inputs as Record<string, unknown> : {}
  const result = await runAction(action, inputs)
  return { summary: `action "${id}" ${result.ok ? "ok" : "failed"} (${result.durationMs}ms)`, result }
}

// ========================================================================
// Mesh health-check cadence — admin write handler
// ========================================================================

async function updateMeshHealth(body: any) {
  const interval = body?.interval !== undefined ? Number(body.interval) : undefined
  const timeout = body?.timeout !== undefined ? Number(body.timeout) : undefined
  if (interval !== undefined && (!Number.isFinite(interval) || interval < 5 || interval > 3600)) {
    throw new Error("interval must be 5..3600 seconds")
  }
  if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 1 || timeout > 60)) {
    throw new Error("timeout must be 1..60 seconds")
  }
  if (interval === undefined && timeout === undefined) throw new Error("nothing to update")
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.mesh = cfg.mesh || {}
    cfg.mesh.healthCheck = cfg.mesh.healthCheck || {}
    if (interval !== undefined) cfg.mesh.healthCheck.interval = interval
    if (timeout !== undefined) cfg.mesh.healthCheck.timeout = timeout
    return `mesh.healthCheck updated (interval=${cfg.mesh.healthCheck.interval}s, timeout=${cfg.mesh.healthCheck.timeout}s)`
  })
  return { summary }
}

// ========================================================================
// Wiki page curator (#818) — mirrors `agentx wiki curator`
// ========================================================================

function wikiCuratorSettings(cfg: any): { enabled: boolean; agent: string } {
  const c = cfg?.wiki?.curator || {}
  return { enabled: c.enabled !== false, agent: typeof c.agent === "string" ? c.agent : "" }
}

function updateWikiCurator(body: any) {
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.wiki = cfg.wiki || {}
    cfg.wiki.curator = cfg.wiki.curator || {}
    if (body && "enabled" in body) cfg.wiki.curator.enabled = !!body.enabled
    if (body && "agent" in body) {
      const agent = String(body.agent || "").trim()
      if (!agent) delete cfg.wiki.curator.agent
      else if (!cfg.agents?.[agent]) throw new Error(`no agent "${agent}"`)
      else cfg.wiki.curator.agent = agent
    }
    const c = wikiCuratorSettings(cfg)
    return `wiki.curator ${c.enabled ? "on" : "off"}, answered by ${c.agent || "the page owner"}`
  })
  return { summary }
}

// ========================================================================
// Notifications — admin write handler (mirrors `agentx notifications`)
// ========================================================================

async function updateNotifications(body: any) {
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.notifications = cfg.notifications || {}
    const changes: string[] = []
    if (body && typeof body === "object") {
      if ("destination" in body) {
        if (!body.destination) {
          delete cfg.notifications.destination
          changes.push("destination cleared")
        } else if (body.destination.channel && body.destination.chatId) {
          cfg.notifications.destination = {
            channel: String(body.destination.channel),
            chatId: String(body.destination.chatId),
            ...(body.destination.accountId ? { accountId: String(body.destination.accountId) } : {}),
          }
          changes.push(`destination=${body.destination.channel}:${body.destination.chatId}`)
        } else {
          throw new Error("destination requires channel + chatId")
        }
      }
      if ("on" in body && body.on && typeof body.on === "object") {
        cfg.notifications.on = cfg.notifications.on || {}
        for (const k of ["taskComplete", "taskError", "taskQueued"]) {
          if (k in body.on) cfg.notifications.on[k] = !!body.on[k]
        }
        changes.push("on=" + JSON.stringify(cfg.notifications.on))
      }
      if ("longTaskThreshold" in body) {
        const n = Number(body.longTaskThreshold)
        if (!Number.isFinite(n) || n < 0) throw new Error("longTaskThreshold must be a non-negative number")
        cfg.notifications.longTaskThreshold = n
        changes.push(`threshold=${n}s`)
      }
      if ("local" in body && body.local && typeof body.local === "object") {
        cfg.notifications.local = patchLocal(cfg.notifications.local, body.local)
        changes.push("local=" + JSON.stringify(cfg.notifications.local))
      }
      if ("ntfy" in body && body.ntfy && typeof body.ntfy === "object") {
        cfg.channels = cfg.channels || {}
        cfg.channels.ntfy = patchNtfy(cfg.channels.ntfy, body.ntfy)
        changes.push(`ntfy ${cfg.channels.ntfy.enabled ? "on" : "off"} (restart the daemon to apply)`)
      }
    }
    if (changes.length === 0) throw new Error("nothing to update")
    return `notifications updated (${changes.join(", ")})`
  })
  return { summary }
}

// Wiki notes inbox — mirrors `agentx wiki notes config`.
async function updateWikiNotes(body: any) {
  if (!body || typeof body !== "object") throw new Error("nothing to update")
  const patch: WikiNotesPatch = {}
  if ("enabled" in body) patch.enabled = !!body.enabled
  if ("inbox" in body) patch.inbox = String(body.inbox ?? "")
  if ("crons" in body) patch.crons = Array.isArray(body.crons) ? body.crons.map(String) : String(body.crons ?? "").split(",")
  if ("absorbAgent" in body) patch.absorbAgent = String(body.absorbAgent ?? "")
  if ("maxNotesPerRun" in body) patch.maxNotesPerRun = Number(body.maxNotesPerRun)
  if ("maxDeferrals" in body) patch.maxDeferrals = Number(body.maxDeferrals)
  const { summary } = mutateAgentxConfig((cfg) => patchWikiNotes(cfg, patch))
  return { summary }
}

// The Hub's layout (#2226 S1). Answers the new view, which the Hub page
// applies at once.
async function updateHubLayout(body: any, owner: boolean) {
  // The owner's choice, as the org chart (#1420): a dashboard token alone is
  // not enough, on this route and on the Hub's Settings route alike.
  if (!owner) throw Object.assign(new Error("Only the owner can change the Hub's layout."), { status: 403 })
  const patch = parseHubLayoutPatch(body)
  let raw: unknown
  const { summary } = mutateAgentxConfig((cfg) => {
    const said = applyHubLayoutPatch(cfg, patch)
    raw = cfg.dashboard?.hub
    return said
  })
  return { summary, layout: resolveHubLayout(raw as any) }
}

// Screen capture — mirrors `agentx screen config`. The daemon applies a
// change on its config reload, buffer included; no restart.
async function updateScreen(body: any) {
  if (!body || typeof body !== "object") throw new Error("nothing to update")
  const { summary } = mutateAgentxConfig((cfg) => {
    cfg.screen = patchScreen(cfg.screen, body)
    return `screen updated (buffer ${cfg.screen.buffer?.enabled ? "on" : "off"})`
  })
  return { summary }
}

// ========================================================================
// Webhook triggers — granular event-type → workflow id mapping
// ========================================================================

async function updateWebhookTriggers(body: any) {
  const id = String(body?.id || "").trim()
  if (!id) throw new Error("webhook id required")
  const { summary } = mutateAgentxConfig((cfg) => {
    const list = Array.isArray(cfg.webhooks) ? cfg.webhooks : []
    const w = list.find((x: any) => x.id === id)
    if (!w) throw new Error(`webhook "${id}" not found`)
    if ("triggers" in body) {
      if (body.triggers === null || (typeof body.triggers === "object" && Object.keys(body.triggers).length === 0)) {
        delete w.triggers
      } else if (typeof body.triggers === "object") {
        // shape check — keys are event names (free-form), values are workflow ids
        const out: Record<string, string> = {}
        for (const [k, v] of Object.entries(body.triggers as Record<string, unknown>)) {
          if (typeof v === "string" && v.trim()) out[String(k)] = v.trim()
        }
        if (Object.keys(out).length === 0) delete w.triggers
        else w.triggers = out
      }
    }
    if ("defaultWorkflow" in body) {
      if (!body.defaultWorkflow) delete w.defaultWorkflow
      else w.defaultWorkflow = String(body.defaultWorkflow).trim()
    }
    return `webhook "${id}" triggers/defaultWorkflow updated`
  })
  return { summary }
}

// Keep reference so unused-import linters don't trip. rmSync is wired for a
// future "delete workspace too" feature; for now the admin panel never deletes
// files on disk, only config entries.
export const _reserved = { rmSync }

// ========================================================================
// HTML
// ========================================================================
