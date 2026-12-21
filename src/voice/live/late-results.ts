// Late results of handed-over work in an Agent voice talk (#3346): one
// holding queue. A finished hand-over is held until a pause, then said
// after its bridge ("About the deploy:"). The next turns are told what is
// held, said or cut, by hand-over number, so a turn can answer from a held
// result and mark it told (`TOLD: <n>`). The queue is in memory: a daemon
// restart loses it (each result is already in the agent's Hub chat).

/** Starts the line a talk model writes to hand real work over (#2902). */
export const HANDOFF = "HANDOFF:"
/** Starts a line naming hand-overs this answer already gave (#3346). */
export const TOLD = "TOLD:"
/** Starts a line passed to handed-over work still running (#3572). */
export const TELL = "TELL:"
const MARKERS = [HANDOFF, TOLD, TELL]

/** Said before a result whose hand-over gave no usable bridge. */
export const BRIDGE_FALLBACK = "About what you asked earlier:"
const BRIDGE_MAX = 60
const BRIDGE_WORDS = { min: 2, max: 8 }

/**
 * The bridge the talk model wrote before `|` in `HANDOFF: About the deploy | …`,
 * as said ("About the deploy:"), or null when there is none or it does not
 * look like one: an uppercase first letter, 2 to 8 words, letters, digits,
 * spaces and ' ’ - only, at most 60 characters. So `ps | grep` in a brief
 * is never said as a bridge.
 */
export function bridgeOf(brief: string): string | null {
  const bar = brief.indexOf("|")
  if (bar < 0) return null
  const b = brief.slice(0, bar).trim().replace(/:$/, "")
  const words = b.split(/\s+/).filter(Boolean).length
  if (!b || b.length > BRIDGE_MAX || words < BRIDGE_WORDS.min || words > BRIDGE_WORDS.max) return null
  if (!/^\p{Lu}/u.test(b) || !/^[\p{L}\p{N} '’-]+$/u.test(b)) return null
  return `${b}:`
}

/** The answer's hidden tail after its first marker, read line by line in
 *  any order: the brief (with the lines that follow it), the told numbers
 *  and the message for the running work. */
export function parseTail(tail: string): { brief: string; told: number[]; tell: string } {
  const brief: string[] = []
  const told: number[] = []
  const tell: string[] = []
  let inBrief = false
  for (const line of tail.split("\n")) {
    const l = line.trim()
    if (l.startsWith(HANDOFF)) { inBrief = true; brief.push(l.slice(HANDOFF.length)); continue }
    if (l.startsWith(TELL)) { inBrief = false; tell.push(l.slice(TELL.length).trim()); continue }
    if (l.startsWith(TOLD)) {
      inBrief = false
      for (const m of l.slice(TOLD.length).matchAll(/\d+/g)) told.push(Number(m[0]))
      continue
    }
    if (inBrief) brief.push(line)
  }
  return { brief: brief.join("\n").trim(), told, tell: tell.filter(Boolean).join(" ") }
}

/**
 * Splits a talk model's streamed answer into what is said and its hidden
 * tail: everything after the first `HANDOFF:`, `TOLD:` or `TELL:` is never said.
 * Text that may be the start of a marker is held back until the next
 * piece shows it is not.
 */
export class HandoffTap {
  private held = ""
  private tail: string | null = null

  /** One piece of the answer in; the part to say out. */
  push(delta: string): string {
    if (this.tail !== null) { this.tail += delta; return "" }
    const s = this.held + delta
    const at = MARKERS.map((m) => s.indexOf(m)).filter((i) => i >= 0)
    if (at.length) {
      const i = Math.min(...at)
      this.tail = s.slice(i)
      this.held = ""
      return s.slice(0, i)
    }
    let keep = 0
    for (let k = Math.min(Math.max(...MARKERS.map((m) => m.length)) - 1, s.length); k > 0 && !keep; k--) {
      if (MARKERS.some((m) => m.startsWith(s.slice(-k)))) keep = k
    }
    this.held = s.slice(s.length - keep)
    return s.slice(0, s.length - keep)
  }

  /** The end of the answer: what was held back, to say. */
  flush(): string {
    const h = this.held
    this.held = ""
    return h
  }

  /** The work to hand over, as the talk model wrote it; "" when there is none. */
  get work(): string { return this.tail === null ? "" : parseTail(this.tail).brief }

  /** Hand-over numbers this answer said it gave. */
  get told(): number[] { return this.tail === null ? [] : parseTail(this.tail).told }

  /** The message for the running work (#3572); "" when there is none. */
  get tell(): string { return this.tail === null ? "" : parseTail(this.tail).tell }
}

export interface LateResult {
  /** The hand-over's number: the turn that handed it over. */
  n: number
  agent: string
  /** Said first, as "About the deploy:". */
  bridge: string
  text: string
  /** held: waiting for a pause; saying; said; cut: partly said. */
  state: "held" | "saying" | "said" | "cut"
  at: number
  /** What was heard of it, when cut. */
  heard?: string
}

/** Longest result told to a turn in its note. */
const NOTE_MAX = 1_500

/** The one store of late results in a talk (#3346). */
export class LateResults {
  private all: LateResult[] = []

  add(r: Omit<LateResult, "state">): void { this.all.push({ ...r, state: "held" }) }

  /** The oldest result waiting for a pause, of agents still in the talk. */
  next(inTalk: (agent: string) => boolean): LateResult | undefined {
    return this.all.find((r) => r.state === "held" && inTalk(r.agent))
  }

  get waiting(): boolean { return this.all.some((r) => r.state === "held") }

  /** A result cut before any of it was heard: back to the front, held again. */
  putBack(r: LateResult): void {
    // Taken already (its guest left): not put back.
    if (!this.all.includes(r)) return
    r.state = "held"
    this.all = [r, ...this.all.filter((x) => x !== r)]
  }

  /** A turn's answer gave held result `n` (`TOLD: n`): not said again. */
  told(n: number, agent: string): LateResult | undefined {
    const r = this.all.find((x) => x.n === n && x.agent === agent && x.state === "held")
    if (r) this.all = this.all.filter((x) => x !== r)
    return r
  }

  /** The notes for `agent`'s next turn. Said and cut results are told
   *  once and leave the store; held ones stay until said. */
  notes(agent: string): string[] {
    const mine = this.all.filter((r) => r.agent === agent && r.state !== "saying")
    this.all = this.all.filter((r) => r.agent !== agent || r.state === "held" || r.state === "saying")
    return mine.map((r) => {
      const text = r.text.slice(0, NOTE_MAX)
      if (r.state === "said") return `[Hand-over ${r.n} is done; the person was told its answer: ${text}]`
      if (r.state === "cut") return `[Hand-over ${r.n} is done; its answer was cut off after "${r.heard ?? ""}". Do not repeat it unless asked; the whole answer is in the chat: ${text}]`
      return `[Hand-over ${r.n} finished, not said yet: answer the person first; it will be said after. Its answer: ${text}. If your answer gives it, end with a line "${TOLD} ${r.n}".]`
    })
  }

  /** Results of `agent` (all when absent) not heard in full, taken out:
   *  the talk ended or the guest left. */
  takeUnheard(agent?: string): LateResult[] {
    const out = this.all.filter((r) => (agent === undefined || r.agent === agent) && r.state !== "said")
    this.all = this.all.filter((r) => !out.includes(r))
    return out
  }
}
