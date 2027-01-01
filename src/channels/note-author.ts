import type Database from "better-sqlite3"
import { getEventBus } from "@/events/bus"
import { forgeCommentAuthor } from "@/storage/forge-comments"
import { agentRanBetween } from "@/storage/traces"
import { WAKE_SELF_MARK } from "@/workflows/wake"
import { detectAgentxMarker, stripAgentxMarkers, UNKNOWN_AGENT } from "./outbound-marker"

// --- Who wrote this note? (#3340) ---
//
// An agent can post with its owner's GitHub or GitLab login, so the login
// alone does not say who wrote a note, and a signature in the text is only
// what the text says. The author comes from what this node saw happen:
//
//   1. the comment's id: recorded when the daemon posted it, or when an
//      agent's own gh/glab command answered with its address;
//   2. an agent's posting command on the same issue at the same moment;
//   3. a signature, only when that agent was running then. An agent this
//      node does not know may live on another node: its signature is kept.
//
// A signature nothing backs names no agent ("unknown"). No signature and
// nothing seen: the person the account belongs to.

type Forge = "github" | "gitlab"

/** A post is a note, a review or an inline comment. Their ids may be equal. */
export type NoteKind = "comment" | "review" | "review-comment"

export interface ForgeNote {
  channel: Forge
  repo: string
  number: number
  id: string
  kind?: NoteKind
  body: string | null | undefined
  /** When it was written, as the forge says. */
  at?: string
  /** Read back later, not just arrived: nothing to wait for. */
  old?: boolean
}

/** The agent that wrote it, UNKNOWN_AGENT, or null for the person. */
export type NoteAuthorOf = (note: ForgeNote) => Promise<string | null>

/** Forge clocks, and the time a command needs to reach the forge. */
const MARGIN_MS = 30_000
/** How long a note waits for the command that may have posted it. */
const WAIT_MS = 5_000
const KEEP_MS = 10 * 60_000
const KEEP_MAX = 500

const CLI_POST = /\bgh\s+(?:issue|pr)\s+(?:comment|review|close|reopen)\b|\bglab\s+(?:issue|mr)\s+(?:note|comment|close|reopen)\b/g
const API_CALL = /\b(?:gh|glab)\s+api\b[^\n;|&]*(?:comments|reviews|replies|notes|discussions|graphql)|\bcurl\b[^\n;|&]*(?:\/comments|\/reviews|\/replies|\/notes|\/discussions)/g
const API_WRITE = /(?:^|\s)(?:-f|-F|-d|--field|--raw-field|--input|--data(?:-\w+)?|(?:-X|--method|--request)[ =]?["']?POST)(?=[\s=@"']|$)/
const NUMBER = /\b(?:issue|pr|mr)\s+(?:comment|review|close|reopen|note)\s+["']?(?:\S*\/)?#?(\d+)\b|\/(?:issues|pulls|merge_requests)\/(\d+)\b/g

/** How many notes a shell command posts; 0 when it only reads. */
function postsIn(command: string): number {
  const api = API_WRITE.test(command) ? command.match(API_CALL)?.length ?? 0 : 0
  return (command.match(CLI_POST)?.length ?? 0) + api
}

const GITHUB_NOTE = /github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)#(issuecomment-|pullrequestreview-|discussion_r)(\d+)/g
const GITLAB_NOTE = /https?:\/\/[^/\s"]+\/([\w./-]+?)\/-\/(issues|work_items|merge_requests)\/(\d+)#note_(\d+)/g
const GITHUB_KIND: Record<string, NoteKind> = { "issuecomment-": "comment", "pullrequestreview-": "review", discussion_r: "review-comment" }

interface Posted { channel: Forge; chatId: string; kind: NoteKind; id: string }

function notesIn(output: string): Posted[] {
  const out = new Map<string, Posted>()
  for (const m of output.matchAll(GITHUB_NOTE)) {
    out.set(m[4] + m[5], { channel: "github", chatId: `${m[1]}:${m[2] === "pull" ? "pull" : "issue"}:${m[3]}`, kind: GITHUB_KIND[m[4]], id: m[5] })
  }
  for (const m of output.matchAll(GITLAB_NOTE)) {
    out.set(m[4], { channel: "gitlab", chatId: `${m[1]}:${m[2] === "merge_requests" ? "merge_request" : "issue"}:${m[3]}`, kind: "comment", id: m[4] })
  }
  return [...out.values()]
}

/** Keep who posted a note, from the address the forge gave it. */
export function recordNote(url: string | undefined, agentId: string): void {
  for (const n of notesIn(url ?? "")) {
    if (n.kind === "comment") getEventBus().emit("forge:commented", { channel: n.channel, chatId: n.chatId, commentId: n.id, agentId, at: new Date().toISOString() })
  }
}

interface Command {
  agentId: string
  channels: Set<Forge>
  /** Empty: the command names none (`gh pr comment` on its own branch). */
  numbers: Set<number>
  from: number
  /** Null while it runs. */
  to: number | null
  /** Posts whose address the command did not print. */
  unseen: number
  ended: Promise<void>
  end: () => void
}

/** The posting commands agents run on this node, as their runs show them. */
export class AgentPosts {
  private commands = new Map<string, Command>()
  private seen = new Map<string, string>()

  constructor(private now: () => number = Date.now) {}

  started(callId: string, agentId: string, command: string): void {
    const posts = postsIn(command)
    if (!posts || this.commands.has(callId)) return
    const gitlab = /\bglab\b|\/api\/v4\//.test(command)
    const github = /\bgh\b|api\.github\.com/.test(command)
    let end = () => {}
    const ended = new Promise<void>((done) => { end = done })
    this.commands.set(callId, {
      agentId, ended, end, unseen: posts, from: this.now(), to: null,
      channels: new Set<Forge>([...(github ? ["github" as const] : []), ...(gitlab ? ["gitlab" as const] : [])]),
      numbers: new Set([...command.matchAll(NUMBER)].map((m) => Number(m[1] ?? m[2]))),
    })
    for (const [id, c] of this.commands) {
      if (this.commands.size > KEEP_MAX || (c.to !== null && c.to < this.now() - KEEP_MS)) this.commands.delete(id)
      else break
    }
  }

  finished(callId: string, output: string): void {
    const c = this.commands.get(callId)
    if (!c || c.to !== null) return
    c.to = this.now()
    const notes = notesIn(output)
    // More addresses than posts: the command also listed other notes, and
    // which are its own cannot be told from here.
    if (notes.length <= c.unseen) {
      c.unseen -= notes.length
      for (const n of notes) {
        this.seen.set(`${n.channel}:${n.kind}:${n.id}`, c.agentId)
        if (this.seen.size > KEEP_MAX) this.seen.delete(this.seen.keys().next().value as string)
        if (n.kind === "comment") {
          getEventBus().emit("forge:commented", { channel: n.channel, chatId: n.chatId, commentId: n.id, agentId: c.agentId, at: new Date(c.to).toISOString() })
        }
      }
    }
    c.end()
  }

  /** The agent whose command posted this note, UNKNOWN_AGENT when two may
   *  have, or null. */
  async authorOf(note: ForgeNote, waitMs = WAIT_MS): Promise<string | null> {
    const key = `${note.channel}:${note.kind ?? "comment"}:${note.id}`
    const written = Date.parse(note.at ?? "")
    const at = Number.isNaN(written) ? this.now() : written
    const near = () => [...this.commands.values()].filter((c) =>
      c.unseen > 0 && c.channels.has(note.channel) && (!c.numbers.size || c.numbers.has(note.number)) &&
      at >= c.from - MARGIN_MS && at <= (c.to ?? Infinity) + MARGIN_MS)
    const known = this.seen.get(key)
    if (known) return known
    const running = near().filter((c) => c.to === null)
    if (running.length) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.all(running.map((c) => c.ended)),
        new Promise((done) => { timer = setTimeout(done, waitMs) }),
      ])
      clearTimeout(timer)
      const told = this.seen.get(key)
      if (told) return told
    }
    const left = near()
    const agents = new Set(left.map((c) => c.agentId))
    if (!agents.size) return null
    if (agents.size > 1) return UNKNOWN_AGENT
    left[0].unseen--
    const agentId = left[0].agentId
    this.seen.set(key, agentId)
    return agentId
  }
}

/** This node's: runs write to it, the forge channels read it. */
export const agentPosts = new AgentPosts()

/** The author of a note from an account AgentX posts with. Ask only for
 *  such an account: a note from any other is its own person's. */
export function noteAuthorResolver(deps: {
  db: () => Database.Database | null
  isLocalAgent: (id: string) => boolean
  posts?: AgentPosts
}): NoteAuthorOf {
  const posts = deps.posts ?? agentPosts
  return async (note) => {
    const db = deps.db()
    const recorded = () => {
      try { return db && (note.kind ?? "comment") === "comment" ? forgeCommentAuthor(db, note.channel, note.id) : null } catch { return null }
    }
    const signed = detectAgentxMarker(note.body)
    const known = recorded()
    if (known) return known
    if (note.old) return signed
    const posted = await posts.authorOf(note)
    if (posted) return posted
    // The daemon's own post may have been recorded while this one waited.
    const late = recorded()
    if (late) return late
    if (!signed || signed === UNKNOWN_AGENT || !db || !deps.isLocalAgent(signed)) return signed
    const now = Date.now()
    const written = Date.parse(note.at ?? "")
    try {
      return agentRanBetween(db, signed, (Number.isNaN(written) ? now : written) - MARGIN_MS, now) ? signed : UNKNOWN_AGENT
    } catch {
      return signed
    }
  }
}

/** The body signed by its real author, so everything that reads the
 *  signature further on reads the right one. Unchanged when it already is. */
export function signedBy(body: string, author: string | null): string {
  if (detectAgentxMarker(body) === author) return body
  const bare = stripAgentxMarkers(body)
  // The no-wake mark is not a signature: it stays.
  const mark = body.includes(WAKE_SELF_MARK) ? `\n${WAKE_SELF_MARK}` : ""
  return (author ? `${bare}\n\n<!-- agentx:${author} -->` : bare) + mark
}
