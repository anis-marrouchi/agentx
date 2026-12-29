// --- Machine alerts: a slot of their own, one line per shortage (#3901) ---
//
// An alert about this machine (a sensor's incident, the watchdog, the disk
// watch) used to share its agent's slots with project and voice runs, so a
// disk alert could wait hours behind the run that filled the disk. It now
// has one slot of its own per agent (registry.ts slotFull). While one waits
// for it, the same shortage reported again updates the waiting one instead
// of adding a run.

export interface MachineAlert {
  /** The shortage it reports (alertKeyOf): two alerts with one key are the
   *  same shortage. */
  key: string
  /** Who reports it. A newer text from the same reporter replaces its
   *  older one; another reporter's text is kept beside it. */
  from: string
  /** Another alert's run covers this one: called when that run starts. */
  onCovered?: () => void
  /** Its place in the line, set by AlertLines. */
  place?: AlertPlace
}

interface AlertPlace {
  /** Goes past the machine's memory and session limits (a sensor's wake). */
  live: boolean
  /** What it reported first. */
  from: string
  text: string
  /** Texts that came while it waited, one per reporter, oldest first. */
  newer: Map<string, string>
  covers: Array<() => void>
  started: boolean
  /** Its caller left before it started, so it never ran. */
  gone: boolean
  /** An alert that may start sooner took it over. */
  takenBy?: AlertPlace
  done: Promise<unknown>
}

interface AlertTask {
  agentId: string
  message: string
  machineAlert?: MachineAlert
  extraSlot?: boolean
  callerSignal?: AbortSignal
}

const KEY = /^[a-z0-9][a-z0-9._-]{0,39}$/

/** The shortage's name, or undefined when it is not one: letters, digits,
 *  ".", "_" or "-", up to 40. A sensor's event and a script's plain word
 *  name the same shortage: "machine.disk_low" and "disk" are both "disk". */
export function alertKeyOf(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined
  const s = v.trim().toLowerCase()
  if (!KEY.test(s)) return undefined
  return /^machine\.(disk|memory|swap)_(?:low|high)$/.exec(s)?.[1] ?? s
}

/** The alerts that wait to start, per agent and shortage. */
export class AlertLines {
  private lines = new Map<string, AlertPlace[]>()
  constructor(private log: (msg: string) => void) {}

  /** Runs `start` for this alert, or, when the same shortage already waits,
   *  gives it the new text and answers with its run. An alert that is only
   *  joined to one that may start as soon as itself. One that may start
   *  sooner takes the waiting one over instead. */
  async run<R>(task: AlertTask, start: () => Promise<R>): Promise<R> {
    const alert = task.machineAlert!
    const live = !!task.extraSlot
    const id = `${task.agentId}\u0000${alert.key}`
    const line = this.lines.get(id) ?? []
    const ahead = line.find((p) => p.live || !live)
    if (ahead) {
      addText(ahead, alert.from, task.message)
      if (alert.onCovered) ahead.covers.push(alert.onCovered)
      this.log(`[${task.agentId}] alert "${alert.key}" from ${alert.from}: one already waits, updated with the new text`)
      const answer = await ahead.done as R
      return ahead.gone && !task.callerSignal?.aborted ? this.run(task, start) : answer
    }
    const mine: AlertPlace = { live, from: alert.from, text: task.message, newer: new Map(), covers: [], started: false, gone: false, done: Promise.resolve() }
    for (const p of line) {
      addText(mine, p.from, p.text)
      for (const [from, text] of p.newer) addText(mine, from, text)
      mine.covers.push(...p.covers)
      p.takenBy = mine
    }
    alert.place = mine
    this.lines.set(id, [mine])
    const ran = (async () => {
      try {
        const answer = await start()
        if (mine.takenBy && !mine.started) return await mine.takenBy.done as R
        mine.gone = !mine.started && !!task.callerSignal?.aborted
        return answer
      } finally {
        this.leave(id, mine)
      }
    })()
    mine.done = ran
    return ran
  }

  /** The alert has its slot and starts now: its message, with the texts
   *  that came while it waited. A later repeat starts a new line. */
  begin(task: AlertTask): string {
    const place = task.machineAlert?.place
    if (!place) return task.message
    place.started = true
    this.leave(`${task.agentId}\u0000${task.machineAlert!.key}`, place)
    for (const covered of place.covers.splice(0)) {
      try { covered() } catch (e) { this.log(`[${task.agentId}] alert start notice failed: ${(e as Error).message}`) }
    }
    const newer = [...place.newer].map(([from, text]) => `From ${from}:\n${text}`)
    place.newer.clear()
    return newer.length ? `${task.message}\n\n[Reported again while this waited to start. Newest:]\n${newer.join("\n\n")}` : task.message
  }

  private leave(id: string, place: AlertPlace): void {
    const left = (this.lines.get(id) ?? []).filter((p) => p !== place)
    if (left.length) this.lines.set(id, left)
    else this.lines.delete(id)
  }
}

function addText(p: AlertPlace, from: string, text: string): void {
  p.newer.delete(from)
  p.newer.set(from, text)
}
