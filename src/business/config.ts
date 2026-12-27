import { z } from "zod"
import { RELATION_TYPES } from "./relations"

// --- Business layer configuration schema (EXPERIMENTAL) ---
// Optional top-level `business` key in agentx.json.
// When enabled, AgentX simulates a team with roles, schedules, and a work pool.
// Experimental: off by default, undocumented while the model settles —
// config shape may change between minor versions without migration.

const dayEnum = z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])

const scheduleSchema = z.object({
  days: z.array(dayEnum).default(["mon", "tue", "wed", "thu", "fri"]),
  start: z.string().regex(/^\d{2}:\d{2}$/),      // "09:00"
  end: z.string().regex(/^\d{2}:\d{2}$/),        // "17:00"
  lunch: z.object({
    start: z.string().regex(/^\d{2}:\d{2}$/),
    end: z.string().regex(/^\d{2}:\d{2}$/),
  }).optional(),
})

const roleSchema = z.object({
  title: z.string(),
  responsibilities: z.array(z.string()).default([]),
  sopPath: z.string().optional(),
  kpis: z.array(z.string()).default([]),
})

const orgEntrySchema = z.object({
  role: z.string(),
  reportsTo: z.string().optional(),
  schedule: scheduleSchema,
  utilizationTarget: z.number().min(0).max(1).default(0.8),
})

const relationSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  type: z.enum(RELATION_TYPES),
})

const channelRefSchema = z.object({
  channel: z.string(),
  chatId: z.string(),
  accountId: z.string().optional(),
})

const workSourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("backlog"),
    path: z.string().default(".agentx/backlog.md"),
  }),
  z.object({
    type: z.literal("gitlab"),
    projects: z.array(z.string()).default([]),   // empty = all configured gitlab projects
  }),
  z.object({
    type: z.literal("wiki"),
    path: z.string(),
    glob: z.string().default("**/*.md"),
  }),
])

/** Per-project metadata. Phase 3 of the architectural rescue —
 *  `pm` is the agentId responsible for gating dispatches on this
 *  project. Optional; when null, dispatches don't go through a PM
 *  gate. The wiring lives in `decideAndCommit` (gated by a flag,
 *  separate commit). */
const projectSchema = z.object({
  /** Project identifier. For GitLab/GitHub: "owner/repo". For
   *  acme-internal projects: a stable string. */
  id: z.string(),
  /** AgentId of the PM for this project. Looked up by
   *  `Organization.pmFor(project)` at dispatch time. */
  pm: z.string().optional(),
  /** Optional client this project belongs to. Used by the activity
   *  graph to attribute non-projected events (Telegram chats, free-
   *  text WhatsApp, cron jobs) to the right client. Falls back to
   *  the leading segment of `id` (split on "/") when unset. */
  client: z.string().optional(),
  /** Display name on the Org page's Projects view (#1687); the id when unset. */
  name: z.string().min(1).optional(),
  /** Who works on it (#1687): `agent:<id>`, `person:<id>` or a bare agent id.
   *  Shown on the Org page only; the PM gate still reads `pm` alone. */
  team: z.array(z.string().min(1)).optional(),
  /** The person who leads it (#1687), `person:<id>`. `pm` stays the agent. */
  lead: z.string().min(1).optional(),
})

/** Maps a chat or sender to a client/project so free-text channels
 *  (telegram/whatsapp/slack/discord/email) get attributed correctly
 *  in the activity graph. Without this, every chat lands in the
 *  fallback "internal" bucket — the operator can't tell which client
 *  the agent was helping.
 *
 *  Match priority: chatId > username > channel-default. First match
 *  wins. All fields except `client` are optional; `project` falls
 *  back to `${client}/_chat` when unset. */
const contactMapSchema = z.object({
  /** Channel kind, e.g. "telegram", "whatsapp", "slack", "discord". */
  channel: z.string().optional(),
  /** Native chat id ("-100..." for tg groups, JID for WhatsApp). */
  chatId: z.string().optional(),
  /** Sender username/handle as exposed by the channel adapter. */
  username: z.string().optional(),
  /** Numeric sender id when username is unstable. */
  senderId: z.string().optional(),
  /** Client this contact belongs to. Required. */
  client: z.string(),
  /** Project this contact's traffic should attribute to. Defaults to
   *  `${client}/_chat`. */
  project: z.string().optional(),
  /** Display name override for the initiator pill. */
  displayName: z.string().optional(),
})

/** Per-client policy. Clients are DERIVED from `projects` and `contactMap`
 *  — one exists the moment either mentions it — so nothing needs declaring
 *  up front. This record only carries overrides for the two things a
 *  heuristic cannot know: how fast a delay costs you, and what an agent may
 *  do for this client without asking first. */
const clientPolicySchema = z.object({
  /** Display name. Defaults to the client id. */
  name: z.string().optional(),
  /** "client" is someone who is waiting on you and can be let down; "own"
   *  is your own product; "internal" is machinery with no external clock. */
  kind: z.enum(["client", "internal", "own"]).optional(),
  /** How long a wait may last before it starts costing: "4h", "90m", "2d".
   *  Unset means no external clock, so delay is flat. */
  respondWithin: z.string().optional(),
  /** Capabilities an agent may exercise unattended. "*" means all. Ignored
   *  for kind "client" — see mayProceedUnattended(). */
  standing: z.array(z.string()).default([]),
})

export const businessConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** The company's name. The Hub does not group waiting items by it. */
  name: z.string().min(1).max(100).optional(),
  timezone: z.string().default("UTC"),
  /** Where the business layer posts. Required once `enabled` is on; an org
   *  chart alone (the Org view, `agentx business orgchart`) needs none. */
  mainChannel: channelRefSchema.optional(),
  workSource: workSourceSchema.default({ type: "backlog", path: ".agentx/backlog.md" }),
  roles: z.record(z.string(), roleSchema).default({}),
  orgChart: z.record(z.string(), orgEntrySchema).default({}),
  /** Typed relations between org members (#1418): `agent:<id>` or
   *  `person:<id>`, a bare id being an agent. An orgChart `reportsTo` is
   *  read as `reports-to`, so it needs no entry here. See relations.ts. */
  relations: z.array(relationSchema).default([]),
  /** People placed in the org chart (#1420), keyed by an id from the
   *  top-level `people` list, with the role they hold (a key of `roles`).
   *  A person named in a relation is in the chart without an entry here. */
  orgPeople: z.record(z.string(), z.object({ role: z.string().optional() })).default({}),
  /** Departments (#1681): org members grouped under a name and a head, refs
   *  written like relations. They group cards on the chart and change no
   *  reporting line. See departments.ts. */
  departments: z.record(z.string(), z.object({
    /** Shown on the Org page; the department's key when unset. */
    name: z.string().min(1).optional(),
    head: z.string().min(1).optional(),
    members: z.array(z.string().min(1)).default([]),
    /** Members whose home is another department and who also work in this
     *  one (the owner 11-01). Shown in this box only; chart and band use the home. */
    alsoMembers: z.array(z.string().min(1)).optional(),
  })).default({}),
  /** Per-project metadata. Phase 3 — defaults to empty array, so
   *  existing agentx.json files validate without modification. */
  projects: z.array(projectSchema).default([]),
  /** Maps free-text chat senders to a client/project so the activity
   *  graph can attribute Telegram/WhatsApp/etc. to the right client
   *  instead of the catch-all "internal" bucket. */
  contactMap: z.array(contactMapSchema).default([]),
  /** Overrides for derived clients. Keyed by client id; absent entries get
   *  defaults, so this stays empty until you need a clock or an
   *  authorization. */
  clients: z.record(z.string(), clientPolicySchema).default({}),
  /** Work-tick cadence in minutes during business hours. Default 15. */
  workTickMinutes: z.number().int().min(1).max(60).default(15),
  /** Max queue depth for an idle agent before skipping the work tick (avoids piling up). */
  idleQueueThreshold: z.number().int().min(0).default(0),
  /** Standup-tick gating + plan-driven priorities. The day-cycle's morning
   *  STANDUP used to fire unconditionally per agent — operators reported it
   *  as "mechanical" because it dispatched a Claude turn even when no human
   *  had set a plan for the day. Now: the cycle reads
   *  .agentx/plans/<date>.md (day → week → month fallback) and either
   *  injects the plan as standup priorities, or posts a "no plan today"
   *  notification to mainChannel and dispatches no agent. */
  standup: z.object({
    /** Master switch. When false, fireStandup is a no-op (silent). */
    enabled: z.boolean().default(true),
    /** Plans directory, relative to the daemon CWD. */
    plansDir: z.string().default(".agentx/plans"),
    /** Hard ceiling on how many agents the standup tick can dispatch in a
     *  single morning — guards against an org-chart misconfiguration
     *  fanning out to dozens of Claude calls before anyone notices. */
    maxAgentsPerDay: z.number().int().min(1).max(100).default(20),
    /** When true, even with a plan present the cycle won't dispatch — only
     *  posts the resolved plan to mainChannel for human review. Useful as
     *  a kill-switch while iterating on plan formats. */
    dryRun: z.boolean().default(false),
  }).default({}),
}).superRefine((b, ctx) => {
  if (b.enabled && !b.mainChannel) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["mainChannel"], message: "Required when business.enabled is true" })
  }
})

export type BusinessConfig = z.infer<typeof businessConfigSchema>
export type BusinessRole = z.infer<typeof roleSchema>
export type BusinessOrgEntry = z.infer<typeof orgEntrySchema>
export type BusinessSchedule = z.infer<typeof scheduleSchema>
export type BusinessWorkSource = z.infer<typeof workSourceSchema>
export type BusinessChannelRef = z.infer<typeof channelRefSchema>
export type BusinessProject = z.infer<typeof projectSchema>
