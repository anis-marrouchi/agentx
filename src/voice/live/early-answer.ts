// --- An answer prepared at the first pause (#3894) ---
//
// Agent voice asks the agent only when the turn ends, 2 s of silence after
// the last word by default, though the words are written down at the first
// pause. With voice.live.earlyAnswer on, an answer to those words is prepared
// in that wait. The talk (claude-voice.ts) says it only if the turn ends on
// the same words; when the person goes on, it is dropped unheard.
//
// The answer comes from a one-shot model process of its own, never from the
// agent's chat: it has no tools, cannot hand work over and saves no session,
// so a dropped one leaves nothing behind. It knows the persona and this
// talk's lines only, and answers PASS when that is not enough: the agent
// then takes the turn as usual.

import { CliLineModel, type LineModel, type LineModelOpts, type TalkEffort, type TurnUsage } from "../talk-model"

/** Lines of the talk an early answer is told. */
const TALK_LINES = 20
/** A one-shot model that says when a stopped turn has ended. */
export type EarlyModel = LineModel & { settled(): Promise<void> }

/** Longest wait for a stopped answer's own end, before its process goes. */
const SETTLE_MS = 2_000

const RULES = [
  "You are speaking aloud in a live voice talk with the person you work for. Your answer is said by a text to speech engine: one to three short spoken sentences, in the person's language, with no markdown, lists, links, paths or ids.",
  "You have no tools, no memory and no access to anything outside this message. You can only talk.",
  "Answer only when general knowledge or the lines of this talk are enough for a sure and full answer: a common fact, an explanation, a word's meaning, simple arithmetic, a greeting, something already said in this talk.",
  "In every other case your whole reply is the one word PASS, and nothing before or after it. That includes: anything to do (open, send, write, change, look up, check, remind, run); anything about the person's own work, projects, files, messages, people, calendar, screen or computer; an earlier talk; what you or other agents did or are doing; anything current, such as the time, the date, the weather, news, prices or a status; a reply to a question you asked; words that are unclear, cut off or not meant for you; and any doubt.",
  "Never say that you did, will do or are checking something. Reply PASS instead.",
].join("\n")

/** The model says the agent has to take this one. */
export const passes = (sentence: string): boolean => /\bPASS\b/.test(sentence)

/** What an early answer is told: the talk so far, then the words. */
export function earlyMessage(lines: ReadonlyArray<{ name: string; text: string }>, words: string): string {
  const said = lines.slice(-TALK_LINES).map((l) => `${l.name}: ${l.text}`)
  return `${said.length ? `The talk so far ("You" is the person):\n${said.join("\n")}\n\n` : ""}The person says now:\n${words}`
}

export interface EarlyRun {
  text: AsyncIterator<string>
  /** What it cost, once it ended or was stopped; undefined: stopped before the model said. */
  usage: Promise<TurnUsage | undefined>
}

export interface EarlyAnswers {
  start(lines: ReadonlyArray<{ name: string; text: string }>, words: string, signal: AbortSignal): EarlyRun
  /** The talk ended: the waiting process goes. */
  close(): void
}

/** Early answers of one talk. A process waits ready, so an answer does not
 *  pay for its start; each is used once and closed. */
export function earlyAnswers(o: { persona: string; style?: string; model: string; effort: TalkEffort; log: (line: string) => void },
  make: (opts: LineModelOpts) => EarlyModel = (opts) => new CliLineModel(opts)): EarlyAnswers {
  const system = [o.persona, ...(o.style ? [`Your speaking manner: ${o.style}.`] : []), RULES].join("\n\n")
  const fresh = (): EarlyModel => make({ system, model: o.model, effort: o.effort, log: o.log })
  let ready: EarlyModel | null = fresh()
  let closed = false
  return {
    start(lines, words, signal) {
      const model = ready ?? fresh()
      ready = closed ? null : fresh()
      const text = model.reply(earlyMessage(lines, words), signal)[Symbol.asyncIterator]()
      const usage = Promise.race([model.settled(), new Promise<void>((r) => { setTimeout(r, SETTLE_MS).unref?.() })])
      return { text, usage: usage.then(() => { model.close(); return model.lastUsage }) }
    },
    close() {
      closed = true
      ready?.close()
      ready = null
    },
  }
}

/** One early answer, from the pause until it is said or dropped. */
export class EarlyAnswer {
  readonly ac = new AbortController()
  readonly run: EarlyRun
  /** Settled: used or dropped, and logged. */
  over = false
  /** Some of it was heard. */
  heard = false

  constructor(answers: EarlyAnswers, lines: ReadonlyArray<{ name: string; text: string }>, readonly words: string) {
    this.run = answers.start(lines, words, this.ac.signal)
  }

  /** The next piece of its text; "late" when none comes within `ms`. */
  async next(ms: number): Promise<IteratorResult<string> | "late"> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([this.run.text.next(), new Promise<"late">((r) => { timer = setTimeout(() => r("late"), ms) })])
    } finally { clearTimeout(timer) }
  }
}

/** What early answers did in one talk, for its log. */
export class EarlyCount {
  private used = { n: 0, tokens: 0 }
  private dropped = { n: 0, tokens: 0 }
  private unknown = 0
  private open: Promise<void>[] = []

  /** Counts one and gives its log line once its tokens are known. */
  add(used: boolean, why: string, usage: EarlyRun["usage"], log: (line: string) => void): void {
    const c = used ? this.used : this.dropped
    c.n++
    this.open.push(usage.catch(() => undefined).then((u) => {
      const read = u ? u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens : 0
      if (read) c.tokens += read + u!.outputTokens
      else this.unknown++
      log(`early answer ${used ? "used" : "dropped"}${why ? ` (${why})` : ""}: ${read ? `${read} tokens read, ${u!.outputTokens} written` : "tokens not reported"}`)
    }))
  }

  /** The talk's totals; "" when it prepared none. */
  async total(): Promise<string> {
    await Promise.all(this.open)
    if (!this.open.length) return ""
    return `early answers: ${this.used.n} used (${this.used.tokens} tokens), ${this.dropped.n} dropped (${this.dropped.tokens} extra tokens)`
      + (this.unknown ? `, ${this.unknown} stopped before their tokens were reported` : "")
  }
}
