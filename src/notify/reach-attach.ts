import type Database from "better-sqlite3"
import { getEventBus, type AgentXEvents } from "@/events/bus"
import type { TellSettings, ToldLedger, ToldRow } from "./told"
import {
  ChannelWatch, escalateUnseen, firstStop, ladderStops, PresenceStore, ReachMarks, stopChannel, stopChat, turnSurface,
  type ChannelHealth, type ReachSettings,
} from "./reach"
import { mainChannel, ownerAddress, ownerStops, type MainChannel } from "./main-channel"
import { noteMacPresence } from "./mac-presence"

// --- Reach, as the daemon runs it (#1138 step B) ---
//
// Glue between reach.ts and the daemon: an owner turn marks him present
// and answers the told rows of its request's chat; a minute's tick checks
// the channels, marks rows whose request card was decided, and escalates
// urgent rows left unseen. Everything host-specific comes in through deps.

export interface ReachDeps {
  db: Database.Database
  ledger: ToldLedger
  settings: () => ReachSettings
  told: () => TellSettings
  channels: {
    has: (name: string) => boolean
    health: (name: string) => ChannelHealth
    all: () => Record<string, ChannelHealth>
  }
  /** Sends an escalation through the router, past the gate (its row is
   *  already written). Rejects when it did not go. */
  send: (channel: string, chatId: string, text: string, row: ToldRow) => Promise<void>
  /** Tells the owner one channel is down; `to`, when set, is where to
   *  send it because the usual channel is the one down (or is down too). */
  notice: (channel: string, reason: string, to: { channel: string; chatId: string } | null) => void
  /** Where the owner's notices go by default (notifications.destination). */
  defaultChannel?: () => string
  /** Is this turn the owner's own (requests' owner check)? */
  isOwnerTurn: (p: AgentXEvents["task:started"]) => boolean
  /** The chat a request was asked in, and the cards it links. */
  request: (id: string) => { channel: string; chatId: string; cards: string[] } | null
  /** When a card was decided, or null while it waits. */
  cardDecidedAt: (id: string) => number | null
  /** The computer's idle seconds, Focus, a call: read live. */
  idleSeconds?: () => Promise<number | null>
  focus?: () => Promise<boolean | null>
  inCall?: () => string | null
  /** The agents of the owner's open live voice talks (#3181). */
  talks?: () => string[]
  /** The app in front on this computer (mac-presence.ts). */
  frontmostApp?: () => Promise<string | null>
  log: (msg: string) => void
  now?: () => number
}

export interface AttachedReach {
  marks: ReachMarks
  presence: PresenceStore
  watch: ChannelWatch
  /** Where an urgent item goes first, as channel and chat; null: leave it
   *  to the caller's default. */
  firstStop(): { channel: string; chatId: string } | null
  tick(): Promise<void>
  /** The one channel the owner is on now (#3181): voice, desktop, phone, else telegram. */
  mainChannel(): MainChannel
  /** The owner address for a message "to the owner" (#3181 PR 2), with the
   *  main channel it was picked for; null when no owner address is up. */
  ownerAddress(opts?: { media?: boolean }): { channel: string; chatId: string; main: MainChannel } | null
  view(): Promise<ReachView>
  detach(): void
}

export interface ReachView {
  person: string
  /** Surfaces newest first, each with when he was last seen there. */
  surfaces: Array<{ surface: string; at: number }>
  lastSeen: { surface: string; at: number } | null
  computer: { idleSeconds: number | null } | null
  focus: boolean | null
  inCall: string | null
  mainChannel: MainChannel
  ladder: { enabled: boolean; escalateAfterMinutes: number; stops: string[] }
  channels: Record<string, ChannelHealth & { since?: number }>
}

export function attachReach(deps: ReachDeps): AttachedReach {
  const now = deps.now ?? Date.now
  const marks = new ReachMarks(deps.db, now)
  const presence = new PresenceStore(deps.db, now)
  const up = (ch: string) => deps.channels.health(ch).up
  const stops = () => ladderStops(deps.settings(), deps.told(), deps.channels.has)
  const main = (): MainChannel => {
    let talks: string[] = []
    try { talks = deps.talks?.() ?? [] } catch (e: any) { deps.log(`[reach] open talks not read: ${e?.message ?? e}`) }
    return mainChannel({ talks, presence: presence.list(), now: now() })
  }
  // A notice that a channel is down must not go to that channel: then it
  // goes to the first address on the ladder that is up, ladder on or off.
  const notice = (channel: string, reason: string) => {
    const def = deps.defaultChannel?.()
    let to: { channel: string; chatId: string } | null = null
    if (def && (def === channel || !up(def))) {
      const stop = stops().find((s) => stopChannel(s) !== channel && up(stopChannel(s)))
      if (stop) to = { channel: stopChannel(stop), chatId: stopChat(stop) }
      else deps.log(`[reach] no healthy address for the notice that ${channel} is down`)
    }
    deps.notice(channel, reason, to)
  }
  const watch = new ChannelWatch({ read: deps.channels.all, notice, log: deps.log, now })

  const started = (p: AgentXEvents["task:started"]) => {
    try {
      // A pickup is the daemon's own turn (plans, the requests check), never a reply.
      if (p.pickup || !p.humanRoot || !deps.isOwnerTurn(p)) return
      presence.touch(turnSurface(p.channel, p.chatId))
      // His next message in a record-only chat says he saw what an agent
      // wrote there (#1936, the number). Gated rows are left alone.
      marks.seenInChat(p.channel, p.chatId)
      // A reply in the chat a request was asked in answers what he was
      // told about it.
      const ids = [...new Set(marks.openRequestRows().map((r) => r.requestId))]
      const here = ids.filter((id) => {
        const r = deps.request(id)
        return r && r.channel === p.channel && r.chatId === p.chatId
      })
      if (here.length) marks.answeredByRequest(here, "reply")
    } catch (e: any) {
      deps.log(`[reach] owner turn not recorded: ${e?.message ?? e}`)
    }
  }
  const bus = getEventBus()
  bus.on("task:started", started)

  /** Rows whose request's card was decided are answered, as of then. */
  const decidedCards = () => {
    const seen = new Set<string>()
    for (const row of marks.openRequestRows()) {
      if (seen.has(row.requestId)) continue
      seen.add(row.requestId)
      const r = deps.request(row.requestId)
      for (const card of r?.cards ?? []) {
        const at = deps.cardDecidedAt(card)
        if (at !== null) marks.answeredByRequest([row.requestId], "card", at)
      }
    }
  }

  return {
    marks,
    presence,
    watch,
    firstStop() {
      if (!deps.settings().enabled) return null
      const stop = firstStop(stops(), presence.list(), up)
      return stop ? { channel: stopChannel(stop), chatId: stopChat(stop) } : null
    },
    async tick() {
      const step = async (what: string, fn: () => unknown) => {
        try { await fn() } catch (e: any) { deps.log(`[reach] ${what} failed: ${e?.message ?? e}`) }
      }
      await step("computer presence", () => noteMacPresence({
        touch: (surface) => presence.touch(surface),
        talks: deps.talks, idleSeconds: deps.idleSeconds, frontmostApp: deps.frontmostApp,
      }))
      await step("channel check", () => watch.tick())
      await step("decided cards", decidedCards)
      await step("escalation", () => escalateUnseen({
        db: deps.db, ledger: deps.ledger, settings: deps.settings(), stops: stops(), up, now: now(), log: deps.log,
        send: (stop, row, text) => deps.send(stopChannel(stop), stopChat(stop), text, row),
      }))
    },
    mainChannel: main,
    ownerAddress(opts) {
      const m = main()
      const record = (deps.told().record ?? []).filter((s) => deps.channels.has(stopChannel(s)))
      const to = ownerAddress({ main: m, stops: ownerStops(stops(), record), up, media: opts?.media })
      return to ? { ...to, main: m } : null
    },
    async view() {
      const surfaces = presence.list()
      const s = deps.settings()
      const channels = deps.channels.all()
      return {
        person: "owner",
        surfaces,
        lastSeen: surfaces[0] ?? null,
        computer: deps.idleSeconds ? { idleSeconds: await deps.idleSeconds().catch(() => null) } : null,
        focus: deps.focus ? await deps.focus().catch(() => null) : null,
        inCall: deps.inCall?.() ?? null,
        mainChannel: main(),
        ladder: { enabled: s.enabled, escalateAfterMinutes: s.escalateAfterMinutes, stops: stops() },
        channels: Object.fromEntries(Object.entries(channels).map(([n, h]) => [n, h.up ? h : { ...h, since: watch.downSince(n) }])),
      }
    },
    detach() {
      bus.off("task:started", started)
    },
  }
}
