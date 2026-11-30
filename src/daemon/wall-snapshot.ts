// The Wall list, kept ready (#2101 R21).
//
// Building this node's Wall reads the requests, their runs, the runs that
// overlapped them, the failures and the goals: on a busy node that was
// 7 to 11 seconds of reads on every Hub load and every 30 s refresh, and
// the dashboard answered nothing else meanwhile. Now a read gets the last
// list built at once, and a list older than `freshMs` is built again in
// the background for the next read. Only the first read after a start
// (or of a `days` never asked before) waits for a build.

export interface Snapshot<T> {
  value: T
  /** When its build started (ms). */
  builtAt: number
}

export interface SnapshotCacheOptions {
  /** How long a list counts as fresh: past it, a read starts a new build. */
  freshMs: number
  now?: () => number
  /** Told when a build fails. */
  onError?: (key: string, error: unknown) => void
}

export class SnapshotCache<T> {
  private readonly last = new Map<string, Snapshot<T>>()
  private readonly building = new Map<string, Promise<Snapshot<T>>>()
  private readonly now: () => number

  constructor(private readonly opts: SnapshotCacheOptions) {
    this.now = opts.now ?? Date.now
  }

  /** The last list for `key`, at once when there is one; a new build is
   *  started when it is older than freshMs. With none yet, waits for the
   *  build. One build per key at a time. */
  async get(key: string, build: () => Promise<T>): Promise<Snapshot<T>> {
    const have = this.last.get(key)
    if (have && this.now() - have.builtAt < this.opts.freshMs) return have
    const next = this.rebuild(key, build)
    return have ?? next
  }

  /** Starts a build for `key` unless one is running; the same promise
   *  for every caller meanwhile. A failed build keeps the last list. */
  rebuild(key: string, build: () => Promise<T>): Promise<Snapshot<T>> {
    const running = this.building.get(key)
    if (running) return running
    const builtAt = this.now()
    const p = build()
      .then((value) => {
        const snap = { value, builtAt }
        this.last.set(key, snap)
        return snap
      })
      .finally(() => this.building.delete(key))
    this.building.set(key, p)
    // A background build nobody waits for must not crash the process; say
    // that it failed, the last list stays.
    p.catch((e) => this.opts.onError?.(key, e))
    return p
  }

  /** Forgets every list (tests, a config change). */
  clear(): void {
    this.last.clear()
  }
}
