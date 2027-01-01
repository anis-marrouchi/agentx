import { existsSync, readdirSync, readFileSync, statSync } from "fs"
import { dirname, resolve } from "path"
import { levelText } from "@/agents/memory-level"
import { MemoryStore } from "@/agents/memory-store"
import { approveSchedule, formatFireTime, humanizeCron, nextFireTime, rejectSchedule } from "@/crons/schedule-ops"
import { jobBrief, jobCadence, jobGoal, jobPassed, jobWhen } from "@/crons/schedule-words"
import { listProposals, readProposal, type PromotionProposal } from "@/wiki/proposals"
import { approveProposal, rejectProposal } from "@/wiki/promote"
import { FactLedger } from "@/wiki/facts/ledger"
import { approveFactProposal, listFactProposals, rejectFactProposal, type FactProposal } from "@/wiki/facts/fact-proposals"
import { assertPerson } from "@/wiki/facts/person"
import { QuestionStore, type WikiQuestion } from "@/wiki/questions"
import { decideDraft, listDrafts, readDraft, type SendReply } from "@/whatsapp-triage/drafts"
import { contentTextHash, decideContentDraft, listContentDrafts, readContentDraft, PLATFORM_LABEL, type PublishContent } from "@/content/drafts"
import { hasConnector, publisher } from "@/content/publish"
import { decideEmailDraft, listEmailDrafts, readEmailDraft, type SendEmailDraft } from "@/channels/email/store"
import { draftSender } from "@/channels/email/smtp"
import { decideCard, listCards, readCard, type DecisionCard, type IfSilent } from "./cards"
import { readInboxState, snooze } from "./state"
import { recordAnswered } from "./answered"
import { openDb } from "@/storage/sqlite"
import { OWNER_BY, RequestStore, hasRequestTables } from "@/requests/store"
import { PlanStore, hasPlanTables } from "@/requests/plan-store"
import { readRequestSettings } from "@/requests/settings"
import { cardWords } from "@/requests/card-view"
import { parseDotEnv } from "@/utils/workspace-env"
import { readHolds, releaseAgent } from "@/agents/holds"
import { applyConfigMutation, unsetAtPath } from "@/daemon/config-mutator"
import { answerCiStillRed, ciStillRedRef, readCiStillRed } from "@/channels/ci-still-red"
import { tidyRunIdOf } from "@/improve/tidy-review"
import { decideTidy, tidyItems } from "./tidy-items"

// --- The Approvals inbox: one list over every pending decision ---
//
// A read model, not a store. Each source keeps its own records and its own
// approve/reject; the inbox lists them in one shape and hands a verdict to
// the source's existing function:
//
//   card      decision cards agents raise (cards.ts)
//   schedule  schedules an agent asked to create or delete (crons/schedule-ops)
//   memory    facts from outside sources held before agents may use them,
//             and nightly memory tidy runs (`memory:<agent>/tidy-<runId>`,
//             tidy-items.ts): yes keeps the run's changes, no undoes them
//   wiki      lessons proposed for the shared wiki (wiki/proposals, wiki/promote)
//   fact      claims from session summaries waiting for a check
//             (wiki/facts/fact-proposals). Not listed one by one: a
//             busy wiki holds thousands, which would bury the owner's
//             list. listInbox reports them as one `backlog` line, outside
//             the count; a key from `wiki facts proposals list` can still
//             be answered here: yes records the fact as confirmed by the
//             owner, no drops the claim
//   question  fact disagreements only a person can settle (wiki/questions);
//             answered by picking one of the two values, no dismisses.
//             Missing fields and articles stay with `agentx wiki questions`
//   whatsapp  replies an agent drafted for a watched WhatsApp chat
//             (whatsapp-triage/drafts); yes sends it through wacli
//   email     replies an agent wrote to a customer's email (channels/email);
//             yes sends it into the customer's thread, as edited
//   agent     an agent another agent created (agents/holds); yes lets it
//             run, no removes it and its schedules from agentx.json and
//             keeps its folder
//   content   posts an agent drafted for LinkedIn or X (content/drafts);
//             yes posts it through the agent's connector, or saves it
//             ready to paste when there is none
//   request   something you asked for that failed, timed out, was cut off
//             or went quiet (requests/store); yes hands it back to its
//             agent, no drops it
//
// Only operator surfaces call decide(): the `agentx approvals` CLI and the
// dashboard's /api/admin/approvals. The daemon's agent-facing API and the
// MCP tool can create cards and read, never decide.

export type ApprovalKind = "card" | "schedule" | "agent" | "memory" | "wiki" | "fact" | "question" | "whatsapp" | "email" | "content" | "request" | "ci"
export const APPROVAL_KINDS: readonly ApprovalKind[] = ["card", "schedule", "agent", "memory", "wiki", "fact", "question", "whatsapp", "email", "content", "request", "ci"]

export type InboxAction = "yes" | "no" | "later"

/** One pending decision, in bounded summary form. */
export interface InboxItem {
  /** `<kind>:<ref>`: what the CLI and the dashboard pass back. */
  key: string
  kind: ApprovalKind
  title: string
  /** The yes/no question. */
  ask: string
  /** What yes and no do, in words. */
  yes: string
  no: string
  recommend?: string
  if_silent?: IfSilent
  expires?: string
  source?: string
  raised_by: string
  /** Cards from an agent on another node of the mesh: that node (#668). */
  node?: string
  created_at: string
  /** A short excerpt of what is being decided. */
  detail?: string
  /** The source's own command for the full record. */
  more?: string
  /** The issue, project or link it is about, so the owner's list can put
   *  items on one topic together (#3275). */
  home?: string
  /** A one-time schedule whose time has passed: not on the owner's list,
   *  it stays with the agent that asked (#3275). */
  passed?: boolean
  /** Cards: the ready-made answers on offer; yes must pick one. */
  choices?: string[]
  /** Cards: the suggested message, `{choice}` not yet filled in. Email
   *  replies: the reply. The operator may edit it before saying yes. */
  draft?: string
  /** Content drafts: contentTextHash of the post shown in `ask`. Sent
   *  back as `seen` with a yes, so a changed draft is not published. */
  text_hash?: string
  snoozed_until?: string
}

export interface InboxContext {
  /** Directory holding agentx.json and .agentx/. */
  root: string
  configPath?: string
  wikiDir?: string
  /** Hot-reload the daemon after a schedule decision. Default true. */
  reload?: boolean
  now?: number
  /** Sends an approved WhatsApp reply. Default: wacli. Tests swap it. */
  sendWhatsApp?: SendReply
  /** Sends an approved email reply. Default: the account's SMTP server. */
  sendEmail?: SendEmailDraft
  /** Publishes an approved content draft. Default: the agent's LinkedIn
   *  or X connector, else a ready-to-paste file. Tests swap it. */
  publishContent?: PublishContent
  /** Open requests. Default: .agentx/db.sqlite when `root` is the folder
   *  this process runs from. Tests pass their own. */
  requests?: RequestStore
  /** Tracked plans (#788), beside the requests. Tests pass their own. */
  plans?: PlanStore
}

export const DETAIL_MAX = 280

function clip(s: string, n = DETAIL_MAX): string {
  const flat = s.replace(/\s+/g, " ").trim()
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat
}

function configPathFor(ctx: InboxContext): string {
  if (ctx.configPath) return resolve(ctx.configPath)
  const candidates = [resolve(ctx.root, "agentx.json"), resolve(ctx.root, ".agentx", "config.json")]
  return candidates.find((c) => existsSync(c)) ?? candidates[0]
}

function wikiDirFor(ctx: InboxContext): string {
  return ctx.wikiDir ? resolve(ctx.wikiDir) : resolve(ctx.root, ".agentx", "wiki")
}

// ── Sources ──────────────────────────────────────────────────────────

function cardItems(ctx: InboxContext): InboxItem[] {
  return listCards(ctx.root, "pending").map(cardItem)
}

function cardItem(c: DecisionCard): InboxItem {
  return {
    key: `card:${c.id}`,
    kind: "card",
    title: c.title,
    ask: c.ask,
    yes: `tell ${c.raised_by} yes`,
    no: `tell ${c.raised_by} no`,
    recommend: c.recommend,
    // A schedule's goal card never expires (#863): no date, no default;
    // its context says the job stays held until answered.
    ...(c.origin?.kind === "cron-goal" ? {} : { if_silent: c.if_silent, expires: c.expires }),
    ...(c.source ? { source: c.source, home: c.source } : {}),
    raised_by: c.raised_by,
    ...(c.node ? { node: c.node } : {}),
    created_at: c.created_at,
    ...(c.choices ? { choices: c.choices, more: `agentx approvals popup card:${c.id}` } : {}),
    ...(c.draft ? { draft: c.draft } : {}),
    ...(c.context || c.draft ? { detail: clip([c.context, c.draft ? `Suggested message: ${c.draft}` : ""].filter(Boolean).join(" · ")) } : {}),
  }
}

function scheduleItems(ctx: InboxContext): InboxItem[] {
  const path = configPathFor(ctx)
  if (!existsSync(path)) return []
  let cfg: any
  try { cfg = JSON.parse(readFileSync(path, "utf-8")) } catch { return [] }
  const now = new Date(ctx.now ?? Date.now())
  const out: InboxItem[] = []
  for (const [id, job] of Object.entries<any>(cfg?.crons ?? {})) {
    const approval = job?.approval
    if (!approval || (approval.action !== "create" && approval.action !== "delete" && approval.action !== "change")) continue
    const tz = job.timezone || "UTC"
    const human = job.schedule ? humanizeCron(job.schedule) : ""
    const when = job.schedule ? `${human.charAt(0).toLowerCase()}${human.slice(1)} (${job.schedule})` : "no schedule"
    const what = String(job.prompt ?? job.command ?? "")
    const creating = approval.action === "create"
    // In words (#3275): what the job is for and when, not its id and cron.
    const brief = jobBrief(what) || `"${id}"`
    const goal = jobGoal(job)
    const about = `${goal ? `Goal: ${goal} · ` : ""}`
    if (approval.action === "change") {
      // A time that fires more often than the approved one (#863).
      const next = typeof approval.schedule === "string" ? approval.schedule : ""
      out.push({
        key: `schedule:${id}`,
        kind: "schedule",
        title: `Run more often: ${brief}`,
        ask: `Move it from ${jobWhen(job)} to ${next ? jobWhen({ schedule: next, timezone: job.timezone }) : "a new time"}?`,
        yes: "use the new time",
        no: "keep the current time",
        raised_by: String(approval.requestedBy ?? "unknown"),
        created_at: String(approval.requestedAt ?? ""),
        detail: clip(`${approval.reason ? `Why: ${approval.reason} · ` : ""}${about}${what} · ${id} (${when})`),
        more: "agentx schedule list",
        ...(goal ? { home: goal } : {}),
      })
      continue
    }
    // A one-time job (#2004) is due at its runAt, not at the cron's next
    // match: a passed date would read as a first run next year (#2075).
    const runAt = typeof job.runAt === "string" ? Date.parse(job.runAt) : NaN
    // Said first, so a long prompt cannot clip it away.
    const passed = creating && jobPassed(job, now.getTime())
      ? `Its time has passed (${formatFireTime(new Date(runAt), tz)}); enabling it runs it now, late · ` : ""
    const firstRun = !creating || !job.schedule || passed ? ""
      : ` · first run ${formatFireTime(Number.isNaN(runAt) ? nextFireTime(job.schedule, tz, now) : new Date(runAt), tz)}`
    out.push({
      key: `schedule:${id}`,
      kind: "schedule",
      // The agent is named beside the title on every list: not in it.
      title: `${creating ? jobCadence(job) : `Stop the ${jobCadence(job).toLowerCase()}`}: ${brief}`,
      ask: creating ? `Start it? It runs ${jobWhen(job)}.` : `Remove it? It runs ${jobWhen(job)}.`,
      yes: creating ? "enable it" : "remove it",
      no: creating ? "drop the request" : "keep the schedule",
      raised_by: String(approval.requestedBy ?? "unknown"),
      created_at: String(approval.requestedAt ?? ""),
      detail: clip(`${passed}${about}${what}${firstRun} · ${id} (${when})`),
      more: "agentx schedule list",
      ...(goal ? { home: goal } : {}),
      // Its one time is gone, created or not: the asking agent's to settle.
      ...(jobPassed(job, now.getTime()) ? { passed: true } : {}),
    })
  }
  return out
}

function memoryAgents(root: string): string[] {
  const dir = resolve(root, ".agentx", "memory")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => f.slice(0, -6)).sort()
}

function memoryItems(ctx: InboxContext): InboxItem[] {
  // Nightly memory tidy runs waiting for review (#2117): tidy-items.ts.
  const out: InboxItem[] = tidyItems(ctx)
  const agents = memoryAgents(ctx.root)
  if (agents.length === 0) return out
  const store = new MemoryStore(ctx.root)
  for (const agent of agents) {
    for (const f of store.held(agent)) {
      out.push({
        key: `memory:${agent}/${f.id}`,
        kind: "memory",
        title: `Fact ${agent} learned from ${f.source.channel}`,
        ask: `Let ${agent} use this fact in its prompts?`,
        yes: "use it",
        no: "keep it out for good",
        raised_by: agent,
        created_at: f.createdAt,
        detail: `${clip(f.content)} (Level: ${levelText(f)})`,
        more: `agentx memory facts held --agent ${agent}`,
      })
    }
  }
  return out
}

/** One line on what backs a wiki proposal. A lesson drawn from a
 *  recurring failure says so, with the failure, before the article text:
 *  the reviewer is judging a fix for something that keeps breaking. */
export function proposalBacking(e: PromotionProposal["evidence"]): string {
  const failures = e.sources.filter((s) => s.failure)
  if (failures.length) {
    return failures.map((s) =>
      `Recurring failure: ${s.agentId}'s ${s.failure!.tool} fails with "${s.failure!.errorClass}" in ${s.occurrences ?? 1} sessions (${s.failure!.runs} runs).`,
    ).join(" ")
  }
  return `${e.sources.length} source(s)${e.occurrences > 1 ? `, seen in ${e.occurrences} sessions` : ""}.`
}

function wikiItems(ctx: InboxContext): InboxItem[] {
  return listProposals(wikiDirFor(ctx), "pending").map((p) => {
    const e = p.evidence
    return {
      key: `wiki:${p.id}`,
      kind: "wiki" as const,
      title: p.article.title,
      ask: p.replaces ? `Update "${p.article.path}" in the shared wiki?` : `Add "${p.article.path}" to the shared wiki?`,
      yes: "write the article",
      no: "decline it",
      raised_by: e.agents.join(", ") || "wiki promote",
      created_at: p.createdAt,
      detail: clip(`${proposalBacking(e)} ${p.article.content}`),
      more: `agentx wiki proposals show ${p.id}`,
    }
  })
}

/** Stat a file, read it only when it changed: the wiki's ledgers run to
 *  megabytes on a busy node, and every Hub poll lists the inbox. */
const fileReads = new Map<string, { version: string; value: unknown }>()
function readWhenChanged<T>(path: string, read: () => T): T {
  const st = statSync(path, { bigint: true })
  const version = `${st.mtimeNs}:${st.size}`
  const hit = fileReads.get(path)
  if (hit?.version === version) return hit.value as T
  const value = read()
  fileReads.set(path, { version, value })
  return value
}

/** A claim from a session summary (#273), as an inbox item. Only built
 *  for one claim at a time, when it is answered by its key. */
function factItem(p: FactProposal): InboxItem {
  const parsed = p.subject && p.attribute && p.value
  return {
    key: `fact:${p.id}`,
    kind: "fact",
    title: parsed ? `${p.subject} · ${p.attribute}: ${p.value}` : `Claim from ${p.agentId}'s summary`,
    ask: `Is this true? Check it at its source first. "${clip(p.claim, 200)}"`,
    yes: parsed ? "record it as a fact you confirmed" : "nothing until you give the subject, attribute and value in the terminal",
    no: "drop the claim",
    raised_by: p.agentId,
    created_at: p.createdAt,
    detail: clip(`From ${p.origin}. Source: ${p.source}.${parsed ? "" : " AgentX could not read a subject, attribute and value from it."}`),
    more: "agentx wiki facts proposals list",
  }
}

function findFactItem(ctx: InboxContext, ref: string): InboxItem | undefined {
  const dir = wikiDirFor(ctx)
  if (!existsSync(resolve(dir, "_facts.json"))) return undefined
  const p = listFactProposals(new FactLedger(dir), "pending").find((x) => x.id === ref)
  return p ? factItem(p) : undefined
}

/** The pending claims as one line (#603): how many, and how many are
 *  new today. Not part of the owner's count, the digest or the pushes. */
function factBacklog(ctx: InboxContext): InboxBacklog | undefined {
  const file = resolve(wikiDirFor(ctx), "_facts.json")
  if (!existsSync(file)) return undefined
  const times = readWhenChanged(file, () =>
    listFactProposals(new FactLedger(dirname(file)), "pending").map((p) => Date.parse(p.createdAt) || 0))
  if (times.length === 0) return undefined
  const now = ctx.now ?? Date.now()
  const today = times.filter((t) => now - t < 86_400_000).length
  const newest = Math.max(...times)
  const n = times.length.toLocaleString("en-US")
  return {
    kind: "fact",
    count: times.length,
    new_today: today,
    ...(newest ? { newest: new Date(newest).toISOString() } : {}),
    title: `${n} wiki claim${times.length === 1 ? "" : "s"} wait for a check${today ? ` (${today} new today)` : ""}`,
    more: "agentx wiki facts proposals list",
  }
}

function questionTitle(q: WikiQuestion): string {
  if (q.kind === "contradiction") return `${q.subject}: two values disagree`
  if (q.kind === "article") return `No article yet for ${q.subject}`
  return `${q.subject}: ${q.field ?? "a field"} is missing`
}

/** Open fact disagreements (_questions.json), offering the two values as
 *  choices; the wiki's current one is read from the ledger. The other
 *  open questions (a missing article or field) can't be answered with a
 *  yes and number in the thousands on a busy wiki (#603): they stay with
 *  `agentx wiki questions`. */
function questionItems(ctx: InboxContext): InboxItem[] {
  const dir = wikiDirFor(ctx)
  const store = new QuestionStore(dir)
  if (!existsSync(store.path)) return []
  const open = readWhenChanged(store.path, () => {
    const file = store.load()
    if (file.unreadable) throw new Error(`${store.path} is unreadable: ${file.unreadable}`)
    return file.questions.filter((q) => q.status === "open" && q.kind === "contradiction")
  })
  let ledger: FactLedger | undefined
  return open.map((q) => {
    let choices: string[] | undefined
    if (q.kind === "contradiction" && q.proposed && q.factId) {
      const current = (ledger ??= new FactLedger(dir)).get(q.factId)
      if (current) choices = [current.value, q.proposed.value]
    }
    return {
      key: `question:${q.id}`,
      kind: "question" as const,
      title: questionTitle(q),
      ask: q.question,
      yes: choices ? "record the value you pick, confirmed by you" : `answer it in the terminal: agentx wiki answer ${q.id} "<value>"`,
      no: "dismiss it; the wiki keeps its value",
      raised_by: q.agentId,
      created_at: q.asked,
      ...(choices ? { choices } : {}),
      more: "agentx wiki questions",
    }
  })
}

function whatsappItems(ctx: InboxContext): InboxItem[] {
  return listDrafts(ctx.root, "pending").map((d) => ({
    key: `whatsapp:${d.id}`,
    kind: "whatsapp" as const,
    title: `WhatsApp reply to ${d.chat_name || d.to}`,
    // The whole draft: the owner approves exactly what will be sent.
    ask: `Send this to ${d.chat_name || d.to}? "${d.text}"`,
    yes: "send it on WhatsApp",
    no: "drop the draft",
    raised_by: d.agent,
    created_at: d.created_at,
    detail: clip(`${d.triage}: ${d.summary}`),
    more: "agentx whatsapp triage log",
  }))
}

function emailItems(ctx: InboxContext): InboxItem[] {
  return listEmailDrafts(ctx.root, "pending").map((d) => ({
    key: `email:${d.id}`,
    kind: "email" as const,
    title: `Email reply to ${d.to_name ? `${d.to_name} <${d.to}>` : d.to}`,
    ask: `Send this reply to ${d.to}, subject "${d.subject}"?`,
    yes: "send the email",
    no: "drop the reply",
    raised_by: d.agent,
    created_at: d.created_at,
    // The whole reply, editable: the owner approves exactly what is sent.
    draft: d.text,
    ...(d.error ? { detail: clip(`Last try not sent: ${d.error}`) } : {}),
  }))
}

function agentItems(ctx: InboxContext): InboxItem[] {
  const waiting = Object.entries(readHolds(ctx.root)).filter(([, h]) => h.kind === "approval")
  if (waiting.length === 0) return []
  const agents = (readConfigJson(ctx).agents ?? {}) as Record<string, any>
  return waiting.map(([id, h]) => {
    const a = agents[id] ?? {}
    return {
      key: `agent:${id}`,
      kind: "agent" as const,
      title: `New agent "${a.name || id}", created by ${h.by}`,
      ask: `Let ${a.name || id} (${a.tier || "claude-code"}) start working?`,
      yes: "let it run",
      no: "remove it from agentx.json (its folder is kept)",
      raised_by: h.by,
      created_at: h.at,
      detail: clip(`Workspace: ${a.workspace || "?"}. Instructions: ${a.systemPrompt || "(none)"}`),
      more: `agentx agent list`,
    }
  })
}

function readConfigJson(ctx: InboxContext): Record<string, unknown> {
  try { return JSON.parse(readFileSync(configPathFor(ctx), "utf-8")) } catch { return {} }
}

/** The environment a publish reads connector tokens from: the process's
 *  own, over the .env next to agentx.json. The daemon loads that .env at
 *  start; the CLI does not, so without this a CLI yes would save the post
 *  to paste although the token is set where the docs say. */
function publishEnv(ctx: InboxContext): NodeJS.ProcessEnv {
  let dotenv: Record<string, string> = {}
  try { dotenv = Object.fromEntries(parseDotEnv(readFileSync(resolve(dirname(configPathFor(ctx)), ".env"), "utf-8"))) } catch { /* no .env */ }
  return { ...dotenv, ...process.env }
}

function contentItems(ctx: InboxContext): InboxItem[] {
  const drafts = listContentDrafts(ctx.root, "pending")
  if (drafts.length === 0) return []
  const config = readConfigJson(ctx)
  const env = publishEnv(ctx)
  return drafts.map((d) => {
    const where = PLATFORM_LABEL[d.platform] ?? d.platform
    return {
      key: `content:${d.id}`,
      kind: "content" as const,
      title: `${where} post${d.topic ? `: ${d.topic}` : ""}${d.date ? ` (for ${d.date})` : ""}`,
      // The whole post: the owner approves exactly what will be published.
      ask: `Publish this on ${where}? "${d.text}"`,
      yes: hasConnector({ config, env }, d.agent, d.platform) ? `post it on ${where}` : "save it ready to paste (no connector is set)",
      no: "drop the draft",
      raised_by: d.agent,
      created_at: d.created_at,
      detail: clip(`Follows your past posts: ${d.samples.join(", ")}`),
      more: `agentx content show ${d.id}`,
      text_hash: contentTextHash(d.text),
    }
  })
}

/** The requests store, or null when there is no database to read. */
export function requestStoreFor(ctx: InboxContext): RequestStore | null {
  if (ctx.requests) return ctx.requests
  // openDb is per process and opens the file under the working directory.
  // A folder with no database yet has no requests: do not create one.
  if (resolve(ctx.root) !== process.cwd() || !existsSync(resolve(ctx.root, ".agentx", "db.sqlite"))) return null
  const db = openDb({ quiet: true })
  if (!db) return null
  let store = requestStores.get(db)
  // The daemon creates the tables. Without them there is nothing to read.
  if (!store && !hasRequestTables(db)) return null
  if (!store) requestStores.set(db, store = new RequestStore(db))
  return store
}
const requestStores = new WeakMap<object, RequestStore>()

/** The plans of the requests, read the same way. Null until the daemon
 *  made the tables. */
export function planStoreFor(ctx: InboxContext): PlanStore | null {
  if (ctx.plans) return ctx.plans
  if (ctx.requests || resolve(ctx.root) !== process.cwd() || !existsSync(resolve(ctx.root, ".agentx", "db.sqlite"))) return null
  const db = openDb({ quiet: true })
  if (!db || !hasPlanTables(db)) return null
  let store = planStores.get(db)
  if (!store) planStores.set(db, store = new PlanStore(db))
  return store
}
const planStores = new WeakMap<object, PlanStore>()

function requestItems(ctx: InboxContext): InboxItem[] {
  const store = requestStoreFor(ctx)
  if (!store) return []
  // Titled with what it is (#1126); the owner's own words come after why
  // it stopped.
  return store.listByState("needs_attention").map((r) => ({
    key: `request:${r.id}`,
    kind: "request" as const,
    title: cardWords(r, 120).headline,
    // Why it waits on the owner, in its own words (#3275).
    ask: `Stopped before it was done: ${clip(r.attentionReason ?? "it needs attention", 90).replace(/[.\s]+$/, "")}. Pick it up again, or close it?`,
    yes: `hand it back to ${r.agentId}`,
    no: "drop the request",
    raised_by: r.agentId,
    created_at: new Date(r.createdAt).toISOString(),
    detail: clip(`${r.attentionReason ?? "It needs attention"}. You said (${r.channel}): ${r.text}`),
    more: `agentx requests show ${r.id}`,
    ...(r.home?.link || r.project ? { home: r.home?.link || r.project! } : {}),
  }))
}

/** MR/PRs whose CI stayed red past ci.fixAttempts (#2212): one item each,
 *  gone when a green run resets the count or the MR/PR closes. */
function ciItems(ctx: InboxContext): InboxItem[] {
  return readCiStillRed(ctx.root).map((r) => {
    const ref = ciStillRedRef(r)
    const tries = `${r.tries} ${r.tries === 1 ? "try" : "tries"}`
    return {
      key: `ci:${r.key}`,
      kind: "ci" as const,
      title: clip(`CI still red on ${r.repo} ${ref} after ${tries}${r.title ? `: ${r.title}` : ""}`, 120),
      ask: `${r.agentId} will not be woken again for CI on ${ref} until it passes. Will you take a look?`,
      yes: "I will look at it: take it off the list",
      no: "leave it red: take it off the list",
      raised_by: r.agentId,
      created_at: r.at,
      detail: clip(`${r.repo} ${ref}, head commit ${r.sha.slice(0, 12)}, ${tries} by ${r.agentId}.${r.url ? ` ${r.url}` : ""}`),
      ...(r.url ? { source: r.url } : {}),
    }
  })
}

const SOURCES: Record<ApprovalKind, (ctx: InboxContext) => InboxItem[]> = {
  card: cardItems,
  schedule: scheduleItems,
  agent: agentItems,
  memory: memoryItems,
  wiki: wikiItems,
  // Rolled up into InboxListing.backlog, not listed (factBacklog).
  fact: () => [],
  question: questionItems,
  whatsapp: whatsappItems,
  email: emailItems,
  content: contentItems,
  request: requestItems,
  ci: ciItems,
}

// ── Read model ───────────────────────────────────────────────────────

export interface InboxListing {
  items: InboxItem[]
  /** Hidden because the operator said "later". */
  snoozed: number
  /** Sources that couldn't be read, so an empty list isn't mistaken for "nothing waiting". */
  errors: Array<{ kind: ApprovalKind; error: string }>
  /** Waiting in bulk, shown as one line each: not in `items`, the owner's
   *  count, the digest or the pushes (#603). */
  backlog: InboxBacklog[]
}

/** A kind too numerous to list one by one. */
export interface InboxBacklog {
  kind: ApprovalKind
  count: number
  /** Added in the last 24 hours. */
  new_today: number
  newest?: string
  /** One line, e.g. "2,199 wiki claims wait for a check". */
  title: string
  /** The command that lists and answers them. */
  more: string
}

/** Soonest expiry first; then oldest first. */
export function byUrgency(a: InboxItem, b: InboxItem): number {
  const ea = a.expires ? Date.parse(a.expires) : Infinity
  const eb = b.expires ? Date.parse(b.expires) : Infinity
  if (ea !== eb) return ea - eb
  return (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0)
}

export function listInbox(ctx: InboxContext, opts: { includeSnoozed?: boolean; kinds?: ApprovalKind[] } = {}): InboxListing {
  const now = ctx.now ?? Date.now()
  const { snoozed } = readInboxState(ctx.root)
  const items: InboxItem[] = []
  const errors: InboxListing["errors"] = []
  const backlog: InboxBacklog[] = []
  let hidden = 0
  for (const kind of opts.kinds ?? APPROVAL_KINDS) {
    if (kind === "fact") {
      try {
        const b = factBacklog(ctx)
        if (b) backlog.push(b)
      } catch (e: any) { errors.push({ kind, error: String(e?.message ?? e).slice(0, 200) }) }
      continue
    }
    let found: InboxItem[]
    try { found = SOURCES[kind](ctx) } catch (e: any) {
      errors.push({ kind, error: String(e?.message ?? e).slice(0, 200) })
      continue
    }
    for (const item of found) {
      const until = snoozed[item.key]
      if (until && Date.parse(until) > now) {
        if (!opts.includeSnoozed) { hidden++; continue }
        item.snoozed_until = until
      }
      items.push(item)
    }
  }
  items.sort(byUrgency)
  return { items, snoozed: hidden, errors, backlog }
}

// ── Decide ───────────────────────────────────────────────────────────

export interface DecideOptions {
  /** Wiki: approve even if the article changed since the proposal. */
  force?: boolean
  /** Kept with the decision where the source records one. */
  note?: string
  /** "later": how long to put it off. */
  laterHours?: number
  by?: string
  /** Cards with choices: which one (1-based number or the label). */
  choice?: string | number
  /** Cards with a draft, content drafts and email replies: the message as the operator edited it. */
  text?: string
  /** Content drafts: the `text_hash` of the post the operator was shown. */
  seen?: string
  /** Clicked in the daemon's popup (cards.ts `decided_from`). Only the
   *  popup runner sets it: never from a request's own say-so. */
  popup?: boolean
}

/** `verdict`: what was recorded, when it differs from the action asked
 *  (a yes with a no-option is a no, #1788). */
export type DecideResult = { ok: true; message: string; verdict?: "yes" | "no" } | { ok: false; error: string }

export function parseKey(key: string): { kind: ApprovalKind; ref: string } | null {
  const i = key.indexOf(":")
  if (i <= 0) return null
  const kind = key.slice(0, i) as ApprovalKind
  const ref = key.slice(i + 1)
  if (!APPROVAL_KINDS.includes(kind) || !ref) return null
  return { kind, ref }
}

/** True while the item is still waiting in its source. */
function stillPending(ctx: InboxContext, kind: ApprovalKind, ref: string): boolean {
  switch (kind) {
    case "card": return readCard(ctx.root, ref)?.status === "pending"
    case "wiki": return readProposal(wikiDirFor(ctx), ref)?.status === "pending"
    case "whatsapp": return readDraft(ctx.root, ref)?.status === "pending"
    case "email": return readEmailDraft(ctx.root, ref)?.status === "pending"
    case "content": return readContentDraft(ctx.root, ref)?.status === "pending"
    default: return !!findItem(ctx, kind, ref)
  }
}

function findItem(ctx: InboxContext, kind: ApprovalKind, ref: string): InboxItem | undefined {
  if (kind === "fact") return findFactItem(ctx, ref)
  return SOURCES[kind](ctx).find((i) => i.key === `${kind}:${ref}`)
}

/**
 * Apply an answer through the source's own approve/reject, and keep a yes
 * or no on the answered list (answered.ts). `opts.by` records who answered
 * and defaults to the operator. An agent reaches this by running `agentx
 * approvals` from its shell; only the kinds that check for that refuse it.
 */
export async function decide(ctx: InboxContext, key: string, action: InboxAction, opts: DecideOptions = {}): Promise<DecideResult> {
  const parsed = action === "later" ? null : parseKey(key)
  let item: InboxItem | undefined
  if (parsed) {
    try { item = findItem(ctx, parsed.kind, parsed.ref) } catch { item = undefined }
  }
  const r = await decideItem(ctx, key, action, opts)
  if (r.ok && parsed && action !== "later") {
    const choice = typeof opts.choice === "number" ? item?.choices?.[opts.choice - 1] : opts.choice
    recordAnswered(ctx.root, {
      key, kind: parsed.kind, title: item?.title ?? key, raised_by: item?.raised_by ?? "",
      answer: r.verdict ?? action, ...(choice ? { choice } : {}), ...(opts.text && r.verdict !== "no" ? { text: opts.text } : {}),
      by: opts.by ?? "operator", at: new Date(ctx.now ?? Date.now()).toISOString(),
    })
  }
  return r
}

async function decideItem(ctx: InboxContext, key: string, action: InboxAction, opts: DecideOptions): Promise<DecideResult> {
  const parsed = parseKey(key)
  if (!parsed) return { ok: false, error: `unknown item "${key}": use a key from \`agentx approvals list\`` }
  const { kind, ref } = parsed
  const now = ctx.now ?? Date.now()
  const by = opts.by ?? "operator"

  if (action === "later") {
    if (!stillPending(ctx, kind, ref)) return { ok: false, error: `nothing waiting for "${key}"` }
    const hours = opts.laterHours && opts.laterHours > 0 ? opts.laterHours : 24
    const until = new Date(now + hours * 3_600_000)
    snooze(ctx.root, key, until, now)
    return { ok: true, message: `${key} put off until ${until.toISOString()}` }
  }

  const yes = action === "yes"
  switch (kind) {
    case "card": {
      const r = decideCard(ctx.root, ref, yes ? "yes" : "no", { by, note: opts.note, now, choice: opts.choice, text: opts.text, popup: opts.popup })
      if (!r.ok) return r
      const v = r.card.verdict ?? (yes ? "yes" : "no")
      const flipped = yes && v === "no" ? ", an option that means no" : ""
      return { ok: true, verdict: v, message: `${key}: ${r.card.raised_by} will be told ${v}${r.card.choice ? ` (${r.card.choice}${r.card.choice_suggested ? ", the suggested option" : ""}${flipped})` : ""}` }
    }
    case "schedule": {
      const r = await (yes ? approveSchedule : rejectSchedule)(ref, { configPath: configPathFor(ctx), reload: ctx.reload })
      return r.success ? { ok: true, message: r.message } : { ok: false, error: r.message }
    }
    case "agent": {
      if (readHolds(ctx.root)[ref]?.kind !== "approval") return { ok: false, error: `no new agent "${ref}" waits for approval` }
      if (yes) {
        releaseAgent(ctx.root, ref, "approval")
        return { ok: true, message: `${key}: approved. It runs once the daemon has loaded it; if it was added while the daemon was running, run: agentx daemon restart` }
      }
      // Its schedules came with it: they go too, rather than point at nobody.
      const dropped: string[] = []
      const r = await applyConfigMutation((cfg) => {
        unsetAtPath(cfg, `agents.${ref}`)
        for (const [id, job] of Object.entries(cfg.crons ?? {}) as [string, any][]) {
          if (job?.agent === ref) { delete cfg.crons[id]; dropped.push(id) }
        }
      }, { configPath: configPathFor(ctx), reload: ctx.reload })
      if (!r.success) return { ok: false, error: r.error || "could not remove it from agentx.json" }
      releaseAgent(ctx.root, ref)
      return { ok: true, message: `${key}: removed from agentx.json${dropped.length ? `, with its schedules ${dropped.join(", ")}` : ""}; its folder is kept` }
    }
    case "memory": {
      const slash = ref.indexOf("/")
      if (slash <= 0) return { ok: false, error: `memory keys look like memory:<agent>/<fact-id>` }
      const agent = ref.slice(0, slash)
      const id = ref.slice(slash + 1)
      const runId = tidyRunIdOf(ref)
      if (runId) {
        if (!tidyItems(ctx).some((i) => i.key === key)) return { ok: false, error: `nothing waiting for "${key}"` }
        return decideTidy(ctx, runId, yes, by)
      }
      if (!memoryAgents(ctx.root).includes(agent)) return { ok: false, error: `no memory for agent "${agent}"` }
      const store = new MemoryStore(ctx.root)
      if (!store.held(agent).some((f) => f.id === id)) return { ok: false, error: `fact "${id}" isn't waiting for review` }
      store.review(agent, id, yes ? "approved" : "rejected", by)
      return { ok: true, message: `${key} ${yes ? "approved: the agent may use it" : "rejected: it stays out of prompts"}` }
    }
    case "wiki": {
      const dir = wikiDirFor(ctx)
      const r = yes
        ? approveProposal(dir, ref, { by, force: opts.force, now })
        : rejectProposal(dir, ref, { by, reason: opts.note, now })
      if (!r.ok) return r
      return { ok: true, message: yes ? `${r.proposal.article.path} written to the shared wiki` : `${key} rejected` }
    }
    case "fact": return decideFact(ctx, key, ref, yes, by, opts)
    case "question": return decideQuestion(ctx, key, ref, yes, by, opts)
    case "whatsapp": {
      const r = await decideDraft(ctx.root, ref, yes ? "yes" : "no", { by, now, send: ctx.sendWhatsApp })
      if (!r.ok) return r
      return { ok: true, message: yes ? `${key}: sent to ${r.draft.chat_name || r.draft.to}` : `${key}: dropped, nothing sent` }
    }
    case "email": {
      const send = ctx.sendEmail ?? draftSender(readConfigJson(ctx), publishEnv(ctx))
      const r = await decideEmailDraft(ctx.root, ref, yes ? "yes" : "no", { by, now, text: opts.text, send })
      if (!r.ok) return r
      return { ok: true, message: yes ? `${key}: sent to ${r.draft.to}${r.draft.edited ? " (as you edited it)" : ""}` : `${key}: dropped, nothing sent` }
    }
    case "content": {
      const publish = ctx.publishContent ?? publisher({ config: readConfigJson(ctx), env: publishEnv(ctx) })
      const r = await decideContentDraft(ctx.root, ref, yes ? "yes" : "no", { by, now, text: opts.text, seen: opts.seen, publish })
      if (!r.ok) return r
      if (!yes) return { ok: true, message: `${key}: dropped, nothing published` }
      const where = PLATFORM_LABEL[r.draft.platform]
      return { ok: true, message: r.draft.status === "posted"
        ? `${key}: posted on ${where}${r.draft.url ? ` (${r.draft.url})` : ""}`
        : `${key}: no ${where} connector is set, so it is saved ready to paste: ${r.draft.file}` }
    }
    case "request": {
      const store = requestStoreFor(ctx)
      const r = store?.get(ref)
      if (!store || !r || r.state !== "needs_attention") return { ok: false, error: `nothing waiting for "${key}"` }
      if (yes) {
        // The hand-back runs in the daemon's requests check, which is off with the feature.
        if (!readRequestSettings(configPathFor(ctx)).enabled) {
          return { ok: false, error: "Requests are off, so nothing would hand it back. Turn them on (agentx requests settings --enabled on), or answer no to drop it." }
        }
        store.requestPickup(ref, now)
        return { ok: true, message: `${key}: ${r.agentId} will be asked to pick it up again` }
      }
      store.close(ref, "dropped", opts.note?.trim() || `dropped by ${by}`, now, null, by === "operator" ? OWNER_BY : by)
      return { ok: true, message: `${key}: dropped` }
    }
    case "ci": {
      // Either answer only takes it off the list: the cap and who is woken
      // stay as they are. A new still-red note brings it back (#2212).
      if (!answerCiStillRed(ctx.root, ref)) return { ok: false, error: `nothing waiting for "${key}"` }
      return { ok: true, message: yes ? `${key}: off the list, over to you` : `${key}: off the list, left red` }
    }
  }
}

/** A fact proposal: yes writes it to the ledger as confirmed by the owner,
 *  no rejects it. Both refuse when run as an agent (assertPerson). */
function decideFact(ctx: InboxContext, key: string, ref: string, yes: boolean, by: string, opts: DecideOptions): DecideResult {
  const ledger = new FactLedger(wikiDirFor(ctx))
  try {
    const p = listFactProposals(ledger, "pending").find((x) => x.id === ref)
    if (!p) return { ok: false, error: `nothing waiting for "${key}"` }
    if (!yes) {
      rejectFactProposal(ledger, p.id, by, opts.note)
      return { ok: true, message: `${key}: claim dropped` }
    }
    const r = approveFactProposal(ledger, p.id, by)
    return { ok: true, message: `${key}: ${r.write.fact.subject} · ${r.write.fact.attribute} recorded as "${r.write.fact.value}"` }
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

/** The 1-based number or the label of one of an item's choices. */
function pickChoice(choices: string[], choice: string | number | undefined): string | undefined {
  if (choice === undefined || choice === "") return undefined
  const n = typeof choice === "number" ? choice : /^\d+$/.test(String(choice).trim()) ? Number(choice) : NaN
  if (Number.isInteger(n)) return choices[n - 1]
  const label = String(choice).trim().toLowerCase()
  return choices.find((c) => c.toLowerCase() === label)
}

/**
 * A wiki question. No dismisses it. Yes answers a fact disagreement with
 * the value picked, written to the ledger as the owner's confirmation,
 * the same as `agentx wiki answer`. Other questions may need an article
 * rewritten, so their answer stays with `agentx wiki answer`.
 */
function decideQuestion(ctx: InboxContext, key: string, ref: string, yes: boolean, by: string, opts: DecideOptions): DecideResult {
  const dir = wikiDirFor(ctx)
  const store = new QuestionStore(dir)
  const q = store.list("open").find((x) => x.id === ref)
  if (!q) return { ok: false, error: `nothing waiting for "${key}"` }
  try {
    assertPerson(`${yes ? "answer" : "dismiss"} a wiki question`)
    if (!yes) {
      store.resolve(q.id, "dismissed")
      return { ok: true, message: `${key}: dismissed` }
    }
    const item = questionItems(ctx).find((i) => i.key === key)
    if (!item?.choices) return { ok: false, error: `answer it in the terminal: agentx wiki answer ${q.id} "<value>"` }
    const value = pickChoice(item.choices, opts.choice)
    if (!value) return { ok: false, error: `pick one of: ${item.choices.map((c, i) => `${i + 1}. ${c}`).join(", ")}` }
    const ledger = new FactLedger(dir)
    const fact = q.factId ? ledger.get(q.factId) : undefined
    if (fact) {
      ledger.write(
        { subject: fact.subject, attribute: fact.attribute, value, source: "owner said", verifiedBy: by, volatility: fact.volatility },
        { confirmedBy: by },
      )
    }
    store.resolve(q.id, "answered", value)
    return { ok: true, message: `${key}: answered "${value}"` }
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}
