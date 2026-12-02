import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs"
import { dirname, isAbsolute, resolve } from "path"
import { randomBytes } from "crypto"
import { z } from "zod"
import { LockBusyError, withLock } from "@/wiki/facts/ledger-file"

// --- The Ideas inbox (#2156) ---
//
// The owner's ideas, caught on the Hub or the phone before they are work.
// One file per Hub, `.agentx/ideas.json`, private like the menu
// (hub-menu.ts): zod-checked on read, written whole (temp + rename) under
// the file's lock. Idea texts are never logged.
//
// An idea is open until the owner drops it, marks it done, or starts it:
// Start turns it into a request owed to the owner, with the idea as its
// home, and the idea is done. Start runs once (C4): a second Start on the
// same idea gives back the request it already made.
//
// Start writes the request's id into the idea before the request is made
// (N2). If the file can't be written then, no request is made; if it can't
// be written after, the idea already names its request, so a second Start
// finds that request and finishes, instead of making another.
//
// Done and dropped ideas go 90 days after their last change, on the next
// write, except an idea that became a request (C3): the request's link
// back to it must keep working.
//
// agentx_note is a different path: it carries an agent's idea out to the
// owner's notes app. This inbox carries the owner's ideas into AgentX.

export const DEFAULT_IDEAS_FILE = ".agentx/ideas.json"
export const IDEAS_VERSION = 1
export const IDEA_TEXT_MAX = 2000
export const IDEAS_OPEN_MAX = 500
export const IDEAS_KEEP_DAYS = 90
export const IDEA_STATES = ["open", "done", "dropped"] as const
export type IdeaState = (typeof IDEA_STATES)[number]

export interface Idea {
  id: string
  text: string
  createdAt: string
  updatedAt: string
  state: IdeaState
  /** The project key it went to on Start. */
  project?: string
  /** The request Start made. */
  request?: string
  /** The agent Start gave it to. */
  agent?: string
}

export interface IdeasFile {
  version: number
  /** Goes up by one on every write. A text edit that names an older one is
   *  refused (409), so two open pages can't overwrite each other's words. */
  revision: number
  ideas: Idea[]
}

const IDEA_ID = /^idea_[a-z0-9]{8,32}$/

export function isIdeaId(v: unknown): v is string {
  return typeof v === "string" && IDEA_ID.test(v)
}

const ideaSchema = z.object({
  id: z.string().regex(IDEA_ID),
  text: z.string().min(1).max(IDEA_TEXT_MAX),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  state: z.enum(IDEA_STATES),
  project: z.string().max(200).optional(),
  request: z.string().max(80).optional(),
  agent: z.string().max(64).optional(),
}).strict()

const fileSchema = z.object({
  version: z.literal(IDEAS_VERSION),
  revision: z.number().int().min(0),
  ideas: z.array(ideaSchema),
})

export function ideasFile(root: string, file = DEFAULT_IDEAS_FILE): string {
  return isAbsolute(file) ? file : resolve(root, file)
}

/** The idea's words: trimmed, not empty, at most IDEA_TEXT_MAX. */
export function parseIdeaText(v: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const text = typeof v === "string" ? v.trim() : ""
  if (!text) return { ok: false, error: "Write the idea first." }
  if (text.length > IDEA_TEXT_MAX) return { ok: false, error: `An idea is at most ${IDEA_TEXT_MAX} characters.` }
  return { ok: true, value: text }
}

function writeFile(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 })
  renameSync(tmp, path)
}

export type IdeasChanged<T = { idea: Idea }> = ({ ok: true; revision: number } & T) | { ok: false; status: 400 | 404 | 409 | 503; error: string }

export type StartMade = { ok: true; request: string; agent: string; project?: string } | { ok: false; status: 400 | 404 | 409 | 503; error: string }

/** What Start makes: a request, by the caller (hub-ideas-routes.ts).
 *  `request` is the id a new request gets; `make` opens the request with
 *  the id it is given, or gives back the one that already has it, so it
 *  can run twice for the same idea and make one request (N2). */
export interface StartWork {
  request: string
  make: (idea: Idea, request: string) => StartMade
}

/** Writes the whole file (temp + rename). Tests swap it to fail a write. */
export type WriteIdeas = (path: string, file: IdeasFile) => void

export const IDEA_GONE = "This idea is no longer in the inbox."
const SAVE_FAILED = "The inbox could not be saved on the computer. Nothing changed; try again."

export class IdeaStore {
  constructor(private path: string, private now: () => number = Date.now, private write: WriteIdeas = writeFile) {}

  /** Every idea, newest first. A file that can't be read whole is shown
   *  empty and marked damaged; every change is refused until it is fixed
   *  by hand, so nothing in it is overwritten. */
  read(): { ideas: Idea[]; revision: number; damaged: boolean } {
    const r = this.load()
    if (!r.ok) return { ideas: [], revision: 0, damaged: r.damaged }
    return { ideas: [...r.file.ideas].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), revision: r.file.revision, damaged: false }
  }

  get(id: string): Idea | null {
    return this.read().ideas.find((i) => i.id === id) ?? null
  }

  add(body: Record<string, unknown>): IdeasChanged {
    const text = parseIdeaText(body.text)
    if (!text.ok) return { ok: false, status: 400, error: text.error }
    return this.change<{ idea: Idea }>((file) => {
      if (file.ideas.filter((i) => i.state === "open").length >= IDEAS_OPEN_MAX) {
        return { ok: false, status: 409, error: `The inbox holds ${IDEAS_OPEN_MAX} open ideas. Start, finish or drop some first.` }
      }
      const at = new Date(this.now()).toISOString()
      const idea: Idea = { id: `idea_${randomBytes(6).toString("hex")}`, text: text.value, createdAt: at, updatedAt: at, state: "open" }
      file.ideas.push(idea)
      return { ok: true, idea }
    })
  }

  /** New words (with the revision they were read at) or a new state. */
  update(id: string, body: Record<string, unknown>): IdeasChanged {
    const hasText = body.text !== undefined
    const state = body.state
    if (!hasText && state === undefined) return { ok: false, status: 400, error: "Send the new text or state." }
    if (state !== undefined && !(IDEA_STATES as readonly unknown[]).includes(state)) return { ok: false, status: 400, error: "The state is open, done or dropped." }
    let text: string | undefined
    if (hasText) {
      const t = parseIdeaText(body.text)
      if (!t.ok) return { ok: false, status: 400, error: t.error }
      text = t.value
      if (typeof body.revision !== "number") return { ok: false, status: 400, error: "Send the inbox's revision with the new text." }
    }
    return this.change<{ idea: Idea }>((file) => {
      const idea = file.ideas.find((i) => i.id === id)
      if (!idea) return { ok: false, status: 404, error: IDEA_GONE }
      if (text !== undefined && body.revision !== file.revision) {
        return { ok: false, status: 409, error: "The inbox was changed somewhere else. Reload it and make the change again." }
      }
      if (idea.request && idea.state === "open") {
        return { ok: false, status: 409, error: "This idea is being started. Press Start again to finish it." }
      }
      if (idea.request && (text !== undefined || state === "open")) {
        return { ok: false, status: 409, error: "This idea is already work. Change the request instead." }
      }
      if (state === "open" && idea.state !== "open" && file.ideas.filter((i) => i.state === "open").length >= IDEAS_OPEN_MAX) {
        return { ok: false, status: 409, error: `The inbox holds ${IDEAS_OPEN_MAX} open ideas. Start, finish or drop some first.` }
      }
      if (text !== undefined) idea.text = text
      if (state !== undefined) idea.state = state as IdeaState
      idea.updatedAt = new Date(this.now()).toISOString()
      return { ok: true, idea }
    })
  }

  /** Start: the idea becomes a request, once (C4). The check and the
   *  request run under the file's lock, so two Starts at the same moment
   *  make one request; a later Start gets the same request back.
   *
   *  N2: the request's id goes into the file first, then the request is
   *  made, then the idea is marked done. A failed first write makes no
   *  request; a failed last write leaves the idea naming its request, and
   *  the next Start finishes it with that same request. */
  start(id: string, work: StartWork): IdeasChanged<{ idea: Idea; existing: boolean }> {
    try {
      return withLock(this.path, (): IdeasChanged<{ idea: Idea; existing: boolean }> => {
        const r = this.load()
        if (!r.ok && r.damaged) return this.damagedReply()
        const file: IdeasFile = r.ok ? r.file : { version: IDEAS_VERSION, revision: 0, ideas: [] }
        const idea = file.ideas.find((i) => i.id === id)
        if (!idea) return { ok: false, status: 404, error: IDEA_GONE }
        if (idea.request && idea.state !== "open") return { ok: true, idea, existing: true, revision: file.revision }
        if (idea.state !== "open") return { ok: false, status: 409, error: `This idea is ${idea.state}. Open it again to start it.` }
        const pending = idea.request
        if (!pending) {
          idea.request = work.request
          if (!this.save(file)) return { ok: false, status: 503, error: SAVE_FAILED }
        }
        const made = work.make(idea, idea.request!)
        if (!made.ok) {
          // Nothing was made: the idea is plain open again.
          if (!pending) { delete idea.request; this.save(file) }
          return made
        }
        idea.request = made.request
        idea.agent = made.agent
        if (made.project) idea.project = made.project
        idea.state = "done"
        idea.updatedAt = new Date(this.now()).toISOString()
        if (!this.save(file)) {
          return { ok: false, status: 503, error: "The request was made, but the inbox could not be saved. Press Start again to finish: it opens the same request." }
        }
        return { ok: true, idea, existing: !!pending, revision: file.revision }
      }, { what: "The ideas file" })
    } catch (e) {
      if (e instanceof LockBusyError) return { ok: false, status: 409, error: e.message }
      throw e
    }
  }

  /** One write of the whole file; false when it failed (the revision is
   *  put back, so the file and the reply agree). */
  private save(file: IdeasFile): boolean {
    file.revision += 1
    file.ideas = this.kept(file.ideas)
    try { this.write(this.path, file); return true } catch {
      file.revision -= 1
      return false
    }
  }

  private damagedReply(): { ok: false; status: 409; error: string } {
    return { ok: false, status: 409, error: `The ideas file (${this.path}) can't be read. Fix or remove it on the computer, then try again.` }
  }

  private load(): { ok: true; file: IdeasFile } | { ok: false; damaged: boolean } {
    let text: string
    try { text = readFileSync(this.path, "utf-8") } catch (e: any) {
      return { ok: false, damaged: e?.code !== "ENOENT" }
    }
    try {
      const parsed = fileSchema.safeParse(JSON.parse(text))
      return parsed.success ? { ok: true, file: parsed.data as IdeasFile } : { ok: false, damaged: true }
    } catch { return { ok: false, damaged: true } }
  }

  /** Runs one change under the lock and writes the file, unless the change
   *  refused or said nothing changed (unchanged). */
  private change<T extends object>(fn: (file: IdeasFile) => ({ ok: true; unchanged?: boolean } & T) | { ok: false; status: 400 | 404 | 409 | 503; error: string }): IdeasChanged<T> {
    try {
      return withLock(this.path, () => {
        const r = this.load()
        if (!r.ok && r.damaged) return this.damagedReply()
        const file: IdeasFile = r.ok ? r.file : { version: IDEAS_VERSION, revision: 0, ideas: [] }
        const out = fn(file)
        if (!out.ok) return out
        const { unchanged, ...rest } = out as { ok: true; unchanged?: boolean } & T
        if (unchanged) return { ...rest, revision: file.revision } as IdeasChanged<T>
        if (!this.save(file)) return { ok: false, status: 503, error: SAVE_FAILED }
        return { ...rest, revision: file.revision } as IdeasChanged<T>
      }, { what: "The ideas file" })
    } catch (e) {
      if (e instanceof LockBusyError) return { ok: false, status: 409, error: e.message }
      throw e
    }
  }

  /** Done and dropped ideas older than IDEAS_KEEP_DAYS go, except one that
   *  became a request (C3). */
  private kept(ideas: Idea[]): Idea[] {
    const cutoff = this.now() - IDEAS_KEEP_DAYS * 86_400_000
    return ideas.filter((i) => i.state === "open" || !!i.request || Date.parse(i.updatedAt) >= cutoff)
  }
}
