// Late results of handed-over work in an Agent voice talk (#3346): one
// holding queue. A finished hand-over is held until a pause, then said
// after its bridge ("About the deploy:"). The next turns are told what is
// held, said or cut, by hand-over number, so a turn can answer from a held
// result and mark it told (`TOLD: <n>`). The queue is in memory: a daemon
// restart loses it (each result is already in the agent's Hub chat).
// PR 2: held results go out together at one pause, each after its own
// bridge; a newer hand-over can replace an older one (`REPLACES: <n>`), the
// person can cancel one (`CANCELS: <n>`), and work that must not wait says
// so on its first line (`URGENT: <why>`).

import type { Drawing } from "@/agents/visual-answers"

/** Starts the line a talk model writes to hand real work over (#2902). */
export const HANDOFF = "HANDOFF:"
/** Starts a line naming hand-overs this answer already gave (#3346). */
export const TOLD = "TOLD:"
/** Starts a line naming the hand-over the new one replaces (#3346). */
export const REPLACES = "REPLACES:"
/** Starts a line naming hand-overs the person no longer wants (#3346). */
export const CANCELS = "CANCELS:"
/** Starts a line passed to handed-over work still running (#3572). */
export const TELL = "TELL:"
/** Starts the line a talk model says after its hidden lines, when it wrote
 *  the hand-over first, so the work starts before the lead-in is spoken (#3623). */
export const SAY = "SAY:"
const MARKERS = [HANDOFF, TOLD, REPLACES, CANCELS, TELL, SAY]
/** Starts the first line of a work answer that must not wait for a pause. */
export const URGENT = "URGENT:"

/** What a Claude talk's work run is told about urgent answers (#3346). */
export const WORK_URGENT_RULE = `Your answer is said in a live voice talk at the next pause. Only when waiting for that pause would cause harm, or the person must say yes before a deadline, start your answer with one line "${URGENT} <why, in a few words>": it is then said at once, after the sentence being said. Never for news that can wait.`

/** A work answer's first line `URGENT: <why>`, taken off: the reason and the rest. */
export function urgentOf(answer: string): { why: string | null; text: string } {
  const t = answer.trimStart()
  if (!t.startsWith(URGENT)) return { why: null, text: answer }
  const nl = t.indexOf("\n")
  const why = (nl < 0 ? t : t.slice(0, nl)).slice(URGENT.length).trim()
  const rest = nl < 0 ? "" : t.slice(nl + 1).trim()
  // Only the marker line: its reason is the answer.
  return { why: why || "no reason given", text: rest || why }
}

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

export interface Tail {
  brief: string
  told: number[]
  replaces: number[]
  cancels: number[]
  /** The message for the running work (#3572). */
  tell: string
}

/** The answer's hidden tail after its first marker, read line by line in
 *  any order: the brief (with the lines that follow it), the numbers of
 *  each number line and the message for the running work. A number line
 *  with no number is ignored. */
export function parseTail(tail: string): Tail {
  const brief: string[] = []
  const out: Tail = { brief: "", told: [], replaces: [], cancels: [], tell: "" }
  const tell: string[] = []
  const lists: Array<[string, number[]]> = [[TOLD, out.told], [REPLACES, out.replaces], [CANCELS, out.cancels]]
  let inBrief = false
  for (const line of tail.split("\n")) {
    const l = line.trim()
    if (l.startsWith(HANDOFF)) { inBrief = true; brief.push(l.slice(HANDOFF.length)); continue }
    if (l.startsWith(SAY)) { inBrief = false; continue }
    if (l.startsWith(TELL)) { inBrief = false; tell.push(l.slice(TELL.length).trim()); continue }
    const list = lists.find(([m]) => l.startsWith(m))
    if (list) {
      inBrief = false
      for (const m of l.slice(list[0].length).matchAll(/\d+/g)) list[1].push(Number(m[0]))
      continue
    }
    if (inBrief) brief.push(line)
  }
  out.brief = brief.join("\n").trim()
  out.tell = tell.filter(Boolean).join(" ")
  return out
}

/**
 * Splits a talk model's streamed answer into what is said and its hidden
 * tail: everything after the first marker (`HANDOFF:`, `TOLD:`,
 * `REPLACES:`, `CANCELS:`, `TELL:`) is never said.
 * Text that may be the start of a marker is held back until the next
 * piece shows it is not.
 */
export class HandoffTap {
  private held = ""
  private tail: string | null = null
  /** How much of the `SAY:` text was given out already. */
  private saidLen = 0

  /** The spoken text a `SAY:` line in the tail holds so far: after the
   *  marker up to the next marker, less a possible start of one. */
  private sayText(final = false): string {
    const t = this.tail ?? ""
    const m = /(^|\n)[ \t]*SAY:/.exec(t)
    if (!m) return ""
    const rest = t.slice(m.index + m[0].length).replace(/^[ \t]+/, "")
    const at = MARKERS.map((k) => rest.indexOf(k)).filter((i) => i >= 0)
    if (at.length) return rest.slice(0, Math.min(...at))
    if (final) return rest
    let keep = 0
    for (let k = Math.min(Math.max(...MARKERS.map((x) => x.length)) - 1, rest.length); k > 0 && !keep; k--) {
      if (MARKERS.some((x) => x.startsWith(rest.slice(-k)))) keep = k
    }
    return rest.slice(0, rest.length - keep)
  }

  /** The hidden lines are all in: the brief is whole before the lead-in is said. */
  get briefDone(): boolean { return this.tail !== null && /(^|\n)[ \t]*SAY:/.test(this.tail) }

  /** One piece of the answer in; the part to say out. */
  push(delta: string): string {
    if (this.tail !== null) {
      this.tail += delta
      const said = this.sayText()
      const out = said.slice(this.saidLen)
      this.saidLen = said.length
      return out
    }
    const s = this.held + delta
    const at = MARKERS.map((m) => s.indexOf(m)).filter((i) => i >= 0)
    if (at.length) {
      const i = Math.min(...at)
      this.tail = s.slice(i)
      this.held = ""
      const said = this.sayText()
      this.saidLen = said.length
      return s.slice(0, i) + said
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
    if (this.tail !== null) {
      const said = this.sayText(true)
      const out = said.slice(this.saidLen)
      this.saidLen = said.length
      return out
    }
    const h = this.held
    this.held = ""
    return h
  }

  /** The work to hand over, as the talk model wrote it; "" when there is none. */
  get work(): string { return this.tail === null ? "" : parseTail(this.tail).brief }

  /** Hand-over numbers this answer said it gave. */
  get told(): number[] { return this.tail === null ? [] : parseTail(this.tail).told }

  /** Hand-overs the work of this answer replaces. */
  get replaces(): number[] { return this.tail === null ? [] : parseTail(this.tail).replaces }

  /** Hand-overs the person no longer wants. */
  get cancels(): number[] { return this.tail === null ? [] : parseTail(this.tail).cancels }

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
  /** Shown while it is said (#3967). */
  draw?: Drawing[]
  /** held: waiting for a pause; saying; said; cut: partly said. */
  state: "held" | "saying" | "said" | "cut"
  at: number
  /** What was heard of it, when cut. */
  heard?: string
  /** Why it is said at once, not at a pause (`URGENT:` from the work). */
  urgent?: string
}

/** Longest result told to a turn in its note. */
const NOTE_MAX = 1_500

const key = (n: number, agent: string): string => `${agent}:${n}`

/** The one store of late results in a talk (#3346). */
export class LateResults {
  private all: LateResult[] = []
  /** Results dropped before they landed: not held when they do. */
  private gone = new Set<string>()
  /** Results parked while the hand-over replacing them runs: by the replacing one's number. */
  private parked = new Map<string, number>()

  /** A landed result, held; or null when it was dropped before it landed. */
  add(r: Omit<LateResult, "state">): LateResult | null {
    if (this.gone.delete(key(r.n, r.agent))) return null
    const held: LateResult = { ...r, state: "held" }
    this.all.push(held)
    return held
  }

  /** The oldest result waiting for a pause, of agents still in the talk;
   *  an urgent one first. Parked ones wait for their replacement. */
  next(inTalk: (agent: string) => boolean): LateResult | undefined {
    const ready = this.all.filter((r) => r.state === "held" && inTalk(r.agent) && !this.parked.has(key(r.n, r.agent)))
    return ready.find((r) => r.urgent) ?? ready[0]
  }

  get waiting(): boolean { return this.all.some((r) => r.state === "held" && !this.parked.has(key(r.n, r.agent))) }

  /** Whether `agent`'s result `n` is held, not said yet. */
  waitingFor(n: number, agent: string): boolean {
    return this.all.some((x) => x.n === n && x.agent === agent && x.state === "held")
  }

  /** Hand-over `by` replaces `old` (`REPLACES: old`), held or still
   *  running: `old` is not said while `by` runs. */
  replace(old: number, by: number, agent: string): void {
    this.parked.set(key(old, agent), by)
  }

  /** Hand-over `by` ended: the results it replaces are dropped when it
   *  gave an answer, said after all when it failed. The numbers dropped. */
  replaced(by: number, agent: string, ok: boolean): number[] {
    const out: number[] = []
    for (const [k, v] of this.parked) {
      if (v !== by || !k.startsWith(`${agent}:`)) continue
      this.parked.delete(k)
      const n = Number(k.slice(agent.length + 1))
      if (ok) { this.drop(n, agent); out.push(n) }
    }
    return out
  }

  /** Not said, now or when it lands (`CANCELS: n`, or replaced): it stays
   *  in the chat. "held" when it had landed, "running" when not yet. */
  drop(n: number, agent: string): "held" | "running" | null {
    this.parked.delete(key(n, agent))
    const r = this.all.find((x) => x.n === n && x.agent === agent)
    if (r) {
      if (r.state !== "held") return null
      this.all = this.all.filter((x) => x !== r)
      return "held"
    }
    this.gone.add(key(n, agent))
    return "running"
  }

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
    // Parked ones are not told: they are about to be dropped or said.
    const mine = this.all.filter((r) => r.agent === agent && r.state !== "saying" && !this.parked.has(key(r.n, r.agent)))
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
