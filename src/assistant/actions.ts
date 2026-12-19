// The in-app assistant's actions (#2464, design note v3 B1, Hakim's C1–C3).
//
// The assistant changes work only through the rows of ASSISTANT_ACTIONS. Each
// row names one existing daemon route, its typed arguments and the sentence
// the confirm card shows. Nothing outside this table can be called.
//
// C3: every new row comes in its own PR, with its test and Hakim's review.
//
// A row never runs on the agent's word. The tool makes a one-time card
// (ConfirmCards), the person answers it in the orb panel, and only a Yes from
// them, given once and before the card expires, runs the route. The viewer
// comes from the assistant conversation, never from tool arguments (B4), and
// actionAllowed() is asked before the card is shown and again after Yes (C1).

import { randomBytes } from "crypto"

/** Who the assistant acts for: the person signed in to the Hub page that
 *  opened the orb panel. Stored on the conversation, never taken from the model. */
export type Viewer = { kind: "owner" } | { kind: "guest"; grantId: string }

/** What a row runs: a POST to one existing dashboard route. */
export interface ActionCall {
  path: string
  body: Record<string, unknown>
}

export interface ActionRow {
  id: string
  /** One line for the tool list the agent sees. */
  description: string
  /** Only the owner may run it. Rows on owner-only pages are owner-only. */
  ownerOnly: boolean
  /** The checked arguments, or why they are refused. */
  parse(args: unknown): { ok: true; args: Record<string, string> } | { ok: false; error: string }
  /** The sentence on the confirm card. Shows in full what will be done (C3). */
  card(args: Record<string, string>): string
  call(args: Record<string, string>): ActionCall
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : ""
}

function taskAction(kind: "cancel" | "followup", a: Record<string, string>, body: Record<string, unknown>): ActionCall {
  const q = new URLSearchParams({ node: a.node, task: a.task, kind })
  return { path: `/api/task/action?${q.toString()}`, body }
}

function runName(a: Record<string, string>): string {
  return a.title || a.task
}

/** The rows. The first two use the route the Hub's own Stop and follow-up
 *  buttons call (wall-chat.client.ts, wall-feed.client.ts, wall-task.client.ts). */
export const ASSISTANT_ACTIONS: readonly ActionRow[] = [
  {
    id: "task.stop",
    description: "Stop a run. Args: node, task, title (the run's name as shown).",
    // The Task page is owner-only (src/hub/pages.ts), so are its buttons.
    ownerOnly: true,
    parse(args) {
      const a = (args ?? {}) as Record<string, unknown>
      const node = str(a.node), task = str(a.task), title = str(a.title)
      if (!node || !task) return { ok: false, error: "node and task are required" }
      return { ok: true, args: { node, task, title } }
    },
    card: (a) => `Stop the run "${runName(a)}"?`,
    call: (a) => taskAction("cancel", a, { reason: "Stopped from the assistant, after the person said yes" }),
  },
  {
    id: "task.followup",
    description: "Send a message into a run as its next turn. Args: node, task, title, text.",
    ownerOnly: true,
    parse(args) {
      const a = (args ?? {}) as Record<string, unknown>
      const node = str(a.node), task = str(a.task), title = str(a.title), text = str(a.text)
      if (!node || !task) return { ok: false, error: "node and task are required" }
      if (!text) return { ok: false, error: "text: what to send is required" }
      return { ok: true, args: { node, task, title, text } }
    },
    // C3: the card shows the full text that will be sent, never a cut version.
    card: (a) => `Send this to "${runName(a)}"?\n\n${a.text}`,
    call: (a) => taskAction("followup", a, { message: a.text }),
  },
]

export function actionRow(id: string): ActionRow | undefined {
  return ASSISTANT_ACTIONS.find((r) => r.id === id)
}

/** C1: the one guard that decides whether this viewer may run this row.
 *  `/api/task/action` itself does not know the viewer (it forwards with the
 *  node token), so the assistant asks here before the card and after Yes. */
export function actionAllowed(viewer: Viewer, row: ActionRow): { ok: true } | { ok: false; error: string } {
  if (viewer.kind === "owner") return { ok: true }
  if (row.ownerOnly) return { ok: false, error: "Not visible to you: only the owner can do this." }
  return { ok: true }
}

export interface Card {
  cardId: string
  conversation: string
  rowId: string
  args: Record<string, string>
  viewer: Viewer
  text: string
  expiresAt: number
}

export type CardAnswer =
  | { status: "run"; card: Card }
  | { status: "declined" }
  | { status: "refused"; error: string }
  | { status: "already answered" }
  | { status: "expired" }
  | { status: "restarted" }
  | { status: "unknown" }

/** What the agent hears for each answer that did not run the action. */
export const CARD_ANSWER_TEXT: Record<Exclude<CardAnswer["status"], "run">, string> = {
  declined: "The person said no.",
  refused: "Not allowed for this person.",
  "already answered": "This card was already answered.",
  expired: "The person did not answer the card.",
  restarted: "The Hub restarted, so the card was dropped. Ask again if it is still wanted.",
  unknown: "No such card.",
}

export const CARD_TTL_MS = 60_000

/**
 * One-time confirm cards, kept in memory only. A card id carries this
 * daemon start's boot id, so after a restart (C2) an old card answers
 * "restarted" instead of running or looking unknown.
 */
export class ConfirmCards {
  private open = new Map<string, Card>()
  private used = new Set<string>()
  readonly bootId: string

  constructor(private readonly now: () => number = Date.now, bootId?: string) {
    this.bootId = bootId ?? randomBytes(4).toString("hex")
  }

  /** A card for this row, or why the viewer may not run it. */
  create(input: { conversation: string; rowId: string; args: unknown; viewer: Viewer }): { ok: true; card: Card } | { ok: false; error: string } {
    const row = actionRow(input.rowId)
    if (!row) return { ok: false, error: `No such action. Allowed: ${ASSISTANT_ACTIONS.map((r) => r.id).join(", ")}` }
    const allowed = actionAllowed(input.viewer, row)
    if (!allowed.ok) return allowed
    const parsed = row.parse(input.args)
    if (!parsed.ok) return parsed
    const card: Card = {
      cardId: `${this.bootId}.${randomBytes(8).toString("hex")}`,
      conversation: input.conversation,
      rowId: row.id,
      args: parsed.args,
      viewer: input.viewer,
      text: row.card(parsed.args),
      expiresAt: this.now() + CARD_TTL_MS,
    }
    this.open.set(card.cardId, card)
    return { ok: true, card }
  }

  /** The person's answer. Runs at most once: the card is spent on any answer. */
  answer(cardId: string, conversation: string, yes: boolean): CardAnswer {
    const [boot] = cardId.split(".")
    if (boot !== this.bootId) return { status: "restarted" }
    if (this.used.has(cardId)) return { status: "already answered" }
    const card = this.open.get(cardId)
    if (!card || card.conversation !== conversation) return { status: "unknown" }
    this.open.delete(cardId)
    this.used.add(cardId)
    if (this.now() > card.expiresAt) return { status: "expired" }
    if (!yes) return { status: "declined" }
    const row = actionRow(card.rowId)
    if (!row) return { status: "unknown" }
    // C1, again after Yes: the viewer is the one stored on the card.
    const allowed = actionAllowed(card.viewer, row)
    if (!allowed.ok) return { status: "refused", error: allowed.error }
    return { status: "run", card }
  }

  /** Cards that passed their time unanswered: the waiting tool call hears "expired". */
  sweep(): Card[] {
    const t = this.now()
    const gone: Card[] = []
    for (const [id, card] of this.open) {
      if (t > card.expiresAt) {
        this.open.delete(id)
        this.used.add(id)
        gone.push(card)
      }
    }
    return gone
  }
}
