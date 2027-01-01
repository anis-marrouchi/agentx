import type Database from "better-sqlite3"
import { storedOrigin, type RootInitiator } from "@/a2a/initiator"

// --- The origin of a job, request or promise (#3341) ---
//
// All three are rows of `requests`, and each keeps the record of who
// started its chain. Written once, when the row is: the turn's own record,
// else the parent's. With neither it stays empty and reads "not recorded".

export interface OriginInput {
  origin?: RootInitiator | null
  parentId?: string | null
}

export function writeOrigin(db: Database.Database, id: string, from: OriginInput): void {
  db.prepare("UPDATE requests SET origin_json = COALESCE(?, (SELECT p.origin_json FROM requests p WHERE p.id = ?)) WHERE id = ? AND origin_json IS NULL")
    .run(from.origin ? JSON.stringify(from.origin) : null, from.parentId ?? null, id)
}

export function readOrigin(db: Database.Database, id: string): RootInitiator | null {
  const row = db.prepare("SELECT origin_json FROM requests WHERE id = ?").get(id) as { origin_json: string | null } | undefined
  return storedOrigin(row?.origin_json)
}
