import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs"
import { resolve } from "path"
import { approvalsDir } from "./cards"

// --- Inbox view state: "later" and the digest date ---
//
// Not a decision store. Every decision stays with its source (the card
// file, the schedule in agentx.json, the memory fact, the wiki proposal).
// This file only remembers which inbox items the operator put off until
// when, the last day a digest went out, which cards the Mac popup has
// already shown, and which ones the operator asked to see again.

export interface InboxState {
  /** Inbox key → ISO time it comes back. */
  snoozed: Record<string, string>
  /** Local date (YYYY-MM-DD) of the last digest sent. */
  lastDigest?: string
  /** Inbox key → ISO time the Mac popup showed it. Shown once, not every minute. */
  popped?: Record<string, string>
  /** ISO time of the last check-in: every card waiting then may show again. */
  passAt?: string
  /** Inbox keys the operator asked to see again in the Mac popup. */
  wanted?: string[]
  /** Passed one-time schedules whose agent was told (#3275): inbox key →
   *  the request time it was told about, so a new request is told again. */
  passedTold?: Record<string, string>
}

function stateFile(root: string): string {
  return resolve(approvalsDir(root), "_state.json")
}

export function readInboxState(root: string): InboxState {
  try {
    const raw = JSON.parse(readFileSync(stateFile(root), "utf-8"))
    return {
      snoozed: raw && typeof raw.snoozed === "object" && raw.snoozed ? raw.snoozed : {},
      ...(typeof raw?.lastDigest === "string" ? { lastDigest: raw.lastDigest } : {}),
      ...(raw?.popped && typeof raw.popped === "object" ? { popped: raw.popped } : {}),
      ...(typeof raw?.passAt === "string" ? { passAt: raw.passAt } : {}),
      ...(Array.isArray(raw?.wanted) ? { wanted: raw.wanted.filter((k: unknown) => typeof k === "string") } : {}),
      ...(raw?.passedTold && typeof raw.passedTold === "object" ? { passedTold: raw.passedTold } : {}),
    }
  } catch {
    return { snoozed: {} }
  }
}

export function writeInboxState(root: string, state: InboxState): void {
  mkdirSync(approvalsDir(root), { recursive: true })
  const path = stateFile(root)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n")
  renameSync(tmp, path)
}

/** Put an item off until `until`. Drops snoozes that have run out. */
export function snooze(root: string, key: string, until: Date, now: number = Date.now()): void {
  const state = readInboxState(root)
  const snoozed: Record<string, string> = {}
  for (const [k, v] of Object.entries(state.snoozed)) if (Date.parse(v) > now) snoozed[k] = v
  snoozed[key] = until.toISOString()
  writeInboxState(root, { ...state, snoozed })
}

export function recordDigest(root: string, localDate: string): void {
  writeInboxState(root, { ...readInboxState(root), lastDigest: localDate })
}

/** Record that the popup showed `key`. Forgets keys no longer waiting,
 *  so the file stays as small as the inbox. */
export function recordPopped(root: string, key: string, waiting: string[], now: number = Date.now()): void {
  const state = readInboxState(root)
  const keep = new Set(waiting)
  const popped: Record<string, string> = {}
  for (const [k, v] of Object.entries(state.popped ?? {})) if (keep.has(k)) popped[k] = v
  popped[key] = new Date(now).toISOString()
  const wanted = (state.wanted ?? []).filter((k) => k !== key && keep.has(k))
  writeInboxState(root, { ...state, popped, wanted })
}

/** The operator asked for `key` in the popup again: it shows on the next
 *  minute, even if it was shown, put off, or is more than a day old. */
export function recordWanted(root: string, key: string): void {
  const state = readInboxState(root)
  writeInboxState(root, { ...state, wanted: [...(state.wanted ?? []).filter((k) => k !== key), key] })
}

/** A check-in: every waiting card may show once more, whatever its age. */
export function recordPass(root: string, now: number = Date.now()): void {
  writeInboxState(root, { ...readInboxState(root), popped: {}, passAt: new Date(now).toISOString() })
}
