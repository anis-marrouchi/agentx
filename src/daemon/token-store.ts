import { createHash, randomBytes } from "crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs"
import { resolve, dirname } from "path"

// --- Scoped API tokens ---
//
// Tokens let external services (other agentx instances, webhook senders, custom
// apps) talk to this daemon with explicit scopes instead of sharing a single
// all-powerful dashboard token.
//
// We only ever store the sha256 of each token + its printable prefix. The full
// token is shown exactly once, at creation time, and the operator copies it.
// Format:  agx_live_<hex(32)>   — prefix lets secret-scanners catch leaks.
//
// Scopes (string equality; "agent:*" grants any agent):
//   dashboard:read   — /api/live, /api/agents, /api/task/history
//   dashboard:write  — /api/admin/*, config mutation endpoints
//   agent:<id>       — /api/public/agents/<id>/messages
//   agent:*          — any agent
//   mesh:peer        — cross-node mesh (forward-compatible — not enforced yet)
//   app              — the phone app (/app, /api/app/*) and nothing else;
//                      minted per device by `agentx app pair`
//   app:live         — next to `app`: this phone may follow a running task
//                      and Stop or send to it (/api/app/tasks/{stream,
//                      cancel,followup}). Never logs in on its own. Turned
//                      on with `agentx app pair --live` or
//                      `agentx app live <device> on` (#2103)
//   app:agents       — next to `app`: this phone may create, edit, pause,
//                      test drive and remove agents (/api/app/agents/manage,
//                      the Hub's own handlers). Never logs in on its own.
//                      Turned on with `agentx app pair --agents` or
//                      `agentx app agents <device> on` (#2144)
//   member:<person>  — one teammate's own work page (/member, /api/member/*)
//                      and nothing else; minted per machine by
//                      `agentx people invite` (#385)
//   guest:<grant>    — a guest mesh's key: /mesh/guest/* inside that grant
//                      and nothing else; minted by `agentx mesh guests
//                      invite` (#380)
//   wall:portfolio   — the Wall's portfolio summary (/portfolio,
//                      /api/portfolio) and nothing else; one per person,
//                      minted by the owner with `agentx token create` (#1194)

export const TOKEN_PREFIX = "agx_live_"
const DEFAULT_FILE = ".agentx/tokens.json"

export interface TokenRecord {
  id: string                 // short public id (shown in lists)
  name: string
  prefix: string             // full printable prefix (TOKEN_PREFIX + first-4 chars of body)
  hash: string               // sha256 of the full token
  scopes: string[]
  createdAt: string
  expiresAt?: string
  revokedAt?: string
  lastUsedAt?: string
  /** The Android app's version on this phone, as it last said (#2906). */
  appVersion?: string
  appVersionAt?: string
}

export class TokenStore {
  private file: string

  constructor(baseDir: string = process.cwd(), fileRel: string = DEFAULT_FILE) {
    this.file = resolve(baseDir, fileRel)
  }

  private load(): TokenRecord[] {
    if (!existsSync(this.file)) return []
    try { return JSON.parse(readFileSync(this.file, "utf-8")) as TokenRecord[] } catch { return [] }
  }

  private save(records: TokenRecord[]): void {
    mkdirSync(dirname(this.file), { recursive: true })
    // Write then rename, so a reader in another process (the dashboard, the
    // daemon's push roster) never sees a half-written file.
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(records, null, 2) + "\n", "utf-8")
    renameSync(tmp, this.file)
  }

  /** Ids of the paired phones that are neither revoked nor expired. Unlike
   *  list(), throws when the file is there but can't be read or parsed,
   *  so a bad read is never taken for "no phones" (the push roster would
   *  then unsubscribe every one of them on the host, #711). */
  activePhoneIds(now = Date.now()): string[] {
    if (!existsSync(this.file)) return []
    const records = JSON.parse(readFileSync(this.file, "utf-8"))
    if (!Array.isArray(records)) throw new Error(`${this.file} is not a list of tokens`)
    return (records as TokenRecord[])
      .filter((r) => r?.scopes?.includes("app") && !r.revokedAt && !(r.expiresAt && Date.parse(r.expiresAt) < now))
      .map((r) => r.id)
  }

  /**
   * Mint a new token. Returns the full token string AND the record.
   * The full token is the only place the secret is ever exposed — the caller
   * must surface it to the operator immediately; after this call the store only
   * knows the hash.
   */
  create(input: {
    name: string
    scopes: string[]
    expiresInDays?: number
  }): { token: string; record: TokenRecord } {
    if (!input.name?.trim()) throw new Error("Token name is required.")
    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      throw new Error("At least one scope is required.")
    }
    for (const s of input.scopes) {
      if (!isValidScope(s)) throw new Error(`Invalid scope: ${s}`)
    }
    const body = randomBytes(32).toString("hex")
    const token = TOKEN_PREFIX + body
    const record: TokenRecord = {
      id: "tok_" + randomBytes(4).toString("hex"),
      name: input.name.trim(),
      prefix: TOKEN_PREFIX + body.slice(0, 4),
      hash: hashToken(token),
      scopes: [...input.scopes],
      createdAt: new Date().toISOString(),
      expiresAt: input.expiresInDays
        ? new Date(Date.now() + input.expiresInDays * 86400 * 1000).toISOString()
        : undefined,
    }
    const records = this.load()
    records.push(record)
    this.save(records)
    return { token, record }
  }

  list(): TokenRecord[] {
    return this.load()
  }

  revoke(id: string): TokenRecord | null {
    const records = this.load()
    const rec = records.find((r) => r.id === id)
    if (!rec) return null
    rec.revokedAt = new Date().toISOString()
    this.save(records)
    return rec
  }

  /** Add (`on`) or remove one scope on an existing token. Returns the
   *  updated record, or null when there is no token with this id. */
  setScope(id: string, scope: string, on: boolean): TokenRecord | null {
    if (!isValidScope(scope)) throw new Error(`Invalid scope: ${scope}`)
    const records = this.load()
    const rec = records.find((r) => r.id === id)
    if (!rec) return null
    const has = rec.scopes.includes(scope)
    if (on && !has) rec.scopes.push(scope)
    if (!on && has) rec.scopes = rec.scopes.filter((s) => s !== scope)
    if (on !== has) this.save(records)
    return rec
  }

  /** Records the app version a paired phone runs. Writes only when it
   *  changed, or once a day so `appVersionAt` shows it still says so. */
  setAppVersion(id: string, version: string, now = Date.now()): TokenRecord | null {
    const records = this.load()
    const rec = records.find((r) => r.id === id)
    if (!rec) return null
    const at = rec.appVersionAt ? Date.parse(rec.appVersionAt) : 0
    if (rec.appVersion === version && now - at < 86_400_000) return rec
    rec.appVersion = version
    rec.appVersionAt = new Date(now).toISOString()
    this.save(records)
    return rec
  }

  /** True when the token with this id exists and is neither revoked nor expired. */
  isActive(id: string): boolean {
    const rec = this.load().find((r) => r.id === id)
    return !!rec && !rec.revokedAt && !(rec.expiresAt && Date.parse(rec.expiresAt) < Date.now())
  }

  /**
   * Look up a token string. Returns the record on success, null on unknown /
   * revoked / expired. Updates lastUsedAt opportunistically (write-on-success).
   */
  verify(token: string): TokenRecord | null {
    if (!token || !token.startsWith(TOKEN_PREFIX)) return null
    const hash = hashToken(token)
    const records = this.load()
    const rec = records.find((r) => r.hash === hash)
    if (!rec) return null
    if (rec.revokedAt) return null
    if (rec.expiresAt && Date.parse(rec.expiresAt) < Date.now()) return null
    // Throttle lastUsedAt updates to at most once per minute to avoid disk churn.
    const now = Date.now()
    const last = rec.lastUsedAt ? Date.parse(rec.lastUsedAt) : 0
    if (now - last > 60_000) {
      rec.lastUsedAt = new Date(now).toISOString()
      try { this.save(records) } catch { /* best-effort */ }
    }
    return rec
  }
}

/**
 * Check whether a record has a given required scope. "agent:<id>" required
 * matches either itself or "agent:*". "dashboard:write" implicitly grants
 * "dashboard:read" for convenience.
 */
export function recordHasScope(record: TokenRecord, required: string): boolean {
  if (record.scopes.includes(required)) return true
  if (required.startsWith("agent:") && record.scopes.includes("agent:*")) return true
  if (required === "dashboard:read" && record.scopes.includes("dashboard:write")) return true
  return false
}

function isValidScope(s: string): boolean {
  return (
    s === "dashboard:read" ||
    s === "dashboard:write" ||
    s === "agent:*" ||
    /^agent:[a-z0-9][a-z0-9_-]*$/.test(s) ||
    s === "mesh:peer" ||
    s === "app" ||
    s === "app:live" ||
    s === "app:agents" ||
    s === "app:ideas" ||
    s === "wall:portfolio" ||
    /^member:[a-z0-9][a-z0-9_-]{0,39}$/.test(s) ||
    /^guest:g-[a-z0-9]+-[a-z0-9]+$/.test(s)
  )
}

export function hashToken(token: string): string {
  return "sha256:" + createHash("sha256").update(token).digest("hex")
}

/**
 * Extract a bearer token from the request headers. Falls back to the
 * `?token=` query param so EventSource (which can't set headers in most
 * browsers) can still authenticate.
 */
export function extractToken(req: { headers: Record<string, string | string[] | undefined>; url?: string }): string | null {
  const auth = req.headers["authorization"]
  const authHeader = Array.isArray(auth) ? auth[0] : auth
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim()
  }
  if (req.url) {
    try {
      const u = new URL(req.url, "http://localhost")
      const tok = u.searchParams.get("token")
      if (tok) return tok
    } catch { /* */ }
  }
  return null
}
