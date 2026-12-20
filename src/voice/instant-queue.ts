// Spoken screen commands, one at a time, in the order they were said (#3612).
//
// "Left. Left. Up." said fast is three presses that must land in that
// order: each runs once the one before it is done. "Cancel all" (and a
// correction, "no, scroll up") drops the ones still waiting; the one being
// done finishes, since a key half-sent cannot be taken back. "What's
// queued" reads the list.

export interface Queued { what: string; at: number }

/** What a dropped command resolves to: it was not done. */
export const DROPPED = "dropped: newer words came first"

export class InstantQueue {
  private tail: Promise<unknown> = Promise.resolve()
  private waiting: Array<Queued & { drop: () => void }> = []
  private doing: Queued | null = null

  constructor(private readonly now: () => number = Date.now) {}

  /** Runs `fn` after the commands before it; `{ dropped: true }` when it
   *  was dropped before its turn came. */
  run<T>(what: string, fn: () => Promise<T>): Promise<{ dropped: true } | { dropped: false; value: T }> {
    let dropped = false
    const item = { what, at: this.now(), drop: () => { dropped = true } }
    this.waiting.push(item)
    const go = async (): Promise<{ dropped: true } | { dropped: false; value: T }> => {
      this.waiting = this.waiting.filter((w) => w !== item)
      if (dropped) return { dropped: true }
      this.doing = item
      try { return { dropped: false, value: await fn() } } finally { this.doing = null }
    }
    const p = this.tail.then(go, go)
    this.tail = p.catch(() => {})
    return p
  }

  /** Drops every command still waiting; how many were dropped. */
  cancel(): string[] {
    const gone = this.waiting.splice(0)
    for (const w of gone) w.drop()
    return gone.map((w) => w.what)
  }

  /** The command being done, then the ones waiting, oldest first. */
  list(): { doing: Queued | null; waiting: Queued[] } {
    return { doing: this.doing ? { what: this.doing.what, at: this.doing.at } : null, waiting: this.waiting.map(({ what, at }) => ({ what, at })) }
  }

  /** Commands waiting or being done (the soak checks this goes back to 0). */
  get size(): number { return this.waiting.length + (this.doing ? 1 : 0) }
}

/** "What's queued" in a few words: what is being done and what waits,
 *  with the talk's handed-over work (`work`, short briefs) after them. */
export function queueLine(q: { doing: Queued | null; waiting: Queued[] }, work: string[] = []): string {
  const parts = [
    q.doing ? `doing ${q.doing.what}` : "",
    q.waiting.length ? `then ${q.waiting.map((w) => w.what).join(", ")}` : "",
    work.length ? `${work.length} job${work.length > 1 ? "s" : ""} running: ${work.map((w) => w.slice(0, 60)).join("; ")}` : "",
  ].filter(Boolean)
  if (!parts.length) return "Nothing queued."
  const s = parts.join(", ")
  return `${s[0].toUpperCase()}${s.slice(1)}.`
}
