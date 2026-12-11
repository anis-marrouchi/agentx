/**
 * The home lease, kept in SQLite (#2150 PR D, design v3 B6 + v3.2 Fix 1).
 *
 * One row per (home, lane): `home` is the C1 key (`leaseHomeOfText`,
 * case-folded), `lane` is the agent id that does the work. Whoever owns
 * the row is the one writer of that agent on that home, whether it is a
 * local run (`enterHome`, work-lane.ts) or a guest acting as that agent
 * (the `claim` verb, guest-verbs.ts).
 *
 * - A local row has no expiry (`expires_at` NULL). It ends only by
 *   release, the lease backstop (which releases), or the boot delete of
 *   this node's local rows. `NULL < :now` is never true in SQLite, so no
 *   claim can take a local row over.
 * - A guest row has a TTL (`homeLease.guestTtlMinutes`, 10 min by
 *   default) and renews with `claim`. Once expired, anyone may take it.
 */

import type Database from "better-sqlite3"

export const GUEST_LEASE_TTL_MS = 10 * 60_000

export type LeaseHolderKind = "local" | "guest"

export interface CoordLease {
  home: string
  lane: string
  leaseId: string
  holderKind: LeaseHolderKind
  holderNode: string
  grantId?: string
  taskId?: string
  /** Epoch ms; null for a local row (never expires). */
  expiresAt: number | null
  updatedAt: number
}

export interface LeaseClaim {
  home: string
  lane: string
  leaseId: string
  holderKind: LeaseHolderKind
  holderNode: string
  grantId?: string
  taskId?: string
  expiresAt: number | null
}

export type AcquireResult = { ok: true; lease: CoordLease } | { ok: false; holder: CoordLease }

interface Row {
  home: string; lane: string; lease_id: string; holder_kind: string; holder_node: string
  grant_id: string | null; task_id: string | null; expires_at: number | null; updated_at: number
}

function fromRow(r: Row): CoordLease {
  return {
    home: r.home, lane: r.lane, leaseId: r.lease_id,
    holderKind: r.holder_kind === "guest" ? "guest" : "local",
    holderNode: r.holder_node,
    ...(r.grant_id ? { grantId: r.grant_id } : {}),
    ...(r.task_id ? { taskId: r.task_id } : {}),
    expiresAt: r.expires_at, updatedAt: r.updated_at,
  }
}

export function ensureCoordLeaseTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS coord_leases (
      home        TEXT NOT NULL,
      lane        TEXT NOT NULL,
      lease_id    TEXT NOT NULL,
      holder_kind TEXT NOT NULL,
      holder_node TEXT NOT NULL,
      grant_id    TEXT,
      task_id     TEXT,
      expires_at  INTEGER,
      updated_at  INTEGER NOT NULL,
      PRIMARY KEY (home, lane)
    );
    CREATE INDEX IF NOT EXISTS idx_coord_leases_id ON coord_leases(lease_id);
  `)
}

/** True when `lease` holds its home at `now`. */
export function leaseLive(lease: CoordLease, now: number): boolean {
  return lease.expiresAt === null || lease.expiresAt >= now
}

export class CoordLeaseStore {
  constructor(private readonly db: Database.Database) {
    ensureCoordLeaseTable(db)
  }

  /** Take the row for (home, lane): free, or held by an expired guest.
   *  One statement, then the caller checks the row is its own. */
  acquire(claim: LeaseClaim, now: number): AcquireResult {
    this.db.prepare(
      `INSERT INTO coord_leases (home, lane, lease_id, holder_kind, holder_node, grant_id, task_id, expires_at, updated_at)
       VALUES (@home, @lane, @leaseId, @holderKind, @holderNode, @grantId, @taskId, @expiresAt, @now)
       ON CONFLICT(home, lane) DO UPDATE SET
         lease_id = excluded.lease_id, holder_kind = excluded.holder_kind, holder_node = excluded.holder_node,
         grant_id = excluded.grant_id, task_id = excluded.task_id, expires_at = excluded.expires_at, updated_at = excluded.updated_at
       WHERE coord_leases.expires_at < @now`,
    ).run({
      home: claim.home, lane: claim.lane, leaseId: claim.leaseId, holderKind: claim.holderKind, holderNode: claim.holderNode,
      grantId: claim.grantId ?? null, taskId: claim.taskId ?? null, expiresAt: claim.expiresAt, now,
    })
    const row = this.row(claim.home, claim.lane)!
    return row.leaseId === claim.leaseId ? { ok: true, lease: row } : { ok: false, holder: row }
  }

  /** A guest renews its own live row. Null when the row is gone, expired,
   *  or another holder's. */
  renew(home: string, lane: string, leaseId: string, grantId: string, expiresAt: number, now: number): CoordLease | null {
    const r = this.db.prepare(
      `UPDATE coord_leases SET expires_at = ?, updated_at = ?
       WHERE home = ? AND lane = ? AND lease_id = ? AND holder_kind = 'guest' AND grant_id = ? AND expires_at >= ?`,
    ).run(expiresAt, now, home, lane, leaseId, grantId, now)
    return r.changes ? this.row(home, lane) : null
  }

  /** Delete the row this lease id owns. True when one was deleted. */
  release(leaseId: string): boolean {
    return this.db.prepare(`DELETE FROM coord_leases WHERE lease_id = ?`).run(leaseId).changes > 0
  }

  /** Free every row a guest grant holds (the grant was paused or ended). */
  releaseGrant(grantId: string): number {
    return this.db.prepare(`DELETE FROM coord_leases WHERE holder_kind = 'guest' AND grant_id = ?`).run(grantId).changes
  }

  setTask(leaseId: string, taskId: string, now: number): void {
    this.db.prepare(`UPDATE coord_leases SET task_id = ?, updated_at = ? WHERE lease_id = ?`).run(taskId, now, leaseId)
  }

  /** The row for (home, lane), expired or not. */
  row(home: string, lane: string): CoordLease | null {
    const r = this.db.prepare(`SELECT * FROM coord_leases WHERE home = ? AND lane = ?`).get(home, lane) as Row | undefined
    return r ? fromRow(r) : null
  }

  /** The live holder of (home, lane) at `now`, if any. */
  holder(home: string, lane: string, now: number): CoordLease | null {
    const r = this.row(home, lane)
    return r && leaseLive(r, now) ? r : null
  }

  /** The live holders of `home`, every lane. */
  onHome(home: string, now: number): CoordLease[] {
    const rows = this.db.prepare(`SELECT * FROM coord_leases WHERE home = ? ORDER BY updated_at`).all(home) as Row[]
    return rows.map(fromRow).filter((l) => leaseLive(l, now))
  }

  /** Boot: this node's local runs died with the last process. Guest rows
   *  stay until they expire. */
  clearLocal(node: string): number {
    return this.db.prepare(`DELETE FROM coord_leases WHERE holder_kind = 'local' AND holder_node = ?`).run(node).changes
  }
}
