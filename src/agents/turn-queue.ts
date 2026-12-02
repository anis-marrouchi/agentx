/** Turns on one key run one at a time, in arrival order (#2934). A second
 *  message on a chat whose turn is still running waits for it instead of
 *  failing with "Conversation already running". */
export class TurnQueue {
  private tails = new Map<string, Promise<void>>()

  /** Resolves when every earlier turn on `key` has left; returns `leave`,
   *  which must be called once this turn is over. Rejects with "task
   *  cancelled by operator" when `signal` aborts while waiting. */
  async enter(key: string, signal?: AbortSignal): Promise<() => void> {
    const prior = this.tails.get(key) ?? Promise.resolve()
    let leave!: () => void
    const mine = new Promise<void>((resolve) => { leave = resolve })
    const tail = prior.then(() => mine)
    this.tails.set(key, tail)
    void tail.then(() => { if (this.tails.get(key) === tail) this.tails.delete(key) })
    try {
      await untilAborted(prior, signal)
    } catch (error) {
      leave()
      throw error
    }
    return leave
  }
}

function untilAborted(wait: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return wait
  if (signal.aborted) return Promise.reject(new Error("task cancelled by operator"))
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(new Error("task cancelled by operator"))
    signal.addEventListener("abort", abort, { once: true })
    wait.then(() => { signal.removeEventListener("abort", abort); resolve() })
  })
}
