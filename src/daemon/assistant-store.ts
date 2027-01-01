// --- Conversations with the ask-an-agent drawer ---------------------------
//
// The dashboard is server-rendered and multi-page, so navigating throws away
// every bit of browser state. Keeping the conversation in the page meant a
// turn died the moment you clicked a tab — exactly when you would want to go
// look at the thing you just asked about.
//
// So the thread lives here. A question is accepted, answered in the
// background, and written back; the drawer polls. Navigating, closing the
// drawer, or reloading loses nothing, and the same conversation is there from
// another tab.

import type Database from "better-sqlite3"
import type { Drawing } from "@/agents/visual-answers"
import { quickRecap } from "./assistant-recap"

/** Makes the recap of a long request (assistant-recap.ts makeRecap); never throws. */
export type Recapper = (asked: string) => Promise<string>

export interface AssistantMessage {
  seq: number
  role: "user" | "assistant"
  content: string
  /** assistant rows only: "pending" until the turn returns. */
  status: "pending" | "done" | "error"
  createdAt: number
  /** assistant rows only: the run answering it, once it has started, so the
   *  page can stream it, stop it and link to it (#1528). */
  taskId?: string | null
  /** assistant rows only: a calm line, not an error (#2598). On a pending
   *  row, why it has not started yet (waiting for room, an upgrade hold);
   *  on a done row, the answer itself is that line (queued behind the
   *  agent's running turn). Null otherwise. */
  notice?: string | null
  /** pending assistant rows only: what the run is doing now, in plain words
   *  ("Searching the web", #2838). Kept in memory, never written. */
  doing?: string
  /** user rows only: what was asked, in one line (#2724). Made once when
   *  the question is stored; absent until a long request's summary is back,
   *  and on turns stored before the column. */
  recap?: string
  /** pending assistant rows only: `content` is the whole spoken answer, and
   *  only its drawing is still being written (#3967). In memory. */
  whole?: true
  /** done assistant rows only: the drawings shown while a spoken answer is
   *  heard (#3967), checked by src/agents/visual-answers.ts. */
  draw?: Drawing[]
}
export interface AssistantThread {
  id: string
  title: string
  agentId: string
  node: string | null
  /** The Waiting on you item the conversation is about (`card:<id>`,
   *  `request:<id>`, #2499 part 1), null for any other conversation. Ask
   *  again on the same item opens this conversation again. */
  about: string | null
  createdAt: number
  updatedAt: number
}

export class AssistantStore {
  /** `${threadId}:${seq}` → the newest step line of a pending run (#2838). */
  private doingNow = new Map<string, string>()
  /** `${threadId}:${seq}` of pending rows whose words are whole (#3967). */
  private wholeNow = new Set<string>()
  private recapper: Recapper | null = null
  private recapFailed: (err: unknown) => void = () => {}

  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS assistant_threads (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, agent_id TEXT NOT NULL,
      node TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS assistant_messages (
      thread_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'done',
      created_at INTEGER NOT NULL, PRIMARY KEY (thread_id, seq));
      CREATE INDEX IF NOT EXISTS assistant_threads_recent ON assistant_threads(updated_at DESC);
      -- The Hub chat opens an agent's latest conversation (#2101 PR 2).
      CREATE INDEX IF NOT EXISTS assistant_threads_agent_recent ON assistant_threads(agent_id, updated_at DESC);`)
    const cols = db.prepare("PRAGMA table_info(assistant_messages)").all() as Array<{ name: string }>
    if (!cols.some(c => c.name === "task_id")) db.exec("ALTER TABLE assistant_messages ADD COLUMN task_id TEXT")
    if (!cols.some(c => c.name === "notice")) db.exec("ALTER TABLE assistant_messages ADD COLUMN notice TEXT")
    if (!cols.some(c => c.name === "recap")) db.exec("ALTER TABLE assistant_messages ADD COLUMN recap TEXT")
    if (!cols.some(c => c.name === "draw")) db.exec("ALTER TABLE assistant_messages ADD COLUMN draw TEXT")
    const tcols = db.prepare("PRAGMA table_info(assistant_threads)").all() as Array<{ name: string }>
    if (!tcols.some(c => c.name === "about")) db.exec("ALTER TABLE assistant_threads ADD COLUMN about TEXT")
    // A turn in flight when the daemon stopped is never coming back; leaving
    // it "pending" would spin the drawer forever.
    db.prepare("UPDATE assistant_messages SET status='error', content=?, notice=NULL WHERE status='pending'")
      .run("Interrupted — the daemon restarted while this was running.")
  }

  /** First words of the question, so the history list reads like the thing
   *  you asked rather than a row of identical timestamps. */
  private static titleFrom(message: string): string {
    const t = message.replace(/\s+/g, " ").trim()
    return (t.length > 60 ? t.slice(0, 59) + "…" : t) || "Untitled"
  }

  createThread(agentId: string, node: string | null, firstMessage: string, about: string | null = null): AssistantThread {
    const now = Date.now()
    const id = `t${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`
    this.db.prepare(`INSERT INTO assistant_threads (id, title, agent_id, node, created_at, updated_at, about)
      VALUES (?,?,?,?,?,?,?)`).run(id, AssistantStore.titleFrom(firstMessage), agentId, node, now, now, about)
    return { id, title: AssistantStore.titleFrom(firstMessage), agentId, node, about, createdAt: now, updatedAt: now }
  }

  /** Newest first; `agentId` keeps one agent's conversations, so the Hub
   *  chat reopens that agent's history when it is picked again (#2101);
   *  `about` keeps the ones about one waiting item (#2499 part 1). With an
   *  agent and no `about`, only plain conversations come back, so the
   *  agent's normal chat never reopens an item conversation. */
  listThreads(limit = 30, agentId?: string, about?: string): Array<AssistantThread & { messages: number }> {
    const conds: string[] = []
    const args: unknown[] = []
    if (agentId) { conds.push("t.agent_id = ?"); args.push(agentId) }
    if (about) { conds.push("t.about = ?"); args.push(about) }
    else if (agentId) conds.push("t.about IS NULL")
    const where = conds.length ? "WHERE " + conds.join(" AND ") : ""
    args.push(limit)
    return this.db.prepare(`SELECT t.id, t.title, t.agent_id AS agentId, t.node, t.about,
      t.created_at AS createdAt, t.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM assistant_messages m WHERE m.thread_id = t.id) AS messages
      FROM assistant_threads t ${where}
      -- rowid breaks the tie: two conversations started in the same
      -- millisecond must not swap places between refreshes.
      ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`).all(...args) as any
  }

  messages(threadId: string): AssistantMessage[] {
    const rows = (this.db.prepare(`SELECT seq, role, content, status, created_at AS createdAt, task_id AS taskId, notice, recap, draw
      FROM assistant_messages WHERE thread_id=? ORDER BY seq`).all(threadId) as Array<Omit<AssistantMessage, "recap" | "draw"> & { recap: string | null; draw: string | null }>)
      // Only a user row with a recap carries the field.
      .map(({ recap, draw, ...m }): AssistantMessage => ({
        ...m,
        ...(recap != null && m.role === "user" ? { recap } : {}),
        ...(draw != null ? { draw: JSON.parse(draw) as Drawing[] } : {}),
      }))
    if (!this.doingNow.size && !this.wholeNow.size) return rows
    return rows.map((m) => {
      if (m.status !== "pending") return m
      const key = `${threadId}:${m.seq}`
      const doing = this.doingNow.get(key)
      return { ...m, ...(doing ? { doing } : {}), ...(this.wholeNow.has(key) ? { whole: true as const } : {}) }
    })
  }

  /** What a pending run is doing now (#2838); null clears it. */
  setDoing(threadId: string, seq: number, line: string | null): void {
    const key = `${threadId}:${seq}`
    if (line) this.doingNow.set(key, line)
    else this.doingNow.delete(key)
  }

  thread(id: string): AssistantThread | undefined {
    return this.db.prepare(`SELECT id, title, agent_id AS agentId, node, about,
      created_at AS createdAt, updated_at AS updatedAt FROM assistant_threads WHERE id=?`).get(id) as any
  }

  /** Who makes the recap of a long request (#2724). Without one, a long
   *  request keeps no recap and the page shows its first line. */
  setRecapper(fn: Recapper | null, onError?: (err: unknown) => void): void {
    this.recapper = fn
    if (onError) this.recapFailed = onError
  }

  /** Append the question and a placeholder for its answer. Returns the seq of
   *  the placeholder so the caller can resolve it when the agent replies.
   *  `asked`: the words the recap is made from, when `question` carries more
   *  (the attached files' line). A short request is its own recap; a long
   *  one is summarised in the background, once (#2724). */
  appendTurn(threadId: string, question: string, asked: string = question): number {
    const now = Date.now()
    const next = (this.db.prepare("SELECT COALESCE(MAX(seq),-1) AS s FROM assistant_messages WHERE thread_id=?")
      .get(threadId) as { s: number }).s + 1
    const insert = this.db.prepare(`INSERT INTO assistant_messages (thread_id, seq, role, content, status, created_at)
      VALUES (?,?,?,?,?,?)`)
    this.db.transaction(() => {
      insert.run(threadId, next, "user", question, "done", now)
      insert.run(threadId, next + 1, "assistant", "", "pending", now)
      this.db.prepare("UPDATE assistant_threads SET updated_at=? WHERE id=?").run(now, threadId)
    })()
    const quick = quickRecap(asked)
    if (quick !== null) this.setRecap(threadId, next, quick)
    else if (this.recapper) {
      const recapper = this.recapper
      // A closed database (shutdown) is the only way this fails: the turn
      // then shows its first line, as an old one does.
      void recapper(asked).then((line) => this.setRecap(threadId, next, line)).catch(this.recapFailed)
    }
    return next + 1
  }

  /** Keep a question's recap. Written once: a recap already there stays,
   *  and a thread deleted meanwhile takes nothing. */
  private setRecap(threadId: string, seq: number, recap: string): void {
    if (!recap) return
    this.db.prepare("UPDATE assistant_messages SET recap=? WHERE thread_id=? AND seq=? AND role='user' AND recap IS NULL")
      .run(recap, threadId, seq)
  }

  /** The run answering a pending row has started. */
  setTask(threadId: string, seq: number, taskId: string): void {
    this.db.prepare("UPDATE assistant_messages SET task_id=? WHERE thread_id=? AND seq=?").run(taskId, threadId, seq)
  }

  /** A calm line on a row (#2598): why a pending turn waits, or null once
   *  it has started. Only a pending row takes it. */
  setNotice(threadId: string, seq: number, notice: string | null): void {
    this.db.prepare("UPDATE assistant_messages SET notice=? WHERE thread_id=? AND seq=? AND status='pending'")
      .run(notice, threadId, seq)
  }

  /** The first words of a pending answer, while the run still works (a
   *  spoken turn's first line, src/voice/first-line.ts). The desktop orb
   *  shows them; resolve() replaces them. Only a pending row takes them. */
  setPartial(threadId: string, seq: number, content: string): void {
    this.db.prepare("UPDATE assistant_messages SET content=? WHERE thread_id=? AND seq=? AND status='pending'")
      .run(content, threadId, seq)
  }

  /** All the words of a pending spoken answer, before its drawing is
   *  written (#3967): they can be said at once. */
  setWhole(threadId: string, seq: number, content: string): void {
    this.setPartial(threadId, seq, content)
    this.wholeNow.add(`${threadId}:${seq}`)
  }

  /** `notice`: the answer is a calm line, not an error (queued, #2598).
   *  `draw`: the drawings of a spoken answer (#3967). */
  resolve(threadId: string, seq: number, content: string, status: "done" | "error", notice: string | null = null, draw?: Drawing[]): void {
    this.db.prepare("UPDATE assistant_messages SET content=?, status=?, notice=?, draw=? WHERE thread_id=? AND seq=?")
      .run(content, status, notice, draw?.length ? JSON.stringify(draw) : null, threadId, seq)
    this.doingNow.delete(`${threadId}:${seq}`)
    this.wholeNow.delete(`${threadId}:${seq}`)
    this.db.prepare("UPDATE assistant_threads SET updated_at=? WHERE id=?").run(Date.now(), threadId)
  }

  deleteThread(id: string): void {
    for (const key of this.doingNow.keys()) if (key.startsWith(`${id}:`)) this.doingNow.delete(key)
    for (const key of this.wholeNow) if (key.startsWith(`${id}:`)) this.wholeNow.delete(key)
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM assistant_messages WHERE thread_id=?").run(id)
      this.db.prepare("DELETE FROM assistant_threads WHERE id=?").run(id)
    })()
  }
}
