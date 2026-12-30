// --- Saved talk records (#2979, the owner 12-05: "have these saved somewhere
// so they can be accessible ... to approve these type of conversations") ---
//
// Each live talk, with or without guests, is written down as it goes
// (TalkLog) and saved when it ends, however it ends (the owner stops it,
// the agent ends an idle talk, the connection drops), as one JSON file in
// ~/.agentx/voice-talks/<talk id>.json: who was in it, who said what in
// order, and when it started and ended. A talk where nothing was heard is
// saved too, and listed as that (#3911). The Hub's Talks pane lists and opens them, owner only
// (src/daemon/hub-talks-routes.ts). Kept 90 days and at most 500 talks;
// older files go when a new one is saved. Words only, never audio.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs"
import { homedir } from "os"
import { join } from "path"

export const TALKS_DIR = join(homedir(), ".agentx", "voice-talks")
export const TALKS_KEEP_DAYS = 90
export const TALKS_MAX = 500
/** The speaker id of the person who owns the talk. */
export const TALK_OWNER = "owner"

/** One stretch of words by one speaker. */
export interface TalkLine {
  at: string
  /** TALK_OWNER, or an agent id. */
  speaker: string
  /** The speaker's display name ("You" for the owner). */
  name: string
  text: string
}

export interface TalkMember { id: string; name: string }

export interface TalkRecord {
  id: string
  /** The host agent: the one the talk was opened with. */
  agent: string
  /** Every agent that was in the talk, host first, guests in join order. */
  members: TalkMember[]
  via: "orb" | "phone"
  startedAt: string
  endedAt: string
  /** close_requested, agent_ended, connection_lost … */
  reason: string
  lines: TalkLine[]
}

/** A record as the list shows it: no words. */
export interface TalkSummary {
  id: string
  agent: string
  members: TalkMember[]
  via: "orb" | "phone"
  startedAt: string
  endedAt: string
  reason: string
  lines: number
  /** The owner's words were heard at least once (#3911). */
  heard: boolean
}

const ID_RE = /^live-[a-z0-9-]{4,64}$/i

export function isTalkId(id: string): boolean {
  return ID_RE.test(id)
}

/** What a talk said, as it goes. Words of one speaker that follow each
 *  other are one line, so a spoken answer of five sentences reads as one. */
export class TalkLog {
  private lines: TalkLine[] = []
  private members: TalkMember[] = []
  readonly startedAt: number

  constructor(host: TalkMember, private now: () => number = Date.now) {
    this.startedAt = now()
    this.members.push(host)
  }

  /** An agent joined: it stays a member after it leaves, it was there. */
  join(m: TalkMember): void {
    if (!this.members.some((x) => x.id === m.id)) this.members.push(m)
  }

  add(speaker: string, name: string, text: string, at: number = this.now()): void {
    const t = text.replace(/\s+/g, " ").trim()
    if (!t) return
    const last = this.lines[this.lines.length - 1]
    if (last && last.speaker === speaker) { last.text = `${last.text} ${t}`; return }
    this.lines.push({ at: new Date(at).toISOString(), speaker, name, text: t })
  }

  /** Who said what so far. */
  get said(): Array<{ name: string; text: string }> { return this.lines.map(({ name, text }) => ({ name, text })) }

  get empty(): boolean { return this.lines.length === 0 }

  record(o: { id: string; agent: string; via: "orb" | "phone"; reason: string }): TalkRecord {
    return {
      id: o.id, agent: o.agent, members: [...this.members], via: o.via,
      startedAt: new Date(this.startedAt).toISOString(), endedAt: new Date(this.now()).toISOString(),
      reason: o.reason, lines: this.lines.map((l) => ({ ...l })),
    }
  }
}

export class TalkRecordStore {
  constructor(private dir = TALKS_DIR, private now = () => Date.now()) {}

  /** Saves a talk, with or without words. False when its id is not a talk's. */
  save(r: TalkRecord): boolean {
    if (!isTalkId(r.id)) return false
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const file = join(this.dir, `${r.id}.json`)
    // Written whole, then moved in place: a crash never leaves half a talk.
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(r, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
    this.prune()
    return true
  }

  get(id: string): TalkRecord | null {
    if (!isTalkId(id)) return null
    const file = join(this.dir, `${id}.json`)
    if (!existsSync(file)) return null
    try { return JSON.parse(readFileSync(file, "utf8")) as TalkRecord } catch { return null }
  }

  /** The newest talks first, without their words. */
  list(limit = 100): TalkSummary[] {
    const out: TalkSummary[] = []
    for (const id of this.ids()) {
      const r = this.get(id)
      if (!r) continue
      out.push({ id: r.id, agent: r.agent, members: r.members, via: r.via, startedAt: r.startedAt, endedAt: r.endedAt, reason: r.reason, lines: r.lines.length, heard: r.lines.some((l) => l.speaker === TALK_OWNER) })
    }
    return out.sort((a, b) => b.endedAt.localeCompare(a.endedAt)).slice(0, limit)
  }

  /** Talk ids on disk, by file. */
  private ids(): string[] {
    if (!existsSync(this.dir)) return []
    return readdirSync(this.dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).filter(isTalkId)
  }

  /** Drops talks older than TALKS_KEEP_DAYS, then the oldest past TALKS_MAX. */
  private prune(): void {
    const cut = this.now() - TALKS_KEEP_DAYS * 86_400_000
    const files = this.ids().map((id) => {
      const file = join(this.dir, `${id}.json`)
      return { file, at: statSync(file).mtimeMs }
    }).sort((a, b) => b.at - a.at)
    files.forEach((f, i) => {
      if (f.at < cut || i >= TALKS_MAX) {
        try { unlinkSync(f.file) } catch { /* gone already */ }
      }
    })
  }
}
