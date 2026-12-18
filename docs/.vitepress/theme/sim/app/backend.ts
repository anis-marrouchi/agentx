// --- The simulator's fake backend (#2639) ---
//
// The real Hub (src/hub) runs in the AgentX window of the simulated desktop.
// Every read and write it makes lands here instead of on a daemon: the
// answers come from the scenario's seed and change as the scenario pushes
// events (an agent replies, a question arrives). The reply shapes are the
// daemon's own (ShellPage.tsx, waiting.ts, hub-agents.ts, chat-stream.ts).
// Nothing leaves the page.
import { SEED_MODELS } from "../../../../../src/agents/conventions/seed-models"
import type { SimEvent, SimRequest, SimRunLine, SimSeed, SimTelegram, SimWaiting } from "../types"

/** Where Settings writes (src/daemon/wall-actions.ts WALL_SETTINGS_PREFIX). */
const SETTINGS = "/api/admin/wall/settings"
/** A .env variable name, as the daemon checks it. */
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/
import type { SeedCtx } from "./seed-types"
import type { HubUsage } from "../../../../../src/daemon/hub-usage-api"
import pkg from "../../../../../package.json"
import { baseFeed, liveExtras, pagesRead, pagesWall, pagesWrite } from "./seed-pages"
import { approvalsExtras, settingsRead, settingsWrite } from "./seed-settings"

export const SIM_NODE = "sim"

/** The demo agents run on Claude Code. An agent with no `model` in the seed
 *  gets the engine's current Sonnet from the pickers' own list, so the
 *  composer never shows an old model name (#2639 review C2). */
export const SIM_TIER = "claude-code"
export const SIM_DEFAULT_MODEL =
  SEED_MODELS[SIM_TIER].find((m) => m.choice === "sonnet")?.id ?? SEED_MODELS[SIM_TIER][0].id

interface Msg { seq: number; role: "user" | "assistant"; content: string; status: "pending" | "done" | "error"; taskId: string | null }
interface Thread { id: string; agentId: string; messages: Msg[] }
interface Run { taskId: string; agent: string; thread: string; text: string; done: boolean; listeners: Set<RunListener>; ask?: string; startedAt?: number }
interface RunListener { chunk(text: string): void; end(): void }

/** A request as the feed and the Task page read it (the shapes of WallPost,
 *  WallPlanStep and WallEvent in src/daemon/wall-api.ts, the parts drawn). */
interface Req {
  post: {
    id: string; state: string; headline: string; owner: string; askedBy: string; group: { channel: string; chatId: string } | null; createdAt: number; lastMoveAt: number
    runs: number; runMs: number; lastRun: { taskId: string; agentId: string } | null
    result: { text: string; at: number; from: "reply"; taskId: string | null; agentId: string | null } | null
    closedAt: number | null; node: { name: string; peer: null; daemonUrl: string }
    project?: string | null; updatedAt?: number; need?: string
  }
  events: { at: number; kind: string; who: string | null; text: string; status?: string | null; ref?: string; durationMs?: number | null }[]
  plan: { idx: number; name: string; agentId: string; state: string; doneWhen: string; evidence: null; note: null; updatedAt: number }[]
}

/** U+2028 keeps a multi-line tool result on its one stream line (parse.ts). */
const LS = " "
/** A run line as the daemon's stream writes it (registry.ts, parse.ts). */
export function runLineText(l: Exclude<SimRunLine, { plan: number }>): string[] {
  if (typeof l === "string") return [l + "\n"]
  if ("thought" in l) return ["💭 " + l.thought.split("\n").join(LS) + "\n"]
  const call = "→ " + l.tool + "(" + (l.input ?? "") + ")\n"
  return l.result == null ? [call] : [call, "← " + l.result.split("\n").join(LS) + "\n"]
}

/** The AgentX version this computer shows (Settings › Machines, Live): this release's. */
const SIM_VERSION: string = pkg.version

/** A fixed day, so screenshots do not change from run to run. */
const NOW = Date.parse("2026-11-30T09:41:00Z")

export class SimBackend {
  agents: SimSeed["agents"]
  threads = new Map<string, Thread>()
  waiting: SimWaiting[]
  runs = new Map<string, Run>()
  status = new Map<string, "idle" | "working" | "done">()
  requests = new Map<string, Req>()
  /** `channels.telegram` of the made-up agentx.json (#2664). */
  telegram: SimTelegram | null
  /** Does the daemon run a Telegram adapter? Off until the first bot's
   *  restart (#2487 C1): the Hub shows "Restart needed" until then. */
  private tgRunning = false
  /** The file as last saved from the editor, kept as typed (the daemon
   *  writes the text it gets); a form's write drops it again. */
  private savedRaw: string | null = null
  /** First-read delay per page (seed.loadMs), and the pages read once. */
  readonly loadMs: number
  private seen = new Set<string>()
  /** Paths the app asked for that this backend does not know (for checks). */
  misses: string[] = []
  private seq = 1
  private taskSeq = 1
  private changed = new Set<() => void>()

  /** What the seed modules get: the example's agents, its fixed now, this node. */
  readonly ctx: SeedCtx

  constructor(seed: SimSeed) {
    this.agents = seed.agents
    this.ctx = { agents: seed.agents, now: NOW, node: "This computer" }
    // The Hub opens on a computer that has been in use (#2665): past
    // requests and runs, and one question waiting when the example brings
    // none of its own.
    this.waiting = seed.waiting?.length ? [...seed.waiting] : baseWaiting(seed.agents)
    this.telegram = seed.telegram ? structuredClone(seed.telegram) : null
    this.tgRunning = !!this.telegram?.enabled && Object.keys(this.telegram.accounts ?? {}).length > 0
    this.loadMs = Math.max(60, seed.loadMs ?? 60)
    for (const a of seed.agents) this.status.set(a.id, a.status ?? "idle")
    for (const r of baseFeed(this.ctx)) this.requests.set(r.post.id, r as Req)
    for (const r of seed.requests ?? []) this.addRequest(r)
    for (const t of seed.threads ?? []) {
      this.threads.set(t.id, {
        id: t.id, agentId: t.agent,
        messages: t.messages.map((m) => ({ seq: this.seq++, role: m.role, content: m.text, status: "done", taskId: null })),
      })
    }
  }

  /** Called after every change, so the bridge can ask the app to read again. */
  onChange(fn: () => void): void { this.changed.add(fn) }
  private emit(): void { for (const fn of this.changed) fn() }

  // --- Reads ---

  /** How long this read waits: seed.loadMs the first time a page (path)
   *  is read, so the Hub's skeleton shows; 60 ms after that. */
  delayFor(url: URL): number {
    const key = url.pathname
    if (this.seen.has(key)) return 60
    this.seen.add(key)
    return this.loadMs
  }

  handle(method: string, url: URL, body: unknown): { status: number; json: unknown } {
    const p = url.pathname
    const q = url.searchParams
    const ok = (json: unknown) => ({ status: 200, json })
    if (method === "GET") {
      if (p === "/api/agents") return ok(this.agents.map((a) => ({ id: a.id, name: a.name, tier: SIM_TIER, model: a.model ?? SIM_DEFAULT_MODEL })))
      if (p === "/api/admin/hub/agents") return ok(this.hubAgents())
      // The agents' pictures, for the Hub chat's answer labels (#2721): none
      // in the simulator, so each agent shows its initials.
      if (p === "/api/admin/pictures") return ok({ agent: {}, person: {}, editable: { agent: this.agents.map((a) => a.id), person: [] } })
      // The composer's /usage card (#2755): one Claude account, two windows.
      if (p === "/api/admin/hub/usage") return ok(this.hubUsage())
      // The Queue page (#3177): nothing held, nothing waiting, no incidents.
      if (p === "/api/queue") return ok({ enabled: true, mode: "enforce", checkedAt: null, resources: null, limits: null, gate: { open: true, reasons: [] }, caps: { maxSessions: null, ownerExtraSessions: 0, delegationHeadroom: 0, classes: {} }, warmUp: { active: false, until: "", startsPerInterval: 0, intervalSeconds: 0 }, running: [], waiting: [], next: null, hold: null })
      if (p === "/api/incidents") return ok({ open: [], closed: [], unhandled: 0 })
      if (p === "/api/admin/approvals") return ok({ desk: { count: this.waiting.length, later: 0, items: this.waiting.map((w, i) => this.deskItem(w, i)) }, ...approvalsExtras() })
      if (p === "/api/assistant/threads") return ok({ threads: this.threadsOf(q.get("agent") || "").map((t) => ({ id: t.id })) })
      if (p === "/api/assistant/thread") {
        const t = this.threads.get(q.get("id") || "")
        return t ? ok({ node: SIM_NODE, thread: { id: t.id, agentId: t.agentId, node: null }, messages: t.messages }) : { status: 404, json: { error: "no such thread" } }
      }
      if (p === "/api/live") return ok({ quick: true, nodes: [{ ...this.liveNode(), ...liveExtras(this.ctx) }] })
      // Sessions › Find CLI sessions (#2457): a demo computer runs none.
      if (p === "/api/admin/wall/live/discover") return ok({ sessions: [], processes: [] })
      if (p === "/api/admin/wall") {
        const posts = [...this.requests.values()].map((r) => r.post).sort((a, b) => b.lastMoveAt - a.lastMoveAt)
        return ok({ owner: true, pending: false, posts, ...pagesWall(this.ctx) })
      }
      if (p === "/api/admin/wall/thread") {
        const id = q.get("id") || ""
        const task = q.get("task") || ""
        const r = this.requests.get(id) ?? [...this.requests.values()].find((x) => x.events.some((e) => e.ref === task))
        return r ? ok({ node: SIM_NODE, post: r.post, events: r.events, plan: r.plan }) : { status: 404, json: { error: "no such request" } }
      }
      // Files › Changes and File (#2682): sim requests have no PR, so the
      // diff is empty and the tab shows its "no changes" state.
      if (p === "/api/admin/wall/diff") return ok({ prs: [], ref: null, headSha: null, files: [], truncated: false, adds: 0, dels: 0 })
      if (p === "/api/admin/wall/diff-file") return ok({ ref: null, headSha: null, path: q.get("path") || "", status: "", lines: [], truncated: false, changed: [] })
      // Incident toasts (#3178): the sim fleet has no sensors, so nothing is open.
      if (p === "/api/incidents") return ok({ open: [] })
      // Settings (#2664): agentx.json as /api/admin/state shows it, the org
      // chart, the tokens and the file itself.
      // The rest of Settings is the seed modules' (#2665); Telegram is the
      // example's, so the connect-telegram scene's writes show.
      if (p === "/api/admin/state") return ok({ ...(settingsRead(p, q, this.ctx) as object), telegram: this.adminState().telegram })
      if (p === "/api/admin/config/hidden") return ok(this.configHidden(q))
      // Who wrote to a bot lately, and whether Telegram runs (#2487 C1).
      if (p === SETTINGS + "/channels/telegram/blocked") return ok({ account: q.get("account") || "", running: this.tgRunning, blocked: [] })
      if (p === "/api/task/history") {
        const run = this.runs.get(q.get("task") || "")
        if (!run) {
          const past = pagesRead(p, q, this.ctx)
          return past !== undefined ? ok(past) : { status: 404, json: { error: "no such run" } }
        }
        return ok({ message: run.ask, sender: "you", ok: true, transcript: run.text, startedAt: new Date(run.startedAt ?? NOW).toISOString(), endedAt: new Date(NOW).toISOString() })
      }
      // Task › Flow (#3138): a past run gets seed-pages.ts's example flow; a
      // run started here has no model log, so the tab shows the run row and
      // says why there are no boxes.
      if (p === "/api/task/flow") {
        const run = this.runs.get(q.get("task") || "")
        if (!run) {
          const past = pagesRead(p, q, this.ctx)
          return past !== undefined ? ok(past) : { status: 404, json: { error: "not found" } }
        }
        const startedAt = run.startedAt ?? NOW
        const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        return ok({
          run: { taskId: run.taskId, agentId: run.agent, channel: null, chatId: null, model: null, status: run.done ? "done" : "running", startedAt, finishedAt: run.done ? NOW : null, durationMs: run.done ? NOW - startedAt : null, tokens: zero, costUsd: null, numTurns: null, resumed: null, wakeKind: null, startTokens: null },
          boxes: [], checks: [], gaps: ["The simulator keeps no model log, so this run has no calls to draw."],
        })
      }
    }
    if (method === "POST") {
      if (p === "/api/assistant") return ok(this.send(body as { agentId?: string; threadId?: string; message?: string }))
      if (p === "/api/admin/wall/decide") {
        const key = String((body as { key?: string })?.key ?? "")
        this.waiting = this.waiting.filter((w) => w.key !== key)
        this.emit()
        return ok({ ok: true })
      }
      if (p === "/api/task/action") return ok({ ok: true })
      if (p === SETTINGS + "/channels/telegram") return this.write(() => this.addTelegram(body as Record<string, unknown>))
      // Live › Restart when idle: nothing runs here, so it is back at once.
      if (p === "/api/admin/wall/live/restart") { this.tgRunning = !!this.telegram?.enabled; this.emit(); return ok({ ok: true, state: "restarting" }) }
      if (p === SETTINGS + "/config/raw") return this.write(() => this.replaceConfig(body as { raw?: string }))
      // Workflows › Run: the daemon's /workflows/:id/run (outside /api).
      const wf = /^\/workflows\/([^/]+)\/run$/.exec(p)
      if (wf) return ok({ ok: true, runId: "run-" + wf[1] + "-" + this.taskSeq++ })
    }
    // Settings, the menu and the side pages (#2665): the seed modules.
    const seeded = method === "GET"
      ? pagesRead(p, q, this.ctx) ?? settingsRead(p, q, this.ctx)
      : pagesWrite(method, p, body, this.ctx) ?? settingsWrite(method, p, body, this.ctx)
    if (seeded !== undefined) return ok(seeded)
    // A path no module knows: kept for the checks (test/docs-sim-backend),
    // which fail on any read the Hub makes that lands here.
    this.misses.push(method + " " + p)
    return { status: 404, json: { error: "unknown path " + p } }
  }

  // --- Settings (#2664) ---

  /** GET /api/admin/state, the parts Settings draws (admin-panel.ts): the
   *  agents, and Telegram with its accounts as a list, tokens as refs. */
  private adminState() {
    const tg = this.telegram
    return {
      exists: true,
      agents: this.agents.map((a) => ({ id: a.id, name: a.name, tier: SIM_TIER, model: a.model ?? SIM_DEFAULT_MODEL })),
      telegram: {
        enabled: !!tg?.enabled,
        accounts: Object.entries(tg?.accounts ?? {}).map(([id, a]) => ({ id, agentBinding: a.agentBinding, botTokenRef: a.token, botUsername: a.botUsername ?? "", ...(a.allowFrom ? { allowFrom: a.allowFrom } : {}) })),
        policyAllowFrom: tg?.policy?.allowFrom ?? [],
      },
      email: { enabled: false, accounts: [] },
    }
  }

  /** GET /api/admin/config/hidden: the file as last saved, else the seeded
   *  agentx.json with the example's Telegram part in it. */
  private configHidden(q: URLSearchParams) {
    const seeded = settingsRead("/api/admin/config/hidden", q, this.ctx) as { raw: string; hidden?: number }
    if (this.savedRaw != null) return { ...seeded, raw: this.savedRaw }
    if (!this.telegram) return seeded
    const cfg = JSON.parse(seeded.raw) as { channels?: Record<string, unknown> }
    cfg.channels = { ...cfg.channels, telegram: this.telegram }
    return { ...seeded, raw: JSON.stringify(cfg, null, 2) }
  }

  /** A write: its answer, or a refusal as the daemon sends one (400). */
  private write(fn: () => unknown): { status: number; json: unknown } {
    try {
      const json = fn()
      this.emit()
      return { status: 200, json }
    } catch (err) {
      return { status: 400, json: { error: err instanceof Error ? err.message : String(err) } }
    }
  }

  /** POST …/channels/telegram, as saveTelegramAccount (telegram-settings.ts)
   *  does it (#2487 C1): a pasted token goes to .env and agentx.json keeps
   *  its `${NAME}`; Who may write is the account's allowFrom. There is no
   *  Telegram to ask here, so the bot's username is `<account>_bot`. The
   *  first bot waits for a restart, as on a real daemon. */
  private addTelegram(b: Record<string, unknown>) {
    const id = String(b?.id ?? "").trim()
    const agentBinding = String(b?.agentBinding ?? "").trim()
    const token = String(b?.botToken ?? "").trim()
    const env = String(b?.botTokenEnv ?? "").trim() || (token ? `TG_${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_BOT_TOKEN` : "")
    if (!id) throw new Error("Give the account a name.")
    if (!agentBinding) throw new Error("Choose an agent to bind this account to.")
    if (!env) throw new Error("Paste the bot token from BotFather.")
    if (!ENV_NAME.test(env)) throw new Error("Type the variable name, such as TG_SUPPORT_BOT_TOKEN, not the token.")
    const tg = (this.telegram ??= { enabled: true, accounts: {}, policy: { dm: "pair", group: "mention-required" } })
    const wasRunning = this.tgRunning
    tg.enabled = true
    tg.accounts ??= {}
    if (tg.accounts[id]) throw new Error(`Telegram account "${id}" already exists.`)
    if (!this.agents.some((a) => a.id === agentBinding)) throw new Error(`Unknown agent "${agentBinding}".`)
    const allowFrom = Array.isArray(b?.allowFrom) ? (b.allowFrom as unknown[]).map(String) : undefined
    const botUsername = token ? `${id}_bot` : undefined
    tg.accounts[id] = { token: "${" + env + "}", agentBinding, ...(botUsername ? { botUsername } : {}), ...(allowFrom ? { allowFrom } : {}) }
    this.savedRaw = null
    return { summary: `added telegram account "${id}"`, restartRequired: !wasRunning, tokenEnv: env, ...(botUsername ? { botUsername } : {}) }
  }

  /** POST …/config/raw: the whole file. Its Telegram part is kept. */
  private replaceConfig(b: { raw?: string }) {
    let cfg: { channels?: { telegram?: SimTelegram } }
    try { cfg = JSON.parse(String(b?.raw ?? "")) } catch (err) { throw new Error("agentx.json is not valid JSON: " + (err as Error).message) }
    this.telegram = cfg.channels?.telegram ?? null
    this.savedRaw = String(b.raw)
    return { summary: "agentx.json replaced", backupPath: `/home/you/agentx/agentx.json.bak.${NOW}` }
  }

  private threadsOf(agent: string): Thread[] {
    return [...this.threads.values()].filter((t) => t.agentId === agent).reverse()
  }

  private deskItem(w: SimWaiting, i: number) {
    const name = this.agents.find((a) => a.id === w.agent)?.name ?? w.agent
    return {
      key: w.key, kind: "card", title: w.question, ask: w.question, facts: w.detail, agent: name,
      choices: w.choices, yes: w.choices ? undefined : "Yes", no: w.choices ? undefined : "No",
      askedAt: new Date(NOW - (10 + i) * 60_000).toISOString(),
    }
  }

  private hubUsage(): HubUsage {
    const at = NOW - 2 * 60_000
    const rows = [
      { window: "five_hour", utilization: 0.42, resetsAt: NOW + 3 * 3_600_000, at },
      { window: "seven_day", utilization: 0.18, resetsAt: NOW + 4 * 86_400_000, at },
    ]
    return {
      engines: [{ engine: SIM_TIER, rows, readAt: at, source: "plan" }],
      windows: rows.map(({ window, utilization, resetsAt }) => ({ window, utilization, resetsAt })),
      readAt: at, spend: null, registry: [],
    }
  }

  private hubAgents() {
    const rows = this.agents.map((a) => {
      const asks = this.waiting.filter((w) => w.agent === a.id).map((w) => ({ key: w.key, title: w.question, at: NOW - 600_000 }))
      const s = this.status.get(a.id) ?? "idle"
      const state = s === "working" ? "working" : asks.length ? "needs" : s === "done" ? "done" : "idle"
      const line = state === "needs" ? asks[0].title : state === "working" ? (a.role ?? "Working") : (a.role ?? "")
      return {
        id: a.id, name: a.name, node: "This computer", nodeUrl: "", color: null, face: face(a.name), state, line,
        ageMs: 120_000, at: NOW - 120_000, unread: asks.length, taskId: "", runs: state === "working" ? 1 : 0, today: 2,
        ...(asks.length ? { asks, askMs: 600_000 } : {}),
      }
    })
    const count = (s: string) => rows.filter((r) => r.state === s).length
    return { rows, counts: { all: rows.length, working: count("working"), needs: count("needs"), failed: 0, done: count("done"), idle: count("idle") } }
  }

  // --- Chat ---

  /** POST /api/assistant: the question goes in the thread with a pending
   *  answer; the scenario's next reply event fills it. */
  send(b: { agentId?: string; threadId?: string; message?: string }): { threadId: string } {
    const agent = b.agentId || this.agents[0]?.id || "agent"
    let t = b.threadId ? this.threads.get(b.threadId) : this.threadsOf(agent)[0]
    if (!t) { t = { id: "t-" + agent, agentId: agent, messages: [] }; this.threads.set(t.id, t) }
    const taskId = "sim-task-" + this.taskSeq++
    t.messages.push({ seq: this.seq++, role: "user", content: String(b.message ?? ""), status: "done", taskId: null })
    t.messages.push({ seq: this.seq++, role: "assistant", content: "", status: "pending", taskId })
    this.runs.set(taskId, { taskId, agent, thread: t.id, text: "", done: false, listeners: new Set() })
    this.status.set(agent, "working")
    this.emit()
    return { threadId: t.id }
  }

  /** The run's stream, as /api/task/stream sends it. */
  listen(taskId: string, l: RunListener): { initial: string; done: boolean; message?: string; stop(): void } {
    const run = this.runs.get(taskId)
    if (!run) return { initial: "", done: true, stop() {} }
    run.listeners.add(l)
    return { initial: run.text, done: run.done, message: run.ask, stop: () => run.listeners.delete(l) }
  }

  // --- Requests (the feed and the Task page) ---

  /** The live snapshot: this computer, its agents, the runs going now
   *  (the feed and the Task page tell a live run by it). */
  private liveNode() {
    const running = [...this.runs.values()].filter((r) => !r.done && this.requests.has(r.thread))
    // reachable and self: this computer answers (Settings › General would
    // say "This computer does not answer" without them, #2664 list row 2).
    return {
      url: SIM_NODE, name: "This computer", reachable: true, self: true, version: SIM_VERSION,
      agents: this.agents.map((a) => ({
        id: a.id, name: a.name,
        runningTasks: running.filter((r) => r.agent === a.id).map((r) => ({ id: r.taskId, channel: "requests", chatId: r.thread, messagePreview: r.ask ?? "" })),
      })),
    }
  }

  private addRequest(r: SimRequest): Req {
    const at = NOW - 60_000
    const req: Req = {
      post: {
        id: r.id, state: r.state ?? "in_progress", headline: r.headline, owner: r.agent, askedBy: r.askedBy ?? "you", group: r.chat ?? null, createdAt: at, lastMoveAt: at,
        runs: 0, runMs: 0, lastRun: null, result: null, closedAt: null, node: { name: "This computer", peer: null, daemonUrl: SIM_NODE },
      },
      events: [{ at, kind: "asked", who: r.askedBy ?? "you", text: r.headline }],
      plan: (r.plan ?? []).map((s, i) => ({
        idx: i, name: s.name, agentId: s.agent ?? r.agent, state: "pending", doneWhen: s.doneWhen ?? "", evidence: null, note: null, updatedAt: at,
      })),
    }
    this.requests.set(r.id, req)
    return req
  }

  /** A run of a request: a "run" event in its thread (in flight), its lines
   *  streamed as the node's stream sends them, plan steps ticked on the way,
   *  then the end (ok), and with a result the request is Done. */
  private async runRequest(e: Extract<SimEvent, { kind: "run" }>, wait: (ms: number) => Promise<void>): Promise<void> {
    const req = this.requests.get(e.request)
    if (!req) throw new Error("no request " + e.request + " in this example")
    const agent = e.agent ?? req.post.owner
    const taskId = "sim-task-" + this.taskSeq++
    const started = Date.now()
    const run: Run = { taskId, agent, thread: req.post.id, text: "", done: false, listeners: new Set(), ask: req.post.headline, startedAt: started }
    this.runs.set(taskId, run)
    const ev = { at: started, kind: "run", who: agent, text: "", status: "in-flight" as string | null, ref: taskId, durationMs: null as number | null }
    req.events.push(ev)
    req.post.runs += 1
    req.post.lastRun = { taskId, agentId: agent }
    req.post.lastMoveAt = started
    this.status.set(agent, "working")
    this.emit()
    const gap = e.lineMs ?? 900
    const say = (t: string) => { run.text += t; for (const l of run.listeners) l.chunk(t) }
    for (const line of e.lines) {
      await wait(gap)
      if (typeof line === "object" && "plan" in line) {
        const step = req.plan[line.plan]
        if (step) { step.state = line.state; step.updatedAt = Date.now() }
        this.emit()
        continue
      }
      const [first, second] = runLineText(line)
      say(first)
      if (second) { await wait(Math.round(gap / 2)); say(second) }
    }
    run.done = true
    ev.status = "ok"
    ev.durationMs = Date.now() - started
    // The thread's run line is one plain line, as the daemon writes it;
    // the whole result (markdown) is in the Result tab.
    ev.text = (e.result ?? "").split("\n")[0]
    req.post.runMs += ev.durationMs
    if (e.result != null) {
      const at = Date.now()
      req.post.result = { text: e.result, at, from: "reply", taskId, agentId: agent }
      req.post.state = "done"
      req.post.closedAt = at
      for (const s of req.plan) s.state = "done"
    }
    this.status.set(agent, "done")
    for (const l of run.listeners) l.end()
    this.emit()
  }

  // --- Events from the scenario ---

  async push(e: SimEvent, wait: (ms: number) => Promise<void>): Promise<void> {
    if (e.kind === "waiting") { this.waiting.push(e.item); this.emit(); return }
    if (e.kind === "agent") { this.status.set(e.agent, e.status); this.emit(); return }
    if (e.kind === "request") { this.addRequest(e.request); this.status.set(e.request.agent, "working"); this.emit(); return }
    if (e.kind === "run") {
      // It plays on while the next steps run (open the Plan tab while it
      // works); `await: true` holds the steps until it ends.
      const going = this.runRequest(e, wait)
      if (e.await) await going
      else going.catch((err) => console.error("[desktop sim] run", err))
      return
    }
    if (e.kind === "reply") {
      let t = this.threads.get(e.thread) ?? this.threadsOf(e.thread)[0]
      // An agent that speaks first, in a chat it does not have yet.
      if (!t && this.agents.some((a) => a.id === e.thread)) {
        t = { id: "t-" + e.thread, agentId: e.thread, messages: [] }
        this.threads.set(t.id, t)
      }
      if (!t) return
      const m = [...t.messages].reverse().find((x) => x.status === "pending")
      const run = m?.taskId ? this.runs.get(m.taskId) : undefined
      if (!m || !run) {
        t.messages.push({ seq: this.seq++, role: "assistant", content: e.text, status: "done", taskId: null })
        this.emit()
        return
      }
      // Word by word, as a real run streams its answer.
      for (const w of e.text.match(/\S+\s*/g) ?? []) {
        run.text += w
        for (const l of run.listeners) l.chunk(w)
        await wait(45)
      }
      run.done = true
      m.content = e.text
      m.status = "done"
      this.status.set(t.agentId, "done")
      for (const l of run.listeners) l.end()
      this.emit()
    }
  }
}

/** The question waiting when an example brings none: the newsletter, from
 *  the example's third agent (or its last). */
function baseWaiting(agents: SimSeed["agents"]): SimWaiting[] {
  const a = agents[2] ?? agents[agents.length - 1]
  if (!a) return []
  return [{
    key: "send-newsletter-december", agent: a.id, question: "Send the December newsletter to 412 customers?",
    detail: "Draft: drafts/newsletter-december.md. It goes out at 10:00 if you say yes.",
  }]
}

function face(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return words.slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("") || "?"
}
