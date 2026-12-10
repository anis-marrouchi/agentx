// --- Channel adapter interface ---

/**
 * Verified channel context — facts the channel adapter knows for certain.
 * Prevents agents from hallucinating about their environment.
 */
export interface ChannelMeta {
  /** Channel name */
  channel: string
  /** Verified agents/bots present in this chat/group/project */
  agents?: Array<{ id: string; name: string; handle?: string }>
  /** Project path (GitLab) or group topic */
  project?: string
  /** Issue/MR context (GitLab) */
  issue?: { type: string; iid: string; title: string }
  /** Channel-specific facts (e.g., pipeline status, group description) */
  facts?: string[]
  /** Platform event actions this run answers, e.g. ["opened", "labeled"]
   *  for a GitHub issue burst (#612). Read by the triage model (#615). */
  eventActions?: string[]
}

export interface IncomingMessage {
  id: string
  channel: string       // "telegram", "whatsapp"
  accountId: string     // which bot account received it
  sender: {
    id: string
    name: string
    username?: string
    /** True when the origin is another bot account (Telegram `from.is_bot`).
     *  Used by the router to apply strict @-mention-only routing — prevents
     *  cross-daemon cascades from bare-word matches in bot replies. */
    isBot?: boolean
  }
  group?: {
    id: string
    name: string
  }
  text: string
  replyTo?: string      // message ID being replied to
  replyToText?: string  // text of the message being replied to
  timestamp: Date
  media?: {              // attached media (image, audio, video, document)
    path: string         // local file path after download
    type: string         // MIME type
    fileName?: string    // original filename
  }
  raw?: unknown         // original platform message
  resolvedAgent?: string // pre-resolved agent ID (for route-based channels like WhatsApp)
  preferNode?: string    // if set, skip local routing and forward to this mesh peer
  channelMeta?: ChannelMeta // verified context from the channel adapter
  /** Correlator threaded by the workflow engine. When a workflow dispatches
   *  an agent, this carries the run id through the pipeline so post:response
   *  can re-enter the engine with `kind: agentResult` transitions. Opaque
   *  everywhere outside src/workflows/. */
  workflowRunId?: string
  /** Phase 1 / 6 — when set, identifies the intent-ledger decision row
   *  this message corresponds to. The agent registry calls
   *  `ledger.recordResolution(...)` when the dispatched task completes,
   *  so Inv-ActiveTaskSafety's "decision in flight" check can clear.
   *  Set by the channel adapter (gitlab, router) right after
   *  recordGitLabTargetDispatch / recordRouterDispatch returns the
   *  decision row. Undefined when the dispatch was deduped/halted by
   *  the ledger (no resolution to write) or when the source is in
   *  mode=off. */
  intentRef?: {
    eventId: string
    decidedBy: string
  }
  /** Path to the project root whose runbook (CLAUDE.md / AGENTS.md / etc.)
   *  the agent should consult for this task. Set by the gitlab/github
   *  adapters when a project rule resolves a `runbook:` path. The agent
   *  registry reads the file set into the cacheable system prefix.
   *  Undefined when no rule matched — agent uses its own workspace's
   *  CLAUDE.md as before. */
  runbookPath?: string
  /** Override list of files the registry should read from runbookPath.
   *  Carried alongside the path so per-project customisation applies
   *  without the registry re-reading the rule. */
  runbookFiles?: string[]
  /** Set when this message re-runs one a restart cut off (agents/resume):
   *  the note for the agent, the attempt number, and the run it continues. */
  /** `rootId`: a task resumed after a stop signal keeps its root (#857). */
  resume?: { note: string; attempt: number; resumedFrom: string; rootId?: string }
}

export interface OutgoingMessage {
  channel: string
  chatId: string
  text: string
  replyTo?: string
  parseMode?: "markdown" | "html" | "plain"
  agentId?: string  // used by GitLab to select per-agent token
  poll?: {
    name: string
    values: string[]
    selectableCount?: number
  }
  media?: {
    type: "image" | "document" | "audio" | "video"
    url: string
    caption?: string
    mimetype?: string
    fileName?: string
  }
  /** URL inline buttons (Phase 1). Telegram renders an inline_keyboard;
   *  channels without button support ignore them. */
  buttons?: Array<{ label: string; url: string }>
  /** For a message to the owner (#1126): what it is about, for the
   *  told-the-owner gate (notify/told.ts). `passed`: the caller already
   *  went through the gate, so the router does not decide again. */
  told?: {
    key?: string; requestId?: string; kind?: "notice" | "nag"; urgent?: boolean; from?: string; passed?: boolean
    /** The agent says it is news, though another agent told the owner
     *  something like it (#3188). */
    new?: boolean
    /** The told row the caller's gate wrote, when it passed. */
    rowId?: number
    /** It already waited in a live voice talk (#3181): send it, do not hand it to a talk again. */
    announced?: boolean
  }
  /** Where a tap on a phone notification opens when the message has no
   *  link of its own (#1652): a path on this node, such as a request on
   *  the Hub. A channel that can open links makes it absolute with
   *  `notifications.publicUrl`. */
  open?: string
  /** What kind of phone notification this is (#2103), so the push channel
   *  sends it only to phones whose switch for that kind is on
   *  (channels/push-prefs.ts). Other channels ignore it. None: every
   *  phone, as before. */
  pushKind?: "decision" | "finish" | "announce"
  /** A path on this node that a "Reply by voice" button on the phone
   *  notification opens, such as /app#desk=request:r1&voice=1 (#2103).
   *  Only the push channel reads it. */
  voiceReply?: string
  /** A voice call on the phone (#1605). "ringing": ntfy sends it as a
   *  call (priority 5 when urgent, else 4, a phone tag, a tap that opens
   *  `url`); Web Push keeps it on screen until tapped. "missed": the same
   *  notification on the phone is replaced where the channel can. */
  ring?: CallRing
}

/** "waiting": the call waits for the busy widget (#2713). It shares the
 *  call's one notification on the phone, which the ring then replaces. */
export type RingState = "ringing" | "waiting" | "missed"

export interface CallRing {
  callId: string
  state: RingState
  urgent: boolean
  /** Absolute link that opens the call in the phone app, for ntfy. */
  url?: string
}

/** Where the phone app opens a call (#1605). */
export function callAppPath(callId: string): string {
  return `/app#call=${encodeURIComponent(callId)}`
}

export interface ChannelAdapter {
  readonly name: string

  /** Start polling or webhook listener */
  start(): Promise<void>

  /** Stop the adapter gracefully */
  stop(): Promise<void>

  /** Send a message back to a chat */
  send(msg: OutgoingMessage): Promise<string | void>

  /** Edit an existing message (returns false if not supported) */
  editMessage?(chatId: string, messageId: string, text: string, parseMode?: string): Promise<boolean>

  /** Send typing/action indicator */
  sendTyping?(chatId: string): Promise<void>

  /** React to a message with an emoji (e.g., 👀 for seen) */
  react?(chatId: string, messageId: string, emoji?: string): Promise<void>

  /** Register handler for incoming messages */
  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void

  /** Can a send go out now (#1138 step B)? A channel that can tell it is
   *  down says so, and the router refuses sends to it with the reason
   *  instead of reporting them sent. Absent: taken as up. */
  health?(): { up: boolean; reason?: string }

  /** Get verified context for a chat (optional — channels implement what they can) */
  getChannelMeta?(chatId: string): Promise<ChannelMeta | undefined>

  /** Fetch the most recent messages from the live channel for cold-start
   *  session seeding. Called once per (agent, channel, chatId, day) when a
   *  fresh session is created — never on warm cache hits. Bounded by
   *  maxMessages and maxChars (enforced by the caller). Channels return their
   *  own externalId so SessionStore can dedup against re-seeds. */
  seedHistory?(
    chatId: string,
    opts: { sinceISO?: string; maxMessages: number; maxChars: number },
  ): Promise<Array<SeededMessage>>
}

/** A message returned by seedHistory — flat, channel-agnostic. */
export interface SeededMessage {
  role: "user" | "agent"
  name: string
  content: string
  timestamp: string
  externalId?: string
  /** Optional channel-side account/bot identity that handled this message
   *  (e.g., Telegram accountId "acme_cx_bot"). Captured by adapters that
   *  shadow-log outbound, so seeded history preserves the audit trail of
   *  which bot identity actually sent each line. Renderers may ignore it. */
  accountId?: string
}
