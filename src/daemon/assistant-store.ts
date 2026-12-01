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
}
export interface AssistantThread {
  id: string
  title: string
  agentId: string
  node: string | null
  createdAt: number
  updatedAt: number
}

export class AssistantStore {
  /** `${threadId}:${seq}` → the newest step line of a pending run (#2838). */
  private doingNow = new Map<string, string>()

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

  createThread(agentId: string, node: string | null, firstMessage: string): AssistantThread {
    const now = Date.now()
    const id = `t${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`
    this.db.prepare("INSERT INTO assistant_threads VALUES (?,?,?,?,?,?)")
      .run(id, AssistantStore.titleFrom(firstMessage), agentId, node, now, now)
    return { id, title: AssistantStore.titleFrom(firstMessage), agentId, node, createdAt: now, updatedAt: now }
  }

  /** Newest first; `agentId` keeps one agent's conversations, so the Hub
   *  chat reopens that agent's history when it is picked again (#2101). */
  listThreads(limit = 30, agentId?: string): Array<AssistantThread & { messages: number }> {
    const where = agentId ? "WHERE t.agent_id = ?" : ""
    const args: unknown[] = agentId ? [agentId, limit] : [limit]
    return this.db.prepare(`SELECT t.id, t.title, t.agent_id AS agentId, t.node,
      t.created_at AS createdAt, t.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM assistant_messages m WHERE m.thread_id = t.id) AS messages
      FROM assistant_threads t ${where}
      -- rowid breaks the tie: two conversations started in the same
      -- millisecond must not swap places between refreshes.
      ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`).all(...args) as any
  }

  messages(threadId: string): AssistantMessage[] {
    const rows = this.db.prepare(`SELECT seq, role, content, status, created_at AS createdAt, task_id AS taskId, notice
      FROM assistant_messages WHERE thread_id=? ORDER BY seq`).all(threadId) as AssistantMessage[]
    if (!this.doingNow.size) return rows
    return rows.map((m) => {
      const doing = m.status === "pending" ? this.doingNow.get(`${threadId}:${m.seq}`) : undefined
      return doing ? { ...m, doing } : m
    })
  }

  /** What a pending run is doing now (#2838); null clears it. */
  setDoing(threadId: string, seq: number, line: string | null): void {
    const key = `${threadId}:${seq}`
    if (line) this.doingNow.set(key, line)
    else this.doingNow.delete(key)
  }

  thread(id: string): AssistantThread | undefined {
    return this.db.prepare(`SELECT id, title, agent_id AS agentId, node,
      created_at AS createdAt, updated_at AS updatedAt FROM assistant_threads WHERE id=?`).get(id) as any
  }

  /** Append the question and a placeholder for its answer. Returns the seq of
   *  the placeholder so the caller can resolve it when the agent replies. */
  appendTurn(threadId: string, question: string): number {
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
    return next + 1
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

  /** `notice`: the answer is a calm line, not an error (queued, #2598). */
  resolve(threadId: string, seq: number, content: string, status: "done" | "error", notice: string | null = null): void {
    this.db.prepare("UPDATE assistant_messages SET content=?, status=?, notice=? WHERE thread_id=? AND seq=?")
      .run(content, status, notice, threadId, seq)
    this.doingNow.delete(`${threadId}:${seq}`)
    this.db.prepare("UPDATE assistant_threads SET updated_at=? WHERE id=?").run(Date.now(), threadId)
  }

  deleteThread(id: string): void {
    for (const key of this.doingNow.keys()) if (key.startsWith(`${id}:`)) this.doingNow.delete(key)
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM assistant_messages WHERE thread_id=?").run(id)
      this.db.prepare("DELETE FROM assistant_threads WHERE id=?").run(id)
    })()
  }
}
