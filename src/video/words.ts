import { buildIndex, score, tokenize } from "@/memory/bm25"

// --- What is said in a prepared video, and where (#4007) ---
//
// whisper.cpp gives one entry per word with its time. Sentences are what a
// person and an agent talk about, so the words are joined into sentences, and
// a question is looked up in those.

export interface Word { from: number; to: number; text: string }
export type Sentence = Word

/** A sentence ends at its full stop, at a silence, or when it is this long. */
const SILENCE_S = 1.5
const SENTENCE_WORDS_MAX = 32
const READ_S = 2
const SENTENCE_END = /[.!?؟。]["'”»)]*$/u
/** Sounds whisper names instead of words: [Silence], (music), *laughs*, ♪. */
const SOUND = /^(\[.*\]|\(.*\)|\*.*\*|[♪\s.]+)$/u

const seconds = (ms: unknown): number => Math.round(Number(ms) / 10) / 100

/** The words in whisper-cli's JSON (`-ml 1 -sow -oj`), in order, in seconds. */
export function wordsOf(json: unknown): Word[] {
  const list = (json as { transcription?: unknown })?.transcription
  if (!Array.isArray(list)) throw new Error("the transcript could not be read")
  let sound = false // "[ Silence ]" comes as three words
  return list
    .map((w: any): Word => ({ from: seconds(w?.offsets?.from), to: seconds(w?.offsets?.to), text: String(w?.text ?? "").trim() }))
    .filter((w) => {
      const inside = sound || w.text.startsWith("[")
      sound = inside && !w.text.endsWith("]")
      return !inside
    })
    .filter((w) => w.text && !SOUND.test(w.text) && Number.isFinite(w.from) && w.to >= w.from)
}

export function sentencesOf(words: Word[]): Sentence[] {
  const out: Sentence[] = []
  let now: Word[] = []
  const close = () => {
    if (now.length) out.push({ from: now[0].from, to: now[now.length - 1].to, text: now.map((w) => w.text).join(" ") })
    now = []
  }
  for (const w of words) {
    if (now.length && w.from - now[now.length - 1].to > SILENCE_S) close()
    now.push(w)
    if (SENTENCE_END.test(w.text) || now.length >= SENTENCE_WORDS_MAX) close()
  }
  close()
  // whisper gives some sentences no length: each can be read for a moment, up to the next one
  return out.map((s, i) => ({ ...s, to: Math.max(s.to, Math.min(s.from + READ_S, out[i + 1]?.from ?? Infinity)) }))
}

export interface Found { from: number; to: number; text: string }

/** A place counts when at least this share of the words asked for is said there. */
const SHARE_MIN = 0.5

/** The places where a question's words are said, best first. None when it is not said: the caller says so and does not guess. */
export function findIn(sentences: Sentence[], question: string, most = 3): Found[] {
  const asked = [...new Set(tokenize(question))]
  if (!asked.length || !sentences.length) return []
  // one sentence rarely holds the whole thought: each is looked up with the one after it
  const places = sentences.map((s, i) => [s, sentences[i + 1]].filter((x): x is Sentence => !!x))
  const index = buildIndex(places.map((p) => p.map((s) => s.text).join(" ")))
  const good = places
    .map((p, i) => ({ p, i, share: asked.filter((w) => index.tf.get(i)?.has(w)).length / asked.length, points: score(question, i, index) }))
    .filter((x) => x.share >= SHARE_MIN)
    .sort((a, b) => b.share - a.share || b.points - a.points || a.i - b.i)
  const taken = new Set<number>()
  const out: Found[] = []
  for (const { p, i } of good) {
    if (out.length === most) break
    if ([i - 1, i, i + 1].some((n) => taken.has(n))) continue
    taken.add(i)
    // it starts where a word that was asked for is first said
    const first = tokenize(p[0].text).some((w) => asked.includes(w)) || p.length === 1 ? 0 : 1
    const part = p.slice(first)
    out.push({ from: part[0].from, to: part[part.length - 1].to, text: part.map((s) => s.text).join(" ") })
  }
  return out
}

/** The sentences said between two times. */
export const saidBetween = (sentences: Sentence[], from: number, to: number): Sentence[] =>
  sentences.filter((s) => s.to >= from && s.from <= to)

/** 83 → "1:23", 3723 → "1:02:03". As in Lumen's video-data.mjs. */
export function clockOf(at: number): string {
  const s = Math.max(0, Math.floor(at))
  const two = (n: number) => String(n).padStart(2, "0")
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`
}

/** "1:23", "1:02:03" or "83.5" as seconds, or null. */
export function secondsOf(text: string): number | null {
  if (!/^\d+(\.\d+)?$|^\d+(:[0-5]?\d){1,2}(\.\d+)?$/.test(text.trim())) return null
  return text.trim().split(":").reduce((sum, part) => sum * 60 + Number(part), 0)
}
