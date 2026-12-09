// --- Slack channel (#2118) ---
//
// One Slack bot per machine. Socket Mode: the adapter opens an outbound
// WebSocket (apps.connections.open with the app-level `xapp-` token), so
// the Mac needs no public URL. Web API calls are plain `fetch` with the
// bot `xoxb-` token, the same style as telegram.ts, no Slack SDK.
//
// Inbound: DMs to the bot, channel messages that mention the bot, and
// follow-ups in a thread the bot already answered. A thread is its own
// chat: group.id = "<channel>:<thread_ts>", so the router's reply lands
// in the thread with no router change. `@agent` text picks the agent
// (routing stages), else `agentBinding`.
//
// Closed by default: with no `allowFrom`, every message is dropped and the
// start log says so (same as Telegram and WhatsApp).

import type { ChannelAdapter, IncomingMessage, OutgoingMessage } from "./types"
import {
  SLACK_CHUNK_CHARS, fromSlackText, mentionsUser, parseSlackChatId, slackChatId,
  slackReactionName, toSlackMrkdwn,
} from "./slack-format"
import { splitMessageText } from "./message-chunks"

export interface SlackConfig {
  botToken: string
  appToken: string
  agentBinding?: string
  /** Slack user ids (U…), team ids (T…) or "*". Empty: closed. */
  allowFrom?: string[]
  /** Only these channel ids (C…/G…). Empty: every channel the bot is in. DMs are not limited by it. */
  channels?: string[]
  /** Take thread replies without a new mention once the bot answered there. */
  threadFollowUps?: boolean
}

/** The bits of a WebSocket the adapter uses (Node 22 global WebSocket). */
export interface SlackSocket {
  send(data: string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export interface SlackDeps {
  fetch?: typeof fetch
  socket?: (url: string) => SlackSocket
  /** Called once when the tokens stop working (revoked, wrong). */
  onDown?: (reason: string) => void
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}

/** Slack errors that mean the token is gone: stop, do not reconnect. */
const FATAL_AUTH = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type"])
const MAX_BACKOFF_MS = 60_000
const SEEN_LIMIT = 2000

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string) {
    super(`slack ${method}: ${code}`)
  }
}

/** A bounded set: oldest entries go first. */
class RecentSet {
  private items = new Set<string>()
  constructor(private limit = SEEN_LIMIT) {}
  has(k: string): boolean { return this.items.has(k) }
  add(k: string): void {
    this.items.delete(k)
    this.items.add(k)
    if (this.items.size > this.limit) this.items.delete(this.items.values().next().value as string)
  }
}

export class SlackAdapter implements ChannelAdapter {
  readonly name = "slack"
  private handler?: (msg: IncomingMessage) => Promise<void>
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number
  private socket?: SlackSocket
  private stopped = false
  private connected = false
  private downReason?: string
  private botUserId?: string
  private teamId?: string
  private attempts = 0
  private reconnecting = false
  private seenEvents = new RecentSet()
  private seenMessages = new RecentSet()
  private answeredThreads = new RecentSet()
  /** user id -> DM channel id, from inbound DMs and sends. */
  private dmChannels = new Map<string, string>()
  private names = new Map<string, string>()
  /** Sends and edits go out one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly config: SlackConfig,
    private readonly log: (msg: string) => void = () => {},
    private readonly deps: SlackDeps = {},
  ) {
    this.fetchImpl = deps.fetch ?? fetch
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.random = deps.random ?? Math.random
  }

  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.handler = handler
  }

  health(): { up: boolean; reason?: string } {
    if (this.downReason) return { up: false, reason: this.downReason }
    if (!this.botUserId) return { up: false, reason: "Slack: not signed in yet" }
    if (!this.connected) return { up: true, reason: "Slack: reconnecting; sends still go out" }
    return { up: true }
  }

  /** Bot user and team, after start. */
  identity(): { botUserId?: string; teamId?: string } {
    return { botUserId: this.botUserId, teamId: this.teamId }
  }

  async start(): Promise<void> {
    this.stopped = false
    if (await this.signIn()) void this.connect()
  }

  /** auth.test once; a network error retries with the reconnect backoff. */
  private async signIn(): Promise<boolean> {
    if (this.botUserId) return true
    try {
      const auth = await this.api("auth.test", {}, this.config.botToken)
      this.botUserId = auth.user_id
      this.teamId = auth.team_id
      this.log(`[slack] signed in as ${auth.user || auth.user_id} in ${auth.team || auth.team_id}`)
      return true
    } catch (e) {
      this.fail(e)
      return false
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.connected = false
    try { this.socket?.close() } catch { /* already closed */ }
    this.socket = undefined
  }

  private fail(e: unknown): void {
    const code = e instanceof SlackApiError ? e.code : String((e as Error)?.message ?? e)
    if (e instanceof SlackApiError && FATAL_AUTH.has(e.code)) {
      this.markDown(e.code)
      return
    }
    this.log(`[slack] ${code}; trying again`)
    void this.reconnect()
  }

  /** The token is refused: stop for good and tell the owner once. */
  private markDown(code: string): void {
    this.stopped = true
    this.connected = false
    try { this.socket?.close() } catch { /* gone */ }
    this.socket = undefined
    if (this.downReason) return
    this.downReason = `Slack: token refused (${code}). Check SLACK_BOT_TOKEN and SLACK_APP_TOKEN in .env, then restart.`
    this.log(`[slack] ${this.downReason}`)
    this.deps.onDown?.(this.downReason)
  }

  private async connect(): Promise<void> {
    if (this.stopped) return
    if (!(await this.signIn())) return
    let url: string
    try {
      const open = await this.api("apps.connections.open", {}, this.config.appToken)
      url = open.url
    } catch (e) {
      this.fail(e)
      return
    }
    const make = this.deps.socket ?? ((u: string) => new (globalThis as any).WebSocket(u) as SlackSocket)
    const ws = make(url)
    this.socket = ws
    ws.onopen = () => { /* "hello" marks it ready */ }
    ws.onmessage = (ev) => {
      const data = typeof ev.data === "string" ? ev.data : String(ev.data)
      void this.handleFrame(data).catch((e) => this.log(`[slack] frame failed: ${(e as Error)?.message ?? e}`))
    }
    ws.onerror = () => { /* onclose follows */ }
    ws.onclose = () => {
      if (this.socket !== ws) return
      this.connected = false
      this.socket = undefined
      if (!this.stopped) void this.reconnect()
    }
  }

  private async reconnect(): Promise<void> {
    if (this.stopped || this.reconnecting) return
    this.reconnecting = true
    try {
      // 1 s base doubling per attempt, plus up to one base of jitter, capped at 60 s.
      const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempts)
      this.attempts++
      await this.sleep(Math.min(MAX_BACKOFF_MS, Math.round(base + base * this.random())))
    } finally {
      this.reconnecting = false
    }
    await this.connect()
  }

  /** One Socket Mode frame. Public for tests. */
  async handleFrame(data: string): Promise<void> {
    let frame: any
    try { frame = JSON.parse(data) } catch { return }
    if (frame.type === "hello") {
      this.connected = true
      this.attempts = 0
      return
    }
    if (frame.type === "disconnect") {
      // Slack is moving the socket: open a new one now.
      const old = this.socket
      this.socket = undefined
      this.connected = false
      try { old?.close() } catch { /* gone */ }
      void this.connect()
      return
    }
    // Ack first: Slack retries anything not acked within 3 s.
    // A protocol ack on the socket, not a chat message (situation-send-list).
    const ws = this.socket
    if (frame.envelope_id && ws) ws.send(JSON.stringify({ envelope_id: frame.envelope_id }))
    if (frame.type !== "events_api") return
    const eventId: string | undefined = frame.payload?.event_id
    if (eventId) {
      if (this.seenEvents.has(eventId)) return
      this.seenEvents.add(eventId)
    }
    const event = frame.payload?.event
    if (event) await this.handleEvent(event)
  }

  /** Why an event is dropped, or the message to route. Public for tests. */
  toIncoming(event: any): { msg?: IncomingMessage; drop?: string } {
    if (event.type !== "message" && event.type !== "app_mention") return { drop: `event ${event.type}` }
    if (event.subtype && event.subtype !== "thread_broadcast" && event.subtype !== "file_share") return { drop: `subtype ${event.subtype}` }
    if (!event.user || event.user === this.botUserId) return { drop: "own or userless message" }
    const channel: string = event.channel
    const ts: string = event.ts
    if (!channel || !ts) return { drop: "no channel or ts" }
    const key = `${channel}:${ts}`
    // A channel mention comes twice (message + app_mention): take it once.
    if (this.seenMessages.has(key)) return { drop: "already seen" }

    const isDm = event.channel_type === "im" || channel.startsWith("D")
    const text: string = event.text || ""
    const threadTs: string | undefined = event.thread_ts
    const mentioned = event.type === "app_mention" || (!!this.botUserId && mentionsUser(text, this.botUserId))
    if (!isDm) {
      const only = this.config.channels ?? []
      if (only.length > 0 && !only.includes(channel)) return { drop: `channel ${channel} not in channels` }
      const followUp = (this.config.threadFollowUps ?? true) && !!threadTs && this.answeredThreads.has(`${channel}:${threadTs}`)
      if (!mentioned && !followUp) return { drop: "channel message without a mention" }
    }

    // Only the sender's own team counts: no team field means no team match,
    // so a Slack Connect guest never passes as one of ours (#2118 note).
    const team = event.user_team || event.team
    if (!this.allowed(event.user, team)) return { drop: `sender ${event.user} not in allowFrom` }

    this.seenMessages.add(key)
    if (isDm) this.dmChannels.set(event.user, channel)
    const root = threadTs || ts
    const msg: IncomingMessage = {
      id: ts,
      channel: "slack",
      accountId: "slack",
      sender: {
        id: event.user,
        name: this.names.get(event.user) || event.user,
        isBot: !!event.bot_id,
      },
      group: isDm ? undefined : { id: slackChatId(channel, root), name: channel },
      text: fromSlackText(text, this.botUserId, Object.fromEntries(this.names)),
      replyTo: threadTs && threadTs !== ts ? threadTs : undefined,
      timestamp: new Date(Number(ts) * 1000),
      raw: event,
    }
    return { msg }
  }

  private allowed(user: string, team?: string): boolean {
    const list = this.config.allowFrom ?? []
    if (list.length === 0) return false
    return list.some((e) => {
      const v = e.trim()
      return v === "*" || v === user || (!!team && v === team)
    })
  }

  private async handleEvent(event: any): Promise<void> {
    const { msg, drop } = this.toIncoming(event)
    if (!msg) {
      if (drop && !drop.startsWith("already") && !drop.startsWith("own")) this.log(`[slack] dropped: ${drop}`)
      return
    }
    if (!this.names.has(msg.sender.id)) {
      const name = await this.userName(msg.sender.id)
      if (name) msg.sender.name = name
    }
    await this.handler?.(msg)
  }

  private async userName(user: string): Promise<string | undefined> {
    try {
      const r = await this.api("users.info", { user }, this.config.botToken)
      const p = r.user?.profile ?? {}
      const name = p.display_name || p.real_name || r.user?.name
      if (name) this.names.set(user, name)
      return name
    } catch {
      return undefined
    }
  }

  /** chatId to a Slack channel and thread: a user id becomes its DM channel when known. */
  private target(chatId: string): { channel: string; threadTs?: string } {
    const t = parseSlackChatId(chatId)
    const dm = this.dmChannels.get(t.channel)
    return dm ? { ...t, channel: dm } : t
  }

  async send(msg: OutgoingMessage): Promise<string | void> {
    const { channel, threadTs } = this.target(msg.chatId)
    let text = msg.parseMode === "plain" ? msg.text : toSlackMrkdwn(msg.text || "")
    if (msg.media?.url) text += `${text ? "\n" : ""}<${msg.media.url}|${msg.media.caption || msg.media.fileName || "attachment"}>`
    for (const b of msg.buttons ?? []) text += `\n<${b.url}|${b.label}>`
    const chunks = splitMessageText(text || " ", SLACK_CHUNK_CHARS)
    let first: string | undefined
    for (const chunk of chunks) {
      const r = await this.enqueue(() => this.api("chat.postMessage", {
        channel, text: chunk, ...(threadTs ? { thread_ts: threadTs } : {}),
        unfurl_links: false, unfurl_media: false,
      }, this.config.botToken))
      first ??= r.ts
      if (r.channel && r.channel !== channel && channel.startsWith("U")) this.dmChannels.set(channel, r.channel)
    }
    if (threadTs) this.answeredThreads.add(`${channel}:${threadTs}`)
    return first
  }

  async editMessage(chatId: string, messageId: string, text: string, parseMode?: string): Promise<boolean> {
    const { channel } = this.target(chatId)
    const body = parseMode === "plain" ? text : toSlackMrkdwn(text)
    try {
      await this.enqueue(() => this.api("chat.update", {
        channel, ts: messageId, text: splitMessageText(body, SLACK_CHUNK_CHARS)[0],
      }, this.config.botToken))
      return true
    } catch (e) {
      this.log(`[slack] edit failed: ${(e as Error)?.message ?? e}`)
      return false
    }
  }

  async react(chatId: string, messageId: string, emoji?: string): Promise<void> {
    const name = slackReactionName(emoji)
    if (!name) return
    const { channel } = this.target(chatId)
    try {
      await this.api("reactions.add", { channel, timestamp: messageId, name }, this.config.botToken)
    } catch (e) {
      if (!(e instanceof SlackApiError && e.code === "already_reacted")) {
        this.log(`[slack] reaction failed: ${(e as Error)?.message ?? e}`)
      }
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  /** One Web API call; waits Retry-After on 429 (three tries). Tokens never reach the log. */
  private async api(method: string, body: Record<string, unknown>, token: string): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      })
      if (res.status === 429 && attempt < 2) {
        const wait = Number(res.headers.get("retry-after") ?? "1")
        this.log(`[slack] ${method}: rate limited, waiting ${wait}s`)
        await this.sleep(Math.max(1, wait) * 1000)
        continue
      }
      if (!res.ok) throw new SlackApiError(method, `http_${res.status}`)
      const json: any = await res.json()
      if (!json.ok) {
        const code = String(json.error || "unknown_error")
        if (FATAL_AUTH.has(code)) this.markDown(code)
        throw new SlackApiError(method, code)
      }
      return json
    }
  }
}
