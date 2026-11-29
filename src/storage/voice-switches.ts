// "talk to Ops" / "back to secretary" switches, kept so the Hub's Voice
// thread can draw a divider at both ends (#2108).
//
// The switch itself lives only in memory (VoiceMeshProxy.targets), so
// without this record a thread could not say where a run of turns went or
// where it came from. One row per switch that /ask carried out: the voice
// session, the agent it was talking to before, the agent it talks to now,
// the mesh peer when the new agent is remote, and when.
//
// Created by name (CREATE TABLE IF NOT EXISTS) from the migrations in
// sqlite.ts, like forge_comments: a numbered step could collide with
// another branch's number and be skipped. Retention: the same as
// task_traces, pruned by pruneSqliteTables on the same cut-off.

import type Database from "better-sqlite3"

export interface VoiceSwitchRow {
  session: string
  fromAgent: string
  toAgent: string
  /** The mesh peer hosting `toAgent`; null for a local agent. */
  peer: string | null
  /** ms since the epoch. */
  at: number
}

export function ensureVoiceSwitchesTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS voice_switches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session TEXT NOT NULL,
      from_agent TEXT NOT NULL,
      to_agent TEXT NOT NULL,
      peer TEXT,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_voice_switches_from ON voice_switches(from_agent, at);
    CREATE INDEX IF NOT EXISTS idx_voice_switches_to ON voice_switches(to_agent, at);
  `)
}

export function insertVoiceSwitch(db: Database.Database, s: VoiceSwitchRow): void {
  db.prepare(
    "INSERT INTO voice_switches (session, from_agent, to_agent, peer, at) VALUES (?, ?, ?, ?, ?)",
  ).run(s.session.slice(0, 120), s.fromAgent.slice(0, 120), s.toAgent.slice(0, 120), s.peer?.slice(0, 120) ?? null, s.at)
}

/** What /ask writes when switchTo returned: one row when the session now
 *  talks to someone else, none when it was already talking to `switched`
 *  ("talk to Ops" said to Ops). A failed write loses a divider, never the
 *  turn: the error goes to `log`. True when a row was written. */
export function recordVoiceSwitch(
  db: Database.Database | null | undefined,
  s: { session: string; talkingTo: string; switched: string; peer: string | null; at?: number },
  log: (msg: string) => void = () => {},
): boolean {
  if (!db || s.talkingTo === s.switched) return false
  try {
    insertVoiceSwitch(db, { session: s.session, fromAgent: s.talkingTo, toAgent: s.switched, peer: s.peer, at: s.at ?? Date.now() })
    return true
  } catch (e: any) {
    log(`[voice] switch not recorded: ${e?.message ?? e}`)
    return false
  }
}

/** Switches that touch `agent` at either end, in [from, to), newest first. */
export function voiceSwitchesOf(
  db: Database.Database,
  agent: string,
  from: number,
  to: number,
  limit = 200,
): VoiceSwitchRow[] {
  const rows = db.prepare(`
    SELECT session, from_agent, to_agent, peer, at FROM voice_switches
     WHERE (from_agent = ? OR to_agent = ?) AND at >= ? AND at < ? AND from_agent <> to_agent
     ORDER BY at DESC, id DESC
     LIMIT ?
  `).all(agent, agent, from, to, limit) as Array<Record<string, any>>
  return rows.map((r) => ({ session: r.session, fromAgent: r.from_agent, toAgent: r.to_agent, peer: r.peer ?? null, at: r.at }))
}
