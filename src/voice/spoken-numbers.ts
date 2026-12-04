// --- Numbers, ids and symbols said as words (#2856) ---
//
// A voice reads "#2852", "0.360.1", "382b8afd1" or "06:47Z" badly: it
// guesses, spells or mumbles. Before a line goes to the voice, English
// numbers become words, commit shas are dropped (nobody can use one heard
// aloud) and a few symbols become words. Only the spoken line changes; the
// text on screen is never passed through here.

import { detectLanguage } from "./language"

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
const SCALES: [number, string][] = [[1e9, "billion"], [1e6, "million"], [1e3, "thousand"]]
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December"]
const ORDINAL: Record<string, string> = {
  one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth",
}
const UNITS: Record<string, string> = {
  ms: "milliseconds", s: "seconds", min: "minutes", h: "hours", k: "thousand", x: "times",
  KB: "kilobytes", MB: "megabytes", GB: "gigabytes", TB: "terabytes",
}

function below1000(n: number): string {
  if (n < 20) return ONES[n]
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "")
  return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + below1000(n % 100) : "")
}

/** A whole number as words: 2852 is "two thousand eight hundred fifty-two". */
export function numberWords(n: number): string {
  if (n < 1000) return below1000(n)
  for (const [size, name] of SCALES) {
    if (n >= size) {
      const rest = n % size
      return numberWords(Math.floor(n / size)) + " " + name + (rest ? " " + numberWords(rest) : "")
    }
  }
  return String(n)
}

/** Digits one by one: "007" is "zero zero seven". */
const digitWords = (d: string): string => [...d].map((c) => ONES[Number(c)]).join(" ")

/** An integer as written: a leading zero or more than twelve digits is
 *  read digit by digit, anything else as a number. */
function integerWords(d: string): string {
  if ((d.length > 1 && d.startsWith("0")) || d.length > 12) return digitWords(d)
  return numberWords(Number(d))
}

/** An id or a year, said the way people say them: four digits in two
 *  pairs (2852 "twenty-eight fifty-two", 2805 "twenty-eight oh five",
 *  2800 "twenty-eight hundred"), anything else as a number. */
export function idWords(d: string): string {
  if (!/^[1-9]\d{3}$/.test(d) || d.endsWith("000")) return integerWords(d)
  const hi = below1000(Number(d.slice(0, 2)))
  const lo = Number(d.slice(2))
  if (lo === 0) return hi + " hundred"
  return hi + " " + (lo < 10 ? "oh " + ONES[lo] : below1000(lo))
}

function ordinalWords(n: number): string {
  const w = numberWords(n)
  return w.replace(/[a-z]+$/, (last) => ORDINAL[last] ?? (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th"))
}

/** 06:47 is "six forty-seven", 14:05 "fourteen oh five", 9:00 "nine o'clock". */
function timeWords(h: number, m: number, zone?: string): string {
  const said = numberWords(h) + (m === 0 ? " o'clock" : m < 10 ? " oh " + ONES[m] : " " + below1000(m))
  return zone ? said + " UTC" : said
}

const versionPart = (d: string): string => (d.length >= 3 ? digitWords(d) : integerWords(d))

const decimalWords = (whole: string, frac: string): string => integerWords(whole) + " point " + digitWords(frac)

const validTime = (h: string, m: string): boolean => Number(h) < 24 && Number(m) < 60
const validDate = (mo: string, d: string): boolean => Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31
const dateWords = (mo: string, d: string): string => MONTHS[Number(mo) - 1] + " " + ordinalWords(Number(d))

/** A commit sha: 7 to 40 lowercase hex characters with a digit and a letter. */
const SHA = /(?:\s+at|\s*@)?\s*\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g

/** AgentX ids (req-01M8…, prm-mwx2qbu9, dlg-mx8m5l1p-bc39a8b6): nobody can
 *  use one heard aloud, so the kind is said instead (#3061). */
const AGENTX_ID = /\b(req|prm|dlg)-(?=[\w-]*\d)[A-Za-z0-9]{6,}(?:-[A-Za-z0-9]+)*\b/gi
const ID_KIND: Record<string, string> = { req: "request", prm: "promise", dlg: "chat" }

/** The id's kind, or nothing when the word before already says it. */
function sayId(_id: string, kind: string, at: number, all: string): string {
  const word = ID_KIND[kind.toLowerCase()]
  return new RegExp(`\\b${word}s?\\s*$`, "i").test(all.slice(0, at)) ? "" : word
}

/**
 * Make the numbers in a spoken line sayable. English lines get words for
 * issue refs, versions, times, dates, percents, counts, decimals and plain
 * numbers; a line in another language keeps its digits (the voice reads
 * those in its own language) and only loses its shas.
 */
export function sayNumbers(text: string): string {
  let s = text.replace(AGENTX_ID, sayId).replace(SHA, "").replace(/\s*\(\s*\)/g, "").replace(/[ \t]{2,}/g, " ")
  const lang = detectLanguage(s)
  if (lang === "fr" || lang === "ar") return s
  if (/\d/.test(s)) s = numbersAsWords(s)

  // Symbols a voice skips or reads oddly.
  return s
    .replace(/\s*(?:→|->)\s*/g, " to ")
    .replace(/~\s*/g, "about ")
    .replace(/\s*≥\s*/g, " at least ")
    .replace(/\s*≤\s*/g, " at most ")
    .replace(/\s*×\s*/g, " times ")
    .replace(/\s+\+\s+/g, " plus ")
}

function numbersAsWords(text: string): string {
  let s = text

  // Dates, with a time when one follows: 2026-12-01T06:47Z.
  s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|UTC)?)?\b/g,
    (all, y, mo, d, h, m, z) => {
      if (!validDate(mo, d)) return all
      const date = dateWords(mo, d) + ", " + idWords(y)
      return h !== undefined && validTime(h, m) ? date + ", at " + timeWords(Number(h), Number(m), z) : date
    })
  // Times: 06:47Z, 14:05 UTC, 9:30.
  s = s.replace(/\b(\d{1,2}):(\d{2})(?::\d{2})?(?:\s?(Z|UTC|GMT)\b)?/g,
    (all, h, m, z) => (validTime(h, m) ? timeWords(Number(h), Number(m), z) : all))
  // Month-day as the team writes it: 12-01. Not a range of minutes or hours.
  s = s.replace(/\b(\d{2})-(\d{2})\b(?!\s*(?:%|min|minutes|hours|seconds|days|ms|s\b|h\b))/g,
    (all, mo, d) => (validDate(mo, d) ? dateWords(mo, d) : all))
  // Versions: v0.360.1, 0.360.1-beta.2. "version" is said once, and a
  // part of three digits or more digit by digit: "zero point three eight
  // seven" is clearer aloud than "three hundred eighty-seven" (#3061).
  s = s.replace(/(\b(?:versions?|releases?)(?::|\s+is)?\s+)?\b([vV])?(\d+)\.(\d+)\.(\d+)(?:-[\w.]+)?\b/gi,
    (_all, before: string | undefined, _v, a, b, c) =>
      (before ?? "version ") + [a, b, c].map(versionPart).join(" point "))
  // Issue and merge request refs: #2852, owner/repo#12, !236.
  s = s.replace(/(\b(?:PRs?|MRs?|issues?|tickets?|requests?)\s+)?(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/gi,
    (_all, kind: string | undefined, d) => (kind ?? "number ") + idWords(d))
  s = s.replace(/(^|\s)!(\d+)\b/g, (_all, lead, d) => lead + "merge request " + idWords(d))
  // Percents, counts, ranges.
  s = s.replace(/\b(\d+)(?:\.(\d+))?\s?%/g, (_all, w, f) => (f ? decimalWords(w, f) : integerWords(w)) + " percent")
  s = s.replace(/\b(\d+)\/(\d+)\b/g, (_all, a, b) => integerWords(a) + " of " + integerWords(b))
  s = s.replace(/\b(\d+)\s?[–—]\s?(\d+)\b/g, (_all, a, b) => integerWords(a) + " to " + integerWords(b))
  // Units glued to a number: 500ms, 8GB, 2x, 1.5s.
  s = s.replace(/\b(\d+)(?:\.(\d+))?(ms|min|KB|MB|GB|TB|s|h|k|x)\b/g,
    (_all, w, f, u: string) => (f ? decimalWords(w, f) : integerWords(w)) + " " + UNITS[u])
  // Ordinals, thousands, decimals, then every number left.
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, (_all, d) => ordinalWords(Number(d)))
  s = s.replace(/\b\d{1,3}(?:,\d{3})+\b/g, (d) => integerWords(d.replace(/,/g, "")))
  s = s.replace(/\b(\d+)\.(\d+)\b/g, (_all, w, f) => decimalWords(w, f))
  return s.replace(/\b\d+\b/g, integerWords)
}
