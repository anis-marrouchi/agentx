// --- Agent Context Engine ---
//
// Structured, layered context with token budget management.
// Each context layer has a priority, max tokens, and rules.
//
// Layers (highest priority first):
//   1. Channel   — where the message came from + channel-specific rules
//   2. Scope     — group/personal/project + scope-specific constraints
//   3. Landscape — world model: team roster, channels, rules (cached at startup)
//   4. Identity  — who the agent is, what it can do
//   5. Intent    — what the user is asking about (extracted from message)
//   6. Artifacts — project, issue, MR, file references
//   7. History   — group conversation log or session history
//   8. Wiki      — relevant knowledge articles
//
// Token budget: each layer gets a max allocation. Total capped at configurable limit.
// Layers are rendered top-down; if budget exhausted, lower layers are truncated or skipped.

import { isNodeFact, NODE_FACT_STALE_TAG } from "./node-facts"
import { surfaceRules, type SurfacesConfig } from "@/situations/surfaces"
import { UNSOURCED_FIGURE_PROMPT } from "@/gates/unsourced-figure"
import { RETRACTION_PROMPT } from "@/gates/retraction"

/** A pinned memo written before #1531 may still carry a limit, reset or
 *  hold line; it is marked stale rather than shown as current. */
function markNodeFacts(memo: string): string {
  return memo.split("\n").map((line) => {
    if (!isNodeFact(line)) return line
    const m = line.match(/^(\s*[-*•]\s*)(.*)$/)
    return m ? `${m[1]}${NODE_FACT_STALE_TAG}${m[2]}` : `${NODE_FACT_STALE_TAG}${line}`
  }).join("\n")
}

export interface ContextLayer {
  name: string
  priority: number       // lower = higher priority (1 = most important)
  maxTokens: number      // max tokens for this layer
  content: string        // rendered text
  tags: string[]         // metadata tags for filtering/matching
  rules?: string[]       // constraints/instructions specific to this layer
  keep?: "head" | "tail" // which end survives a cut (default head)
}

export interface ContextConfig {
  /** Total token budget for all context combined (default: 4000) */
  totalBudget: number
  /** Per-layer budgets override (layer name -> max tokens) */
  layerBudgets?: Record<string, number>
}

const DEFAULT_CONFIG: ContextConfig = {
  totalBudget: 6000,
  layerBudgets: {
    channel: 350, // its [Rules] come last and must not be cut (#2467 item 12)
    scope: 200,
    landscape: 800,
    identity: 200,
    bootstrap: 500,
    references: 500,
    intent: 200,
    artifacts: 500,
    procedures: 400,
    "workflow-run": 200,
    memory: 400,
    history: 1200,
    "cross-chat": 800,
    // The wiki is the long-term store, so it gets the room and the
    // priority. Skills, procedures, patterns and memory are all derived
    // from it or staged into it; when the budget is tight they are the
    // ones that should shrink, not the source of truth. Until this was
    // inverted the wiki had the lowest priority of the five and half the
    // budget of skills, which is why agents read everything except it.
    wiki: 2500,
  },
}

// Rough estimate: 1 token ≈ 4 chars for English
const CHARS_PER_TOKEN = 4

export interface ContextInput {
  // Channel layer
  channel: string                    // "telegram", "whatsapp", "gitlab", "discord"
  /** #2083: "Surface: phone app, spoken, …" — set only when
   *  situations.surfaces.mode is active; in shadow it is logged, not sent. */
  surfaceLine?: string
  /** #2083: profile overrides from config, passed only in active mode. */
  surfaceProfiles?: SurfacesConfig["profiles"]
  channelScope?: "group" | "personal" | "project"
  /** Canonical chat id used by routing — telegram user/group id, github
   *  "owner/repo:issue:N", whatsapp jid, etc. Surfaced verbatim in the
   *  prompt so the agent can pass it back to /recall and /send without
   *  guessing. */
  chatId?: string

  // Bootstrap identity files (from workspace)
  bootstrapContext?: string          // from buildBootstrapContext()

  // Verified deterministic references (from references registry + recipes)
  references?: string                // from renderReferences()

  // Behavioral patterns (self-improving loop)
  patternContext?: string            // from PatternStore.buildContext()

  // Matched procedures (user-perspective SOPs — known-good step sequences)
  procedureContext?: string          // from renderProcedureContext()
  /** The workflow run this task is wrapped in (#858, workflows.required). */
  workflowRunContext?: string

  // Auto-injected skills (matched to current message)
  skillInjection?: string            // from getAutoInjectSkills()

  // Scope layer
  groupName?: string
  projectPath?: string               // "org/my-project"
  issueMR?: { type: string; iid: string; title: string }

  // Identity layer
  agentId: string
  agentName: string
  agentHandle?: string               // "@my_bot"
  systemPrompt?: string

  // Participants
  sender: string
  senderId?: string                  // platform user ID (e.g. Telegram user ID)
  senderUsername?: string            // platform username (e.g. @username)
  senderRole?: string                // "user", "agent:other-agent"
  senderVerified?: boolean           // false: a name a caller gave, not an agent of this machine (#2052)

  // Landscape (cached world model from LandscapeBuilder)
  landscape?: string

  // Channel meta (verified facts from the channel adapter — prevents hallucination)
  channelMeta?: {
    agents?: Array<{ id: string; name: string; handle?: string }>
    project?: string
    issue?: { type: string; iid: string; title: string }
    facts?: string[]
  }

  // Artifacts
  mediaPath?: string
  mediaType?: string
  /** The words of an audio file, when speech to text already wrote them (#3908). */
  mediaTranscript?: string
  replyToText?: string

  // Memory (persistent cross-session facts)
  memoryContext?: string              // from MemoryStore.buildContext()

  // History
  groupHistory?: string              // from GroupLog.buildContext()
  sessionHistory?: string            // from SessionStore.buildHistoryContext()
  ownerDecisions?: string            // from buildOwnerDecisions() — fresh sessions only
  /** Precedent cards of the areas the brief touches (#2619). Fresh sessions only. */
  precedents?: string
  /** Where the work of this hand-off or issue really stands (src/resume, #3727). */
  resumeBrief?: string
  /** The Rules Registry rows that fit this run (rules-registry.ts, #809).
   *  Already fitted to its own budget by the builder. */
  rulesBlock?: string
  crossChatContext?: string           // from SessionStore.getCrossSessionSummary()
  /** Long-memory recall pre-fetched by the registry when the user message
   *  contains an explicit long-memory cue ("yesterday", "last week",
   *  "remember when…"). Saves the agent a /recall round-trip in obvious
   *  cases and prevents context-loss from being papered over with
   *  fabricated facts via unrelated tools. */
  longMemoryRecall?: string

  // One line naming the MCP tools that fetch the landscape, history and
  // cross-chat context a lean session (#615) does not get pushed. From
  // session-profile.ts onDemandContextNote(); fresh sessions only.
  contextOnDemand?: string

  // Wiki
  wikiContext?: string               // from WikiStore.buildContext()

  // Handover — one-shot note injected on the first message after an
  // operator-initiated handover takes effect. See channels/handover-store.
  handoverNote?: {
    fromAgent: string
    summary?: string
    at: string                       // ISO timestamp of the handover
  }

  // Continuity memo distilled from this chat's previous (rotated) Claude
  // session. Injected on FRESH sessions only (registry gates on
  // !resumeSessionId) so an ongoing task survives rotation instead of
  // the agent opening with amnesia. See SessionStore rotation memos.
  rotationMemo?: {
    memo: string
    reason: string                   // stale | tier-2 | max-turns
    capturedAt: string               // ISO timestamp of the rotation
  }

  // Events matched by the agent's `digest` subscriptions since its last
  // turn. FRESH sessions only (registry gates on !resumeSessionId): a
  // resumed session reads newer events with agentx_events instead.
  eventDigest?: string

  // How to show files on this channel (the phone app's <agentx-artifact>
  // lines). FRESH sessions only (registry-gated): the resumed session
  // already has it from its first turn.
  attachHint?: string

  // The chat's situation and phase, one line (#1892 phase 2). From
  // situations/context.ts: FRESH sessions only, except when the talk is
  // ending or ended, which a resumed session must also see.
  situation?: string


  // Intent (graph classification — when absent, Intent layer falls back
  // to the legacy regex tag extractor).
  intent?: {
    path: string[]                   // root → leaf node ids
    pathLabel: string                // "Business › Acme › DevOps › Review MR"
    pathId: string                   // hash — also carried as wiki `graph:<pathId>` tag
    axes?: Record<string, Record<string, string>>
    leaf?: { input?: string; output?: string }
    status: "pending" | "approved"
  }

  /** When true, the task requires strict structured/JSON-only output:
   *  suppress channel prose rules, `[Rules]`, `No source, no number`,
   *  world-model landscape, and conversational wrappers so the model emits
   *  pure structured data. */
  structuredOutput?: boolean

  // Message
  message: string
}

/** A voice note speech to text already wrote down (#3908). */
export const transcriptLine = (words: string): string =>
  `This voice note is already transcribed. Respond to its words, and open the file only if they look wrong: "${words}"`

/**
 * Build optimized context string from structured input.
 * Respects token budgets per layer and total cap.
 */
export function buildAgentContext(input: ContextInput, config: ContextConfig = DEFAULT_CONFIG): string {
  const layers = buildLayers(input, config)

  // Sort by priority (lower = first)
  layers.sort((a, b) => a.priority - b.priority)

  // Render within budget
  const parts: string[] = []
  let totalChars = 0
  const maxChars = config.totalBudget * CHARS_PER_TOKEN

  for (const layer of layers) {
    if (!layer.content) continue

    const layerMaxChars = layer.maxTokens * CHARS_PER_TOKEN
    const trimmed = fitLayer(layer.content, layerMaxChars, layer.keep)

    if (totalChars + trimmed.length > maxChars) {
      // Budget exhausted — add what fits or skip
      const remaining = maxChars - totalChars
      if (remaining > 100) {
        parts.push(fitLayer(trimmed, remaining, layer.keep))
      }
      break
    }

    parts.push(trimmed)
    totalChars += trimmed.length
  }

  return parts.join("\n\n")
}

/**
 * Cut a layer's text to `max` chars. Most layers keep their start. A
 * transcript keeps its end: the newest turns are the ones the next message
 * follows from, and cutting them is what made a fresh session answer from
 * an older subject. The header line stays so the block is still labelled.
 */
function fitLayer(text: string, max: number, keep: ContextLayer["keep"] = "head"): string {
  if (text.length <= max) return text
  if (keep !== "tail") return text.slice(0, max) + "..."
  const marker = "...\n"
  const nl = text.indexOf("\n")
  const header = nl > 0 && nl + 1 + marker.length < max / 2 ? text.slice(0, nl + 1) : ""
  const room = max - header.length - marker.length
  let tail = wholeLineTail(text, room)
  // A cut inside a 15-min bucket loses its "— HH:MM —" label; carry the
  // label over so the oldest kept turns still have a time. Labels are all
  // the same length, so the label in force after making room fits too.
  if (!BUCKET_LABEL.test(tail.slice(0, tail.indexOf("\n") + 1 || undefined))) {
    const before = (t: string) => text.slice(0, text.length - t.length).match(BUCKET_LABELS)?.pop()
    const label = before(tail)
    if (label && label.length + 1 < room / 2) {
      tail = wholeLineTail(text, room - label.length - 1)
      const current = BUCKET_LABEL.test(tail.slice(0, tail.indexOf("\n") + 1 || undefined)) ? "" : before(tail)
      if (current) tail = current + "\n" + tail
    }
  }
  return header + marker + tail
}

const BUCKET_LABEL = /^— \d\d:\d\d —(\n|$)/
const BUCKET_LABELS = /^— \d\d:\d\d —$/gm

/** The last `room` chars of `text`, starting on a whole line unless that
 *  would throw away most of the room. */
function wholeLineTail(text: string, room: number): string {
  const tail = text.slice(text.length - room)
  const lineStart = tail.indexOf("\n")
  return lineStart >= 0 && lineStart < room / 2 ? tail.slice(lineStart + 1) : tail
}

/**
 * Build individual context layers from input.
 */
function buildLayers(input: ContextInput, config: ContextConfig): ContextLayer[] {
  const budget = (name: string, fallback: number) =>
    config.layerBudgets?.[name] ?? fallback

  const layers: ContextLayer[] = []

  // Structured / JSON-only tasks omit conversational channel wrappers,
  // sourcing rules (`No source, no number`), landscape, and extra metadata so
  // the prompt stays clean and the model returns only structured data.
  if (input.structuredOutput) {
    const artifactLines: string[] = []
    if (input.replyToText) {
      artifactLines.push(`[Replying to]: ${input.replyToText.slice(0, 300)}`)
    }
    if (input.issueMR) {
      artifactLines.push(`[${input.issueMR.type} #${input.issueMR.iid}: ${input.issueMR.title}]`)
    }
    if (artifactLines.length) {
      layers.push({
        name: "artifacts",
        priority: 6,
        maxTokens: budget("artifacts", 500),
        content: artifactLines.join("\n"),
        tags: ["artifacts"],
      })
    }
    const history = input.groupHistory || input.sessionHistory
    if (history) {
      layers.push({
        name: "history",
        priority: 7,
        maxTokens: budget("history", 1200),
        content: history,
        tags: ["history", "conversation"],
        keep: "tail",
      })
    }
    return layers
  }

  // 1. Channel layer
  layers.push(buildChannelLayer(input, budget("channel", 200)))

  // 2. Scope layer
  layers.push(buildScopeLayer(input, budget("scope", 200)))

  // 3. Landscape (cached world model — team, channels, rules)
  if (input.landscape) {
    layers.push({
      name: "landscape",
      priority: 3,
      maxTokens: budget("landscape", 350),
      content: input.landscape,
      tags: ["landscape", "world-model"],
    })
  }

  // 4. Identity (only first line of systemPrompt — agent already has CLAUDE.md)
  if (input.systemPrompt) {
    layers.push({
      name: "identity",
      priority: 4,
      maxTokens: budget("identity", 200),
      content: input.systemPrompt.split("\n")[0],
      tags: ["identity", input.agentId],
    })
  }

  // 4.5 Bootstrap identity files (SOUL.md, IDENTITY.md, USER.md, AGENTS.md)
  if (input.bootstrapContext) {
    layers.push({
      name: "bootstrap",
      priority: 4.5,
      maxTokens: budget("bootstrap", 500),
      content: input.bootstrapContext,
      tags: ["bootstrap", "identity", "personality"],
    })
  }

  // 4.7 Verified references — deterministic facts (SSH hosts, project IDs,
  //     paths, contacts) resolved from the references registry + recipes.
  //     Sits before Intent so the agent reads facts before interpretation.
  if (input.references) {
    layers.push({
      name: "references",
      priority: 4.7,
      maxTokens: budget("references", 500),
      content: input.references,
      tags: ["references", "verified", "deterministic"],
    })
  }

  // 5. Intent — prefer graph classification (hierarchical path) when the
  //    caller ran the classifier. Fall back to the regex tag extractor
  //    otherwise so legacy installs with graph.enabled=false behave as before.
  if (input.intent && input.intent.path.length > 0) {
    const lines: string[] = [
      `[Intent path: ${input.intent.pathLabel}${input.intent.status === "pending" ? " (pending approval)" : ""}]`,
    ]
    const leafId = input.intent.path[input.intent.path.length - 1]
    const leafAxes = input.intent.axes?.[leafId]
    if (leafAxes && Object.keys(leafAxes).length) {
      const kv = Object.entries(leafAxes)
        .map(([k, v]) => `  ${k}: ${v}`)
        .join("\n")
      lines.push(kv)
    }
    if (input.intent.leaf?.input) lines.push(`  input: ${input.intent.leaf.input}`)
    layers.push({
      name: "intent",
      priority: 5,
      maxTokens: budget("intent", 200),
      content: lines.join("\n"),
      tags: ["intent", ...input.intent.path],
    })
  } else {
    const intentTags = extractIntentTags(input.message)
    if (intentTags.length) {
      layers.push({
        name: "intent",
        priority: 5,
        maxTokens: budget("intent", 200),
        content: `[Intent: ${intentTags.join(", ")}]`,
        tags: intentTags,
      })
    }
  }

  // 6. Artifacts (media, reply-to, issue/MR context)
  const artifactLines: string[] = []
  if (input.replyToText) {
    artifactLines.push(`[Replying to]: ${input.replyToText.slice(0, 300)}`)
  }
  if (input.mediaPath) {
    artifactLines.push(`[Attached file: ${input.mediaPath}]`)
    artifactLines.push(`[File type: ${input.mediaType || "unknown"}]`)
    if (input.mediaType?.startsWith("image/")) artifactLines.push("Please view this image and respond to it.")
    else if (input.mediaTranscript) artifactLines.push(transcriptLine(input.mediaTranscript))
    else if (input.mediaType?.startsWith("audio/")) artifactLines.push("Please transcribe this audio and respond.")
  }
  if (input.issueMR) {
    artifactLines.push(`[${input.issueMR.type} #${input.issueMR.iid}: ${input.issueMR.title}]`)
  }
  if (artifactLines.length) {
    layers.push({
      name: "artifacts",
      priority: 6,
      maxTokens: budget("artifacts", 500),
      content: artifactLines.join("\n"),
      tags: ["artifacts", ...(input.mediaType ? ["media"] : [])],
    })
  }

  // 6.2 Auto-injected skills (matched to current task)
  if (input.skillInjection) {
    layers.push({
      name: "skills",
      priority: 6.4,
      maxTokens: budget("skills", 800),
      content: input.skillInjection,
      tags: ["skills", "auto-inject"],
    })
  }

  // 6.3 Behavioral patterns (self-improving loop)
  if (input.patternContext) {
    layers.push({
      name: "patterns",
      priority: 6.5,
      maxTokens: budget("patterns", 300),
      content: input.patternContext,
      tags: ["patterns", "behavioral", "self-improving"],
    })
  }

  // 6.4 Matched procedures (mined SOPs — the known-good path for this task)
  if (input.procedureContext) {
    layers.push({
      name: "procedures",
      priority: 6.6,
      maxTokens: budget("procedures", 400),
      content: input.procedureContext,
      tags: ["procedures", "sop"],
    })
  }

  // 6.45 The workflow run this task is wrapped in (#858). Its own layer:
  // in the procedures budget it could be cut, and the agent would not
  // know its run id.
  if (input.workflowRunContext) {
    layers.push({
      name: "workflow-run",
      priority: 6.55,
      maxTokens: budget("workflow-run", 200),
      content: input.workflowRunContext,
      tags: ["workflow", "plan"],
    })
  }

  // 6.5 Agent memory (persistent cross-session facts from Haiku extraction)
  if (input.memoryContext) {
    layers.push({
      name: "memory",
      priority: 6.7,
      maxTokens: budget("memory", 400),
      content: input.memoryContext,
      tags: ["memory", "persistent"],
    })
  }

  // 2.6 Rules for this run, from the Rules Registry (#809). The builder
  //     fits the block under `rules.maxTokens` itself, so the layer cap is
  //     its own length and fitLayer never cuts a rule id off.
  if (input.rulesBlock) {
    layers.push({
      name: "rules",
      priority: 2.6,
      maxTokens: Math.ceil(input.rulesBlock.length / CHARS_PER_TOKEN) + 1,
      content: input.rulesBlock,
      tags: ["rules", "owner", "wiki"],
    })
  }

  // 2.7 Owner decisions — newest wiki rulings, ahead of the history and the
  //     continuity memo they outrank (owner-decisions.ts). Fresh sessions only.
  if (input.ownerDecisions) {
    layers.push({
      name: "owner-decisions",
      priority: 2.7,
      maxTokens: budget("owner-decisions", 1500),
      content: input.ownerDecisions,
      tags: ["owner", "decisions", "wiki"],
    })
  }

  // 2.75 The resume brief — what was shown, merged and left open on this
  //      piece of work, read when it starts (src/resume, #3727).
  if (input.resumeBrief) {
    layers.push({
      name: "resume-brief",
      priority: 2.75,
      maxTokens: budget("resume-brief", 2000),
      content: input.resumeBrief,
      tags: ["resume", "history"],
    })
  }

  // 2.8 Precedent cards — what was already decided in the areas this brief
  //     touches, and the open issues there (src/precedents, #2619).
  if (input.precedents) {
    layers.push({
      name: "precedents",
      priority: 2.8,
      maxTokens: budget("precedents", 1200),
      content: input.precedents,
      tags: ["precedents", "decisions"],
    })
  }

  // 7. History (group > session — prefer group if available)
  const history = input.groupHistory || input.sessionHistory
  if (history) {
    layers.push({
      name: "history",
      priority: 7,
      maxTokens: budget("history", 1200),
      content: history,
      tags: ["history", "conversation"],
      keep: "tail",
    })
  }

  // 7b. Cross-chat context (bridges DM ↔ group amnesia)
  if (input.crossChatContext) {
    layers.push({
      name: "cross-chat",
      priority: 7,
      maxTokens: budget("cross-chat", 800),
      content: input.crossChatContext,
      tags: ["history", "cross-chat"],
    })
  }

  // 7a. Context on demand — stands where history and cross-chat would be
  //     in a lean session, so the agent knows what it can still fetch.
  if (input.contextOnDemand) {
    layers.push({
      name: "on-demand",
      priority: 7,
      // 170: the miss line (#2009) added about 18 tokens to the note.
      maxTokens: budget("on-demand", 170),
      content: input.contextOnDemand,
      tags: ["history", "on-demand", "lean"],
    })
  }

  // 7c. Long-memory recall (cue-triggered: "yesterday", "remember", etc.)
  if (input.longMemoryRecall) {
    layers.push({
      name: "long-memory",
      priority: 7,
      maxTokens: budget("long-memory", 1500),
      content: input.longMemoryRecall,
      tags: ["history", "long-memory"],
    })
  }

  // 7c. Handover note — one-shot briefing when this agent is taking over
  //      a conversation from another agent. Rendered just before wiki.
  if (input.handoverNote) {
    const lines = [
      `[Handover] You are taking over this conversation from ${input.handoverNote.fromAgent}.`,
    ]
    if (input.handoverNote.summary) {
      lines.push(`Operator summary: ${input.handoverNote.summary}`)
    }
    lines.push(`Handover time: ${input.handoverNote.at}`)
    layers.push({
      name: "handover",
      priority: 7.5,
      maxTokens: budget("handover", 400),
      content: lines.join("\n"),
      tags: ["handover", input.handoverNote.fromAgent],
    })
  }

  // 7d. Rotation continuity memo — the previous Claude session for this
  //      chat was rotated (${reason}); its distilled facts/open tasks are
  //      handed to the fresh session so the conversation picks up where
  //      it left off. Only present on fresh sessions (registry-gated).
  if (input.rotationMemo) {
    layers.push({
      name: "rotation-memo",
      priority: 7.6,
      maxTokens: budget("rotation-memo", 800),
      content: [
        `[Continuity memo — your previous session for this chat ended (${input.rotationMemo.reason}, ${input.rotationMemo.capturedAt}). Carry on from this work state; do not claim you lack prior context. It is a summary, not checked facts, and owner decisions made after it win over it: re-check account, billing, outage or deploy state before stating it, or say it is unverified and ask the owner. Usage limits, resets, holds and this machine: call agentx_node:]`,
        markNodeFacts(input.rotationMemo.memo),
      ].join("\n"),
      tags: ["continuity", "rotation-memo"],
    })
  }

  // 7e. Event digest — subscribed events since the agent's last turn.
  //      Fresh sessions only (registry-gated).
  if (input.eventDigest) {
    layers.push({
      name: "events",
      priority: 7.7,
      maxTokens: budget("events", 500),
      content: input.eventDigest,
      tags: ["events", "subscriptions"],
    })
  }

  // 7f. How to attach files on this channel. Fresh sessions only.
  if (input.attachHint) {
    layers.push({
      name: "attachments",
      priority: 2.5,
      maxTokens: budget("attachments", 250),
      content: input.attachHint,
      tags: ["channel", "attachments"],
    })
  }

  // 7g. Situation — after the stable layers, so the cached prefix holds.
  if (input.situation) {
    layers.push({
      name: "situation",
      priority: 7.8,
      maxTokens: budget("situation", 120),
      content: input.situation,
      tags: ["situation"],
    })
  }

  // 8. Wiki knowledge
  if (input.wikiContext) {
    layers.push({
      name: "wiki",
      priority: 6.1,
      maxTokens: budget("wiki", 2500),
      content: input.wikiContext,
      tags: ["wiki", "knowledge"],
    })
  }

  return layers
}

/**
 * Build channel-specific context with rules.
 */
function buildChannelLayer(input: ContextInput, maxTokens: number): ContextLayer {
  const lines: string[] = [`Channel: ${input.channel}`]
  // #1251 — /send on an a2a chat reaches the other agent in it.
  if (input.chatId) lines.push(input.channel === "a2a"
    ? `Chat ID: ${input.chatId}  (use this verbatim in /recall; /send with channel "a2a" messages the other agent in this chat)`
    : `Chat ID: ${input.chatId}  (use this verbatim in /recall, /send)`)
  // #2083: the surface line, only when situations.surfaces is active. It
  // sits in the head, which survives a cut of this layer.
  if (input.surfaceLine) lines.push(input.surfaceLine)
  // The channel's reply rules come from its surface profile (defaults =
  // the rules that were written here, word for word).
  const rules: string[] = [...surfaceRules(input.channel, input.surfaceProfiles), UNSOURCED_FIGURE_PROMPT, RETRACTION_PROMPT]
  const tags = [input.channel]

  switch (input.channel) {
    case "telegram":
      if (input.agentHandle) lines.push(`Your handle: ${input.agentHandle}`)
      lines.push(`From: ${input.sender}`)
      if (input.senderId) lines.push(`Telegram user ID: ${input.senderId}`)
      if (input.senderUsername) lines.push(`Username: @${input.senderUsername}`)
      break

    case "whatsapp":
      lines.push(`From: ${input.sender}`)
      break

    case "gitlab":
      lines.push(`From: ${input.sender}`)
      tags.push("code-review")
      break

    case "discord":
      lines.push(`From: ${input.sender}`)
      break

    default:
      if (input.channel.startsWith("webhook:")) {
        rules.push("This is an automated event — respond with actionable steps")
        tags.push("webhook", "automated")
      }
  }

  // A /send/agent caller that is not an agent of this machine (#2052): its
  // `agent:<name>` is only what it said, so the callee is told.
  if (input.senderVerified === false) lines.push(`From: ${input.sender} (not an agent of this machine; its name is not checked)`)

  if (rules.length) {
    lines.push("")
    lines.push("[Rules]")
    lines.push(...rules.map(r => `- ${r}`))
  }

  return { name: "channel", priority: 1, maxTokens, content: lines.join("\n"), tags, rules }
}

/**
 * Build scope context (group/personal/project).
 */
function buildScopeLayer(input: ContextInput, maxTokens: number): ContextLayer {
  const lines: string[] = []
  const tags: string[] = []

  if (input.channelScope === "group" && input.groupName) {
    lines.push(`Group: ${input.groupName}`)
    tags.push("group", input.groupName)
  } else if (input.channelScope === "project" && input.projectPath) {
    lines.push(`Project: ${input.projectPath}`)
    tags.push("project", input.projectPath)
  } else if (input.channelScope === "personal") {
    lines.push("Direct message")
    tags.push("dm")
  }

  // Inject verified channel metadata (prevents hallucination)
  if (input.channelMeta) {
    const meta = input.channelMeta
    if (meta.agents?.length) {
      lines.push(`[Verified bots in this chat: ${meta.agents.map(a => a.handle || a.name || a.id).join(", ")}]`)
      lines.push("Only mention these agents as group members — do NOT assume others are present.")
    }
    if (meta.project) {
      lines.push(`Project: ${meta.project}`)
    }
    if (meta.issue) {
      lines.push(`${meta.issue.type} #${meta.issue.iid}${meta.issue.title ? `: ${meta.issue.title}` : ""}`)
    }
    if (meta.facts?.length) {
      for (const fact of meta.facts) {
        lines.push(`• ${fact}`)
      }
    }
  }

  return { name: "scope", priority: 2, maxTokens, content: lines.join("\n"), tags }
}

/**
 * Extract intent tags from message (lightweight, no LLM).
 */
function extractIntentTags(message: string): string[] {
  const tags: string[] = []
  const lower = message.toLowerCase()

  // Action intents
  if (/deploy|push|release|ship/.test(lower)) tags.push("deployment")
  if (/review|check|look at|approve/.test(lower)) tags.push("review")
  if (/fix|bug|broken|error|issue/.test(lower)) tags.push("bugfix")
  if (/create|add|build|implement/.test(lower)) tags.push("feature")
  if (/test|spec|coverage/.test(lower)) tags.push("testing")
  if (/refactor|clean|improve/.test(lower)) tags.push("refactor")
  if (/docs|document|readme/.test(lower)) tags.push("docs")
  if (/security|vuln|auth|token/.test(lower)) tags.push("security")
  if (/perf|slow|optim|fast/.test(lower)) tags.push("performance")
  if (/status|update|progress|standup/.test(lower)) tags.push("status")
  if (/help|how|what|explain/.test(lower)) tags.push("question")

  // Domain intents
  if (/gitlab|merge|mr|issue|pipeline/.test(lower)) tags.push("gitlab")
  if (/seo|analytics|content|marketing/.test(lower)) tags.push("marketing")
  if (/infra|server|docker|k8s|devops/.test(lower)) tags.push("devops")

  return tags
}

/**
 * Estimate token count from text.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN)
}
