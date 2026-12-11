import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "fs"
import { resolve } from "path"
import { resolveDaemonRoot } from "@/utils/daemon-root"

// --- Token usage tracker ---
// Tracks token usage per agent per day with cache-aware, tier-aware cost
// calculation. Persisted to .agentx/usage/{YYYY-MM-DD}.json.
//
// Design notes:
//   - Pricing is per-model-FAMILY (opus/sonnet/haiku). Exact model name
//     variants map via getModelFamily(). Override the table by dropping
//     .agentx/pricing/custom.json (same shape) — merged over defaults at
//     construction, lets operators adjust without a rebuild.
//   - Anthropic bills 1.5× input/output when a single request's total input
//     (input + cacheCreate + cacheRead) exceeds 200K tokens. We split each
//     recorded task into tier1/tier2 buckets and bill them separately so
//     long-context sessions are not undercounted.
//   - Per-channel breakdowns let operators see "GitLab drove 70% of today's
//     spend" — the lever for channel-specific session + context tuning.
//   - Session tracking (unique chatId:channel pairs seen today per agent)
//     gives an avg-tasks-per-session proxy — when it spikes, it's usually
//     retry/clarification chains, a signal the context budget or model
//     capability is under-sized for that traffic.

// Anthropic pricing per million tokens (as of April 2026, 5-min ephemeral).
// Keys here must match getModelFamily() output.
//
// IMPORTANT: Opus 4.6 is 3× cheaper than Opus 4.1. Haiku 4.5 is more expensive
// than Haiku 3.5. Our getModelFamily() resolves the exact version so the cost
// report matches what Anthropic actually bills. Source: LiteLLM pricing cache
// at ~/.cache/codeburn/litellm-pricing.json + codeburn/src/models.ts.
//
// Cache multipliers (consistent across all models):
//   cache write (5-min ephemeral) = 1.25 × input
//   cache read                    = 0.10 × input
export const CACHE_AWARE_PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheCreate: number }> = {
  // Fable 5.1 / 5 — $10/$50 per MTok
  "claude-fable":     { input: 10,   output: 50,   cacheRead: 1,     cacheCreate: 12.5 },
  // Opus 5 / 4.8 / 4.7 / 4.6 / 4.5 — $5/$25 per MTok
  "claude-opus-5":    { input: 5,    output: 25,   cacheRead: 0.5,   cacheCreate: 6.25 },
  "claude-opus-4-8":  { input: 5,    output: 25,   cacheRead: 0.5,   cacheCreate: 6.25 },
  "claude-opus-4-7":  { input: 5,    output: 25,   cacheRead: 0.5,   cacheCreate: 6.25 },
  "claude-opus-4-6":  { input: 5,    output: 25,   cacheRead: 0.5,   cacheCreate: 6.25 },
  "claude-opus-4-5":  { input: 5,    output: 25,   cacheRead: 0.5,   cacheCreate: 6.25 },
  // Opus 4.1 and earlier — $15/$75 per MTok (legacy, keep for historical runs)
  "claude-opus":      { input: 15,   output: 75,   cacheRead: 1.5,   cacheCreate: 18.75 },
  // Sonnet 5 — $2/$10 per MTok
  "claude-sonnet-5":  { input: 2,    output: 10,   cacheRead: 0.2,   cacheCreate: 2.5 },
  // Sonnet 4.6 / 4.5 — $3/$15 per MTok
  "claude-sonnet":    { input: 3,    output: 15,   cacheRead: 0.3,   cacheCreate: 3.75 },
  // Haiku 4.5 — $1/$5 per MTok (more expensive than Haiku 3.5)
  "claude-haiku":     { input: 1,    output: 5,    cacheRead: 0.1,   cacheCreate: 1.25 },
}

// List prices of other providers' API models, per million tokens (checked
// 2026-10-25 against public price lists). Used for budgets only (#1290):
// getModelFamily() never returns these keys, so the usage report is
// unchanged. A key matches a model id that equals it or continues with "-"
// (a dated snapshot or variant), longest key first: "gpt-5-mini-2025-08-07"
// is "gpt-5-mini", "gpt-5.5" matches nothing and stays unpriced. Add a model
// the same way in .agentx/pricing/custom.json. Neither provider charges for
// writing the cache, so cacheCreate is the input rate.
export const API_MODEL_PRICING: typeof CACHE_AWARE_PRICING = {
  // OpenAI
  "gpt-5":                 { input: 1.25, output: 10,   cacheRead: 0.125, cacheCreate: 1.25 },
  "gpt-5.1":               { input: 1.25, output: 10,   cacheRead: 0.125, cacheCreate: 1.25 },
  "gpt-5-mini":            { input: 0.25, output: 2,    cacheRead: 0.025, cacheCreate: 0.25 },
  "gpt-5-nano":            { input: 0.05, output: 0.4,  cacheRead: 0.005, cacheCreate: 0.05 },
  "gpt-4.1":               { input: 2,    output: 8,    cacheRead: 0.5,   cacheCreate: 2 },
  "gpt-4.1-mini":          { input: 0.4,  output: 1.6,  cacheRead: 0.1,   cacheCreate: 0.4 },
  "gpt-4.1-nano":          { input: 0.1,  output: 0.4,  cacheRead: 0.025, cacheCreate: 0.1 },
  "gpt-4o":                { input: 2.5,  output: 10,   cacheRead: 1.25,  cacheCreate: 2.5 },
  "gpt-4o-mini":           { input: 0.15, output: 0.6,  cacheRead: 0.075, cacheCreate: 0.15 },
  "o3":                    { input: 2,    output: 8,    cacheRead: 0.5,   cacheCreate: 2 },
  "o4-mini":               { input: 1.1,  output: 4.4,  cacheRead: 0.275, cacheCreate: 1.1 },
  // Google (prompts up to 200K tokens)
  "gemini-2.5-pro":        { input: 1.25, output: 10,   cacheRead: 0.125, cacheCreate: 1.25 },
  "gemini-2.5-flash":      { input: 0.3,  output: 2.5,  cacheRead: 0.03,  cacheCreate: 0.3 },
  "gemini-2.5-flash-lite": { input: 0.1,  output: 0.4,  cacheRead: 0.01,  cacheCreate: 0.1 },
  "gemini-3-flash":        { input: 0.5,  output: 3,    cacheRead: 0.05,  cacheCreate: 0.5 },
  "gemini-3.1-pro":        { input: 2,    output: 12,   cacheRead: 0.2,   cacheCreate: 2 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5,  cacheRead: 0.025, cacheCreate: 0.25 },
}

/** Claude and API list prices together: the table before any override. */
const DEFAULT_PRICING: typeof CACHE_AWARE_PRICING = { ...CACHE_AWARE_PRICING, ...API_MODEL_PRICING }

export const isClaudeModel = (model: string): boolean => /claude|fable|mythos|opus|sonnet|haiku/i.test(model)

/**
 * The key of `table` that prices a non-Claude model, or null. Matches the
 * whole id or a "-" continuation, after any "provider/" prefix, longest
 * key first.
 */
export function apiModelFamily(model: string, table: typeof CACHE_AWARE_PRICING = DEFAULT_PRICING): string | null {
  if (isClaudeModel(model)) return null
  const id = model.toLowerCase().replace(/^.*\//, "")
  let best: string | null = null
  for (const key of Object.keys(table)) {
    if (key.startsWith("claude-")) continue
    if ((id === key || id.startsWith(`${key}-`)) && (!best || key.length > best.length)) best = key
  }
  return best
}

/** Per-request input size (input + cacheCreate + cacheRead) above this
 *  threshold triggers Anthropic's extended-context tier: all four rates
 *  get multiplied. Applies to Opus 4.x and Sonnet 4.x 1M variants. */
export const CONTEXT_TIER_THRESHOLD = 200_000
export const TIER2_MULTIPLIER = 1.5

/** Map a model id onto a pricing family.
 *
 *  Version matching is explicit and most-specific-first. Getting this wrong
 *  is not a rounding error: an Opus id that falls through to the legacy
 *  4.1 family is priced at $15/$75 instead of $5/$25 and every cost figure
 *  derived from it is inflated 3×. That is exactly what happened to the
 *  whole fleet once it moved to claude-opus-5 — "opus" matched, no version
 *  branch did, and the legacy fallback caught it silently.
 *
 *  So an UNRECOGNISED Opus version now resolves to the current $5/$25 tier
 *  rather than the legacy one. Every Opus from 4.5 onward has been $5/$25;
 *  treating tomorrow's release as 4.1-era is the more likely and more
 *  expensive mistake, and the genuinely old ids still match explicitly. */
export function getModelFamily(model: string): string {
  const lower = model.toLowerCase()
  const has = (...needles: string[]) => needles.some((n) => lower.includes(n))

  if (has("fable", "mythos")) return "claude-fable"

  if (lower.includes("opus")) {
    if (has("opus-5", "opus5", "opus-5-")) return "claude-opus-5"
    if (has("4-8", "4.8")) return "claude-opus-4-8"
    if (has("4-7", "4.7")) return "claude-opus-4-7"
    if (has("4-6", "4.6")) return "claude-opus-4-6"
    if (has("4-5", "4.5")) return "claude-opus-4-5"
    // Named legacy generations, which really are $15/$75.
    if (has("4-1", "4.1", "opus-3", "opus3", "-3-")) return "claude-opus"
    // Unknown/new Opus — assume the current tier, not the legacy one.
    return "claude-opus-5"
  }

  if (lower.includes("haiku")) return "claude-haiku"
  if (has("sonnet-5", "sonnet5")) return "claude-sonnet-5"
  return "claude-sonnet"
}

/**
 * Whether `model` is one the pricing table really prices. getModelFamily()
 * maps every unknown model to Sonnet, which is fine for a display estimate
 * but not for spend that pauses an agent (#1162): a local, Codex or Gemini
 * model must not be charged Claude rates. No model counts only on the
 * claude-code tier, whose engine is Claude. Other providers' API models
 * count when the table lists them (#1290); local models never do.
 */
export function isPricedModel(model: string | undefined, tier?: string, table: typeof CACHE_AWARE_PRICING = DEFAULT_PRICING): boolean {
  if (!model) return tier === "claude-code"
  return isClaudeModel(model) || apiModelFamily(model, table) !== null
}

export interface ChannelUsage {
  tasks: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
  tier2InputTokens: number
  tier2OutputTokens: number
  tier2CacheReadTokens: number
  tier2CacheCreateTokens: number
  totalDuration: number
  errors: number
}

export interface AgentUsage {
  tasks: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
  /** Tokens from requests whose input crossed CONTEXT_TIER_THRESHOLD (billed at
   *  TIER2_MULTIPLIER × normal rate). Kept separate from the tier1 buckets so
   *  cost math stays honest when a session accumulates past 200K. */
  tier2InputTokens?: number
  tier2OutputTokens?: number
  tier2CacheReadTokens?: number
  tier2CacheCreateTokens?: number
  totalDuration: number
  errors: number
  model?: string
  /** Per-channel breakdown so we can attribute cost to Telegram vs GitLab vs WhatsApp. */
  byChannel?: Record<string, ChannelUsage>
  /** Unique session identifiers (channel:chatId) this agent participated in
   *  today. Used to derive avg tasks/session. Capped at 500 entries to keep
   *  the daily JSON small. */
  sessionKeys?: string[]
}

export interface DailyUsage {
  date: string
  agents: Record<string, AgentUsage>
}

export interface DailyReport {
  date: string
  totalTasks: number
  totalInput: number
  totalOutput: number
  totalCacheRead: number
  totalCacheCreate: number
  totalCost: number
  topAgent: string
  topCost: number
  agentCosts: Record<string, number>
  /** Per-agent avg tasks/session — high values suggest retry chains. */
  agentSessionStats: Record<string, { sessions: number; avgTasksPerSession: number }>
  /** Aggregate cost by channel across all agents. */
  byChannel: Record<string, number>
}

/** Shape of a per-request usage report coming from the runtime. Keeps the
 *  record() signature tidy and lets callers opt into tier2 accounting. */
export interface TaskUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
}

/** One API call's usage, with the model that answered it and whether a
 *  subagent made it (the stream event's `parent_tool_use_id`). The cost
 *  signals judge the main thread only (#1995). */
export interface CallUsage extends TaskUsage {
  model?: string
  sub?: boolean
}

/** Keep one usage per API call from a Claude message envelope
 *  (`{ id, model, usage }`). The stream repeats a message once per content
 *  block, each with the same id, so the last event per id wins (#1994).
 *  `parentToolUseId` is set on a subagent's events. */
export function noteCallUsage(calls: Map<string, CallUsage>, message: any, parentToolUseId?: unknown): void {
  const u = message?.usage
  if (!u) return
  calls.set(typeof message.id === "string" ? message.id : `call-${calls.size}`, {
    inputTokens: u.input_tokens || 0,
    outputTokens: u.output_tokens || 0,
    cacheReadTokens: u.cache_read_input_tokens || 0,
    cacheCreateTokens: u.cache_creation_input_tokens || 0,
    ...(typeof message.model === "string" && message.model ? { model: message.model } : {}),
    ...(parentToolUseId ? { sub: true } : {}),
  })
}

/** Split a run's TaskUsage into tier1 and tier2 buckets. The provider bills
 *  the long-context rate per call, on calls whose input (input + cacheRead +
 *  cacheCreate) passes CONTEXT_TIER_THRESHOLD; output inherits its call's
 *  tier. With `calls` (per-call usage, Claude Code stream paths) only those
 *  calls go to tier2, capped at the run totals, and the rest of the totals
 *  stays tier1 (#1994). Without per-call usage (JSON output, other runtimes)
 *  the run's summed input decides for the whole run, which over-counts tier2
 *  for runs of many small calls. Returned as a flat object so callers can
 *  spread it directly into bus payloads or DB writes. */
export function splitTaskUsageByTier(u: TaskUsage, calls?: TaskUsage[]): {
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreateTokens: number
  tier2InputTokens: number; tier2OutputTokens: number; tier2CacheReadTokens: number; tier2CacheCreateTokens: number
} {
  const none: TaskUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0 }
  const isTier2 = (c: TaskUsage) => c.inputTokens + c.cacheReadTokens + c.cacheCreateTokens > CONTEXT_TIER_THRESHOLD
  const t2 = calls?.length
    ? calls.filter(isTier2).reduce((s, c) => ({
        inputTokens: s.inputTokens + c.inputTokens,
        outputTokens: s.outputTokens + c.outputTokens,
        cacheReadTokens: s.cacheReadTokens + c.cacheReadTokens,
        cacheCreateTokens: s.cacheCreateTokens + c.cacheCreateTokens,
      }), none)
    : isTier2(u) ? u : none
  const i2 = Math.min(t2.inputTokens, u.inputTokens)
  const o2 = Math.min(t2.outputTokens, u.outputTokens)
  const cr2 = Math.min(t2.cacheReadTokens, u.cacheReadTokens)
  const cw2 = Math.min(t2.cacheCreateTokens, u.cacheCreateTokens)
  return {
    inputTokens: u.inputTokens - i2, outputTokens: u.outputTokens - o2,
    cacheReadTokens: u.cacheReadTokens - cr2, cacheCreateTokens: u.cacheCreateTokens - cw2,
    tier2InputTokens: i2, tier2OutputTokens: o2, tier2CacheReadTokens: cr2, tier2CacheCreateTokens: cw2,
  }
}

/**
 * The usage folder the daemon writes, the same from any working folder: a CLI
 * reader run from ~ or /tmp used to read `<cwd>/.agentx/usage` and find
 * nothing (agentx#3234).
 */
export function usageDir(opts?: Parameters<typeof resolveDaemonRoot>[0]): string {
  return resolve(resolveDaemonRoot(opts), ".agentx", "usage")
}

const SESSION_KEYS_MAX = 500
const PRICING_OVERRIDE_PATH = ".agentx/pricing/custom.json"

export class TokenTracker {
  private dir: string
  private cache: DailyUsage | null = null
  private pricing: typeof CACHE_AWARE_PRICING

  /** Readers pass `{ create: false }`: reading must not make the folder. */
  constructor(baseDir: string = usageDir(), opts: { create?: boolean } = {}) {
    this.dir = baseDir
    if (opts.create !== false) mkdirSync(this.dir, { recursive: true })
    this.pricing = loadPricingWithOverrides()
  }

  /** Returns the active pricing table (hardcoded defaults with any per-model
   *  overrides merged in). Useful for UI / debugging. */
  getPricing(): typeof CACHE_AWARE_PRICING {
    return this.pricing
  }

  /**
   * Calculate cost for a slice of usage. Accepts either a full AgentUsage or
   * a narrowed ChannelUsage — both expose the same token buckets we price on.
   * Tier2 tokens are billed at TIER2_MULTIPLIER × the normal rate.
   */
  static calculateCost(usage: AgentUsage | ChannelUsage, model?: string, pricingTable: typeof CACHE_AWARE_PRICING = CACHE_AWARE_PRICING): number {
    const family = getModelFamily(model || (usage as AgentUsage).model || "claude-sonnet")
    const p = pricingTable[family] || pricingTable["claude-sonnet"]
    const tier2In = (usage as any).tier2InputTokens || 0
    const tier2Out = (usage as any).tier2OutputTokens || 0
    const tier2CR = (usage as any).tier2CacheReadTokens || 0
    const tier2CW = (usage as any).tier2CacheCreateTokens || 0

    const tier1 =
      ((usage.inputTokens || 0) / 1_000_000) * p.input +
      ((usage.outputTokens || 0) / 1_000_000) * p.output +
      ((usage.cacheReadTokens || 0) / 1_000_000) * p.cacheRead +
      ((usage.cacheCreateTokens || 0) / 1_000_000) * p.cacheCreate

    const tier2 =
      (tier2In / 1_000_000) * p.input +
      (tier2Out / 1_000_000) * p.output +
      (tier2CR / 1_000_000) * p.cacheRead +
      (tier2CW / 1_000_000) * p.cacheCreate

    return tier1 + tier2 * TIER2_MULTIPLIER
  }

  /**
   * Instance-level cost calculation — uses the tracker's resolved pricing
   * table so any custom override file is honored. Prefer this over the
   * static variant when available.
   */
  cost(usage: AgentUsage | ChannelUsage, model?: string): number {
    return TokenTracker.calculateCost(usage, model, this.pricing)
  }

  /**
   * What one run cost at list price, for budgets (#1162, #1290): Claude
   * models through cost(), other providers' API models at their flat rate
   * (no long-prompt surcharge), undefined for a model with no price.
   */
  runCost(usage: TaskUsage, model: string | undefined, tier?: string, calls?: TaskUsage[]): number | undefined {
    if (!isPricedModel(model, tier, this.pricing)) return undefined
    const family = model ? apiModelFamily(model, this.pricing) : null
    if (!family) return this.cost({ tasks: 1, totalDuration: 0, errors: 0, ...splitTaskUsageByTier(usage, calls) }, model)
    const p = this.pricing[family]
    return ((usage.inputTokens || 0) * p.input +
      (usage.outputTokens || 0) * p.output +
      (usage.cacheReadTokens || 0) * p.cacheRead +
      (usage.cacheCreateTokens || 0) * p.cacheCreate) / 1_000_000
  }

  /**
   * Record a task execution with real or estimated token counts.
   *
   * `channel` attributes the cost to a surface (telegram/gitlab/whatsapp/cron).
   * `sessionKey` is an opaque "this chat on this day" identifier — we use it
   * to count unique sessions so an avg-tasks-per-session metric falls out.
   */
  record(
    agentId: string,
    duration: number,
    realUsage?: TaskUsage,
    messageLength?: number,
    responseLength?: number,
    error?: boolean,
    model?: string,
    channel?: string,
    sessionKey?: string,
    calls?: TaskUsage[],
  ): void {
    const daily = this.today()
    const agent = daily.agents[agentId] || {
      tasks: 0, inputTokens: 0, outputTokens: 0,
      cacheReadTokens: 0, cacheCreateTokens: 0,
      tier2InputTokens: 0, tier2OutputTokens: 0,
      tier2CacheReadTokens: 0, tier2CacheCreateTokens: 0,
      totalDuration: 0, errors: 0, byChannel: {}, sessionKeys: [],
    }

    agent.tasks++
    agent.totalDuration += duration
    if (model) agent.model = model

    // Split into tier1/tier2 per call where per-call usage exists, else
    // per run (splitTaskUsageByTier). Estimated paths (no realUsage) are
    // always tier1 — they're too small to reach the threshold.
    let i1 = 0, o1 = 0, cr1 = 0, cw1 = 0, i2 = 0, o2 = 0, cr2 = 0, cw2 = 0
    if (realUsage) {
      const s = splitTaskUsageByTier(realUsage, calls)
      i1 = s.inputTokens; o1 = s.outputTokens; cr1 = s.cacheReadTokens; cw1 = s.cacheCreateTokens
      i2 = s.tier2InputTokens; o2 = s.tier2OutputTokens; cr2 = s.tier2CacheReadTokens; cw2 = s.tier2CacheCreateTokens
    } else if (messageLength !== undefined && responseLength !== undefined) {
      i1 = Math.ceil(messageLength / 4)
      o1 = Math.ceil(responseLength / 4)
    }

    agent.inputTokens += i1
    agent.outputTokens += o1
    agent.cacheReadTokens += cr1
    agent.cacheCreateTokens += cw1
    agent.tier2InputTokens = (agent.tier2InputTokens || 0) + i2
    agent.tier2OutputTokens = (agent.tier2OutputTokens || 0) + o2
    agent.tier2CacheReadTokens = (agent.tier2CacheReadTokens || 0) + cr2
    agent.tier2CacheCreateTokens = (agent.tier2CacheCreateTokens || 0) + cw2

    if (error) agent.errors++

    // Per-channel attribution. Unknown channel falls into "other".
    if (!agent.byChannel) agent.byChannel = {}
    const chKey = (channel || "other").toLowerCase()
    const ch = agent.byChannel[chKey] || {
      tasks: 0, inputTokens: 0, outputTokens: 0,
      cacheReadTokens: 0, cacheCreateTokens: 0,
      tier2InputTokens: 0, tier2OutputTokens: 0,
      tier2CacheReadTokens: 0, tier2CacheCreateTokens: 0,
      totalDuration: 0, errors: 0,
    }
    ch.tasks++
    ch.totalDuration += duration
    ch.inputTokens += i1; ch.outputTokens += o1
    ch.cacheReadTokens += cr1; ch.cacheCreateTokens += cw1
    ch.tier2InputTokens += i2; ch.tier2OutputTokens += o2
    ch.tier2CacheReadTokens += cr2; ch.tier2CacheCreateTokens += cw2
    if (error) ch.errors++
    agent.byChannel[chKey] = ch

    // Session tracking — dedup sessions by opaque key (normally channel:chatId).
    if (sessionKey) {
      if (!agent.sessionKeys) agent.sessionKeys = []
      if (!agent.sessionKeys.includes(sessionKey)) {
        agent.sessionKeys.push(sessionKey)
        if (agent.sessionKeys.length > SESSION_KEYS_MAX) {
          agent.sessionKeys.splice(0, agent.sessionKeys.length - SESSION_KEYS_MAX)
        }
      }
    }

    daily.agents[agentId] = agent
    this.save(daily)
  }

  /**
   * Get today's usage summary.
   */
  today(): DailyUsage {
    const date = new Date().toISOString().slice(0, 10)

    if (this.cache?.date === date) return this.cache

    const path = this.filePath(date)
    if (existsSync(path)) {
      try {
        this.cache = JSON.parse(readFileSync(path, "utf-8"))
        return this.cache!
      } catch {}
    }

    this.cache = { date, agents: {} }
    return this.cache
  }

  /**
   * Get usage for a specific date.
   */
  getDate(date: string): DailyUsage | null {
    const path = this.filePath(date)
    if (!existsSync(path)) return null
    try {
      return JSON.parse(readFileSync(path, "utf-8"))
    } catch {
      return null
    }
  }

  /**
   * Generate a daily cost report for a given date. Includes per-agent,
   * per-channel costs and session statistics.
   */
  generateDailyReport(date?: string): DailyReport | null {
    const targetDate = date || new Date().toISOString().slice(0, 10)
    const usage = this.getDate(targetDate)
    if (!usage) return null

    let totalTasks = 0, totalInput = 0, totalOutput = 0
    let totalCacheRead = 0, totalCacheCreate = 0, totalCost = 0
    let topAgent = "", topCost = 0
    const agentCosts: Record<string, number> = {}
    const agentSessionStats: Record<string, { sessions: number; avgTasksPerSession: number }> = {}
    const byChannel: Record<string, number> = {}

    for (const [id, agent] of Object.entries(usage.agents)) {
      const cost = this.cost(agent)
      agentCosts[id] = cost
      totalTasks += agent.tasks
      totalInput += (agent.inputTokens || 0) + (agent.tier2InputTokens || 0)
      totalOutput += (agent.outputTokens || 0) + (agent.tier2OutputTokens || 0)
      totalCacheRead += (agent.cacheReadTokens || 0) + (agent.tier2CacheReadTokens || 0)
      totalCacheCreate += (agent.cacheCreateTokens || 0) + (agent.tier2CacheCreateTokens || 0)
      totalCost += cost
      if (cost > topCost) { topCost = cost; topAgent = id }

      const sessions = agent.sessionKeys?.length || 0
      agentSessionStats[id] = {
        sessions,
        avgTasksPerSession: sessions > 0 ? agent.tasks / sessions : agent.tasks,
      }

      for (const [chKey, ch] of Object.entries(agent.byChannel || {})) {
        const chCost = this.cost(ch, agent.model)
        byChannel[chKey] = (byChannel[chKey] || 0) + chCost
      }
    }

    return {
      date: targetDate, totalTasks, totalInput, totalOutput,
      totalCacheRead, totalCacheCreate, totalCost, topAgent, topCost, agentCosts,
      agentSessionStats, byChannel,
    }
  }

  /**
   * Append a daily report row to TOKEN_COSTS.md. Adds channel + session
   * breakdown inline for at-a-glance spend attribution.
   */
  appendToTokenCosts(report: DailyReport, filePath?: string): void {
    const file = filePath || resolve(process.cwd(), ".agentx/TOKEN_COSTS.md")
    const fmt = (n: number) => n < 0.01 ? n.toFixed(4) : n.toFixed(2)
    const fmtTok = (n: number) =>
      n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` :
      n >= 1_000 ? `${(n / 1_000).toFixed(0)}K` :
      String(n)

    const agentBreakdown = Object.entries(report.agentCosts)
      .sort(([, a], [, b]) => b - a)
      .map(([id, cost]) => {
        const stats = report.agentSessionStats[id]
        const sessTag = stats && stats.sessions > 0 ? ` (${stats.sessions}s, ${stats.avgTasksPerSession.toFixed(1)}t/s)` : ""
        return `${id}: $${fmt(cost)}${sessTag}`
      })
      .join(", ")

    const channelBreakdown = Object.entries(report.byChannel)
      .sort(([, a], [, b]) => b - a)
      .map(([ch, cost]) => `${ch}: $${fmt(cost)}`)
      .join(", ")

    const row = `| ${report.date} | ${report.totalTasks} | ${fmtTok(report.totalInput)} | ${fmtTok(report.totalOutput)} | ${fmtTok(report.totalCacheRead)} | ${fmtTok(report.totalCacheCreate)} | $${fmt(report.totalCost)} | ${agentBreakdown} | ${channelBreakdown} |`

    if (!existsSync(file)) {
      const header =
        "# Token Costs\n\n" +
        "Daily token cost tracking. Auto-appended at midnight, host time.\n" +
        "Agent breakdown: `agent: $cost (Ns, T.Tt/s)` — sessions, tasks/session.\n\n" +
        "| Date | Tasks | Input | Output | Cache R | Cache W | Cost | Per Agent | Per Channel |\n" +
        "|------|-------|-------|--------|---------|---------|------|-----------|-------------|\n"
      writeFileSync(file, header + row + "\n")
    } else {
      appendFileSync(file, row + "\n")
    }
  }

  /**
   * Return true if TOKEN_COSTS.md already has a row for `date`. Lets callers
   * skip duplicate appends after daemon restarts or timer-edge double fires.
   */
  hasTokenCostsEntry(date: string, filePath?: string): boolean {
    const file = filePath || resolve(process.cwd(), ".agentx/TOKEN_COSTS.md")
    if (!existsSync(file)) return false
    try {
      const content = readFileSync(file, "utf-8")
      // Rows look like: `| 2026-04-18 | ...`
      return new RegExp(`^\\|\\s*${date}\\s*\\|`, "m").test(content)
    } catch {
      return false
    }
  }

  /**
   * Find the most recent date already logged to TOKEN_COSTS.md (YYYY-MM-DD).
   * Returns null when the file doesn't exist or has no rows.
   */
  lastTokenCostsDate(filePath?: string): string | null {
    const file = filePath || resolve(process.cwd(), ".agentx/TOKEN_COSTS.md")
    if (!existsSync(file)) return null
    try {
      const content = readFileSync(file, "utf-8")
      const dates = content.match(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|/gm) ?? []
      if (dates.length === 0) return null
      // Extract the date portion and pick the max — rows can be out of order
      // after a catch-up, so don't rely on file order.
      const parsed = dates
        .map((m) => m.match(/(\d{4}-\d{2}-\d{2})/)?.[1])
        .filter((d): d is string => !!d)
      parsed.sort()
      return parsed[parsed.length - 1] ?? null
    } catch {
      return null
    }
  }

  /**
   * Append reports for any days between (lastLogged + 1) and `throughDate`
   * that have usage on disk but no row in TOKEN_COSTS.md. Idempotent —
   * safe to call on every daemon startup. Bounded to `maxDays` to avoid
   * a stalled daemon backfilling a year's worth on first start.
   *
   * Returns the list of dates actually appended, for logging.
   */
  catchUpTokenCosts(
    throughDate: string,
    opts: { maxDays?: number; filePath?: string } = {},
  ): string[] {
    const maxDays = opts.maxDays ?? 30
    const appended: string[] = []

    const last = this.lastTokenCostsDate(opts.filePath)
    // Walk backward from throughDate, collecting dates to fill. Stop at the
    // last-logged date (exclusive) or after maxDays, whichever comes first.
    const candidates: string[] = []
    const cursor = new Date(`${throughDate}T00:00:00Z`)
    for (let i = 0; i < maxDays; i++) {
      const date = cursor.toISOString().slice(0, 10)
      if (last && date <= last) break
      candidates.push(date)
      cursor.setUTCDate(cursor.getUTCDate() - 1)
    }
    // Oldest-first so the file stays chronological.
    candidates.reverse()

    for (const date of candidates) {
      if (this.hasTokenCostsEntry(date, opts.filePath)) continue
      const report = this.generateDailyReport(date)
      if (!report || report.totalTasks === 0) continue
      this.appendToTokenCosts(report, opts.filePath)
      appended.push(date)
    }
    return appended
  }

  /**
   * Get summary across last N days.
   */
  summary(days: number = 7): {
    totalTasks: number
    totalTokens: number
    totalInput: number
    totalOutput: number
    totalCacheRead: number
    totalCacheCreate: number
    cacheHitRatio: number
    totalErrors: number
    totalCost: number
    byAgent: Record<string, { tasks: number; input: number; output: number; cacheRead: number; cacheCreate: number; total: number; avgDuration: number; cost: number }>
    byChannel: Record<string, { tasks: number; cost: number }>
    sessionStats: Record<string, { sessions: number; avgTasksPerSession: number }>
  } {
    let totalTasks = 0
    let totalInput = 0
    let totalOutput = 0
    let totalCacheRead = 0
    let totalCacheCreate = 0
    let totalErrors = 0
    let totalCost = 0
    const byAgent: Record<string, { tasks: number; input: number; output: number; cacheRead: number; cacheCreate: number; total: number; avgDuration: number; totalDuration: number; cost: number; model?: string; sessions: number }> = {}
    const byChannel: Record<string, { tasks: number; cost: number }> = {}

    for (let i = 0; i < days; i++) {
      const date = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10)
      const usage = this.getDate(date)
      if (!usage) continue

      for (const [id, agent] of Object.entries(usage.agents)) {
        const cost = this.cost(agent)
        totalTasks += agent.tasks
        const agentInput = (agent.inputTokens || 0) + (agent.tier2InputTokens || 0)
        const agentOutput = (agent.outputTokens || 0) + (agent.tier2OutputTokens || 0)
        const agentCR = (agent.cacheReadTokens || 0) + (agent.tier2CacheReadTokens || 0)
        const agentCW = (agent.cacheCreateTokens || 0) + (agent.tier2CacheCreateTokens || 0)
        totalInput += agentInput
        totalOutput += agentOutput
        totalCacheRead += agentCR
        totalCacheCreate += agentCW
        totalErrors += agent.errors
        totalCost += cost

        const existing = byAgent[id] || { tasks: 0, input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0, avgDuration: 0, totalDuration: 0, cost: 0, sessions: 0 }
        existing.tasks += agent.tasks
        existing.input += agentInput
        existing.output += agentOutput
        existing.cacheRead += agentCR
        existing.cacheCreate += agentCW
        existing.total = existing.input + existing.output + existing.cacheRead + existing.cacheCreate
        existing.totalDuration += agent.totalDuration
        existing.avgDuration = existing.totalDuration / existing.tasks
        existing.cost += cost
        existing.sessions += agent.sessionKeys?.length || 0
        if (agent.model) existing.model = agent.model
        byAgent[id] = existing

        for (const [chKey, ch] of Object.entries(agent.byChannel || {})) {
          const chCost = this.cost(ch, agent.model)
          const acc = byChannel[chKey] || { tasks: 0, cost: 0 }
          acc.tasks += ch.tasks
          acc.cost += chCost
          byChannel[chKey] = acc
        }
      }
    }

    const totalTokens = totalInput + totalOutput + totalCacheRead + totalCacheCreate
    const cacheHitRatio = (totalCacheRead + totalCacheCreate) > 0
      ? totalCacheRead / (totalCacheRead + totalCacheCreate)
      : 0

    const sessionStats: Record<string, { sessions: number; avgTasksPerSession: number }> = {}
    for (const [id, a] of Object.entries(byAgent)) {
      sessionStats[id] = {
        sessions: a.sessions,
        avgTasksPerSession: a.sessions > 0 ? a.tasks / a.sessions : a.tasks,
      }
    }

    return { totalTasks, totalTokens, totalInput, totalOutput, totalCacheRead, totalCacheCreate, cacheHitRatio, totalErrors, totalCost, byAgent, byChannel, sessionStats }
  }

  private filePath(date: string): string {
    return resolve(this.dir, `${date}.json`)
  }

  private save(usage: DailyUsage): void {
    try {
      writeFileSync(this.filePath(usage.date), JSON.stringify(usage, null, 2))
    } catch {}
  }
}

/**
 * Load CACHE_AWARE_PRICING and merge any operator-supplied override. The
 * override file is optional; operators tweak rates (e.g. when Anthropic
 * publishes a price change) without rebuilding the daemon.
 */
export function loadPricingWithOverrides(
  overridePath: string = PRICING_OVERRIDE_PATH,
): typeof CACHE_AWARE_PRICING {
  const result = JSON.parse(JSON.stringify(DEFAULT_PRICING))
  try {
    const p = resolve(process.cwd(), overridePath)
    if (!existsSync(p)) return result
    const raw = JSON.parse(readFileSync(p, "utf-8"))
    for (const [family, rates] of Object.entries(raw)) {
      if (!result[family]) result[family] = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }
      Object.assign(result[family], rates as object)
    }
  } catch {
    // Malformed override file — stay with defaults rather than crash at boot.
  }
  return result
}
