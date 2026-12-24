// --- A second try at a short spoken command, on the Mac itself (#3802) ---
//
// The fixed rules (instant.ts) read "scroll down" but not "move the page
// lower". With voice.live.appleModel on, words they do not read go to
// Apple's on-device model, which picks ONE phrase from a fixed list, or
// none. The phrase is one the rules already read, so what it may do, its
// order and its safety check stay theirs. Typing, clicking, closing,
// stopping, web addresses and keys that change content are not on the list.
// Any failure, or no answer in time, is "none": the words go on as before.
//
// The model runs behind Apple's `fm serve` on a private socket, open for as
// long as the talk. Only the model "system" is asked: it runs on this Mac.

import type { ChildProcess } from "child_process"
import { mkdtempSync, rmSync } from "fs"
import { request } from "http"
import { tmpdir } from "os"
import { join } from "path"
import { serveLanguageModel } from "@/native/macos/language-model"
import { correction, findApp, instantCommand } from "./instant"

/** Longest the words wait for the model before they go on as before. */
export const PICK_TIMEOUT_MS = 1500
/** The first call loads the model (2 to 10 s measured, #3802). */
const WARM_TIMEOUT_MS = 20_000

const PAGE = /page|site|article|صفح/iu
const TAB = /\btabs?\b|onglet|تبويب|(?:^|\s)(?:ال)?تاب(?:\s|$)/iu
const WINDOW = /window|screen|fen[eê]tre|[ée]cran|نافذ|شاش/iu

/** The very start or end, not "higher" or "lower": those only scroll. */
const TOP = /\b(?:top|start|beginning|all the way|haut|début)\b|أول|بداية|أعلى|اعلى/iu
const END = /\b(?:bottom|end|all the way|bas|fin)\b|آخر|نهاية|أسفل|اسفل/iu
const SIZE = /\b(?:zoom\w*|size|big\w*|small\w*|large\w*|enlarge|shrink|tiny|magnif\w+|closer|grand\w*|agrandi\w*|gros\w*|petit\w*|rédui\w+|taille)(?![\p{L}])|كب[ّ]?ر|صغ[ّ]?ر|حجم|زوم/iu
/** "Make the window smaller" is no zoom. */
const ZOOM: Needs = { test: (w) => SIZE.test(w) && !/window|fen[eê]tre|نافذ/iu.test(w) }
/** "Open the calendar" with no app of that name is no scroll. */
const SCROLL: Needs = { test: (w) => !/\b(?:open|launch|start|ouvr\w+|lance\w*)(?![\p{L}])|افتح/iu.test(w) }
/** Which tab: "the tab we owe at the cafe" says none. */
const NEXT = /\b(?:next|after|right|forward|following|suivante?|après|droite)(?![\p{L}])|تالي|بعد|يمين/iu
const PREVIOUS = /\b(?:previous|before|left|back|last|précédente?|avant|gauche)(?![\p{L}])|سابق|قبل|يسار/iu
const FIRST = /\b(?:first|première?|premier)(?![\p{L}])|أول|اول/iu
const NEW = /\b(?:new|another|fresh|extra|blank|empty|nouve\w+|autre|vide)(?![\p{L}])|جديد/iu
const both = (a: RegExp, b: RegExp): Needs => ({ test: (w) => a.test(w) && b.test(w) })
type Needs = { test(words: string): boolean }

/** What the model may pick: phrases the rules read, each with what it
 *  means. `needs`: a word that must be there too, so "next slide" is no
 *  next tab and "let's move forward with it" no page forward. */
export const PHRASES: Record<string, { means: string; needs?: Needs }> = {
  "scroll down": { means: "move the page down, go lower, see what is below or further on", needs: SCROLL },
  "scroll up": { means: "move the page up, go higher, see what is above", needs: SCROLL },
  "top of the page": { means: "the very start of the page", needs: TOP },
  "bottom of the page": { means: "the very end of the page", needs: END },
  "back": { means: "the previous web page", needs: PAGE },
  "forward": { means: "the next web page in the history", needs: PAGE },
  "next tab": { means: "the tab after this one", needs: both(TAB, NEXT) },
  "previous tab": { means: "the tab before this one", needs: both(TAB, PREVIOUS) },
  "first tab": { means: "the first tab", needs: both(TAB, FIRST) },
  "new tab": { means: "a new empty tab", needs: both(TAB, NEW) },
  "zoom in": { means: "make the page bigger", needs: ZOOM },
  "zoom out": { means: "make the page smaller", needs: ZOOM },
  "reset zoom": { means: "the normal page size", needs: ZOOM },
  "minimize the window": { means: "put this window away in the Dock, out of sight", needs: WINDOW },
  "maximize the window": { means: "make this window fill the screen's free space", needs: WINDOW },
  "full screen": { means: "this window in full screen mode", needs: WINDOW },
}
/** Also offered, and all mean "none": without them a small model bends
 *  every sentence into the nearest command. */
const NOT_OURS: Record<string, string> = {
  "talk": "a story, a thought, a question, a task for an assistant, or anything not telling this computer to act on the screen now",
  "other action": "any other action: click, type, drag, select, delete, close, quit, play, save, search, a key, a slide, a file, sound, video, a game, or several actions",
}
/** "A bit further down": how much is read off the words, not guessed. */
const A_LITTLE = /\b(?:little|bit|notch|slightly|tad)\b|un peu|légèrement|قليل|شوي/iu

/** Words that are no single order to the screen: a question, a statement
 *  ("the top floor is empty"), a "do not", other people's words, or several steps. */
const NOT_AN_ORDER = /^(?:what|how|why|who|when|where|which|is|are|was|were|did|does|do you|have you|c'est quoi|comment|pourquoi|qui|quand|où|est-ce|qu'est-ce|كيف|لماذا|علاش|متى|أين|وين|ما|ماذا|شنوة|هل)(?=\s)|^(?:the|that|this|my|our|it|it's|its|there|there's|we|i (?:love|like|think|hate|was|am|have)|i'm|on|il|elle|la|le|les|mon|ma|c'est|j'ai|je suis)(?=\s)|(?<=^|\s)(?:don't|do not|didn't|never|not|leave|stay|laisse\w*|reste\w*|he|she|they|said|says|told|tell|yesterday|remind|then|until|(?<!go ahead )and|et|jusqu\S*|ne|n'\S+|pas|puis|hier|dit|لا|ثم|أمس|قال|قالت|قلت)(?=\s|$)/iu
/** Actions that are never on the list: the model bends them into one. */
const OTHER_ACTION = /\b(?:mouse|pointer|cursor|click|select|highlight|type|write|drag|drop|press|hold|hit|tap|swipe|copy|paste|cut|delete|erase|close|quit|exit|souris|curseur|cliqu\w+|clique|sélectionn\w+|surlign\w+|écri\w+|gliss\w+|appu\w+|copie\w*|colle[rz]?|coupe[rz]?|efface\w*|ferme\w*|quitte\w*|sors|sortir)(?![\p{L}])|ماوس|مؤشر|اضغط|انقر|حدد|اكتب|اسحب|انسخ|الصق|احذف|امسح|أغلق|اغلق|سكر/iu
const MAX_WORDS = 12

/** The words worth asking the model about, or null. */
export function askable(text: string): string | null {
  // "لا" right before a verb is "do not", not the "no" of a correction.
  if (/^\s*لا\s/u.test(text)) return null
  const words = (correction(text) ?? text).replace(/[’`]/g, "'").replace(/[.!?,;:،؟…"«»]+(?=\s|$)/gu, " ").replace(/\s+/g, " ").trim()
  if (!words || words.split(" ").length < 2 || words.split(" ").length > MAX_WORDS) return null
  return NOT_AN_ORDER.test(words) || OTHER_ACTION.test(words) ? null : words
}

/** Asked to show it: "check the notes" names no app. */
const SHOW = /\b(?:open|show|bring|pull|switch|go|launch|start|need|want|get|ouvr\w+|montre\w*|affiche\w*|lance\w*|passe\w*|mets|va)(?![\p{L}])|افتح|حل|اعرض|وريني/iu

/** Installed apps named in the words, so only a named one can be opened. */
function namedApps(words: string, app: (name: string) => string | null): string[] {
  if (!SHOW.test(words)) return []
  const w = words.split(" ")
  const found = new Set<string>()
  for (let i = 0; i < w.length; i++) for (let n = 1; n <= 3 && i + n <= w.length; n++) {
    const hit = app(w.slice(i, i + n).join(" "))
    if (hit) found.add(hit)
  }
  return [...found].slice(0, 3)
}

/** What is sent to the model for these words. */
export function pickRequest(words: string, app: (name: string) => string | null = findApp) {
  const apps = Object.fromEntries(namedApps(words, app).map((a) => [`open ${a}`, `open, show or switch to the app ${a}`]))
  const ours = Object.fromEntries(Object.entries(PHRASES).filter(([, p]) => !p.needs || p.needs.test(words)).map(([k, p]) => [k, p.means]))
  const list = { ...ours, ...apps, ...NOT_OURS }
  return {
    choices: [...Object.keys(ours), ...Object.keys(apps)],
    body: {
      model: "system", stream: false, temperature: 0,
      messages: [
        { role: "system", content: "A person speaks near their computer, in English, French or Arabic. Pick the one entry that their words order the computer to do right now. When no entry means exactly that, pick \"other action\". When they are only talking, pick \"talk\".\n\n" + Object.entries(list).map(([k, v]) => `${k}: ${v}`).join("\n") },
        { role: "user", content: words },
      ],
      response_format: { type: "json_schema", json_schema: { name: "pick", strict: true, schema: {
        type: "object", properties: { pick: { type: "string", enum: Object.keys(list) } },
        required: ["pick"], additionalProperties: false, "x-order": ["pick"],
      } } },
    },
  }
}

/** The model's pick as a phrase the rules read, or null. */
export function asPhrase(got: unknown, words: string, choices: string[], app?: (name: string) => string | null): string | null {
  if (typeof got !== "string" || !choices.includes(got)) return null
  const phrase = got.startsWith("scroll ") && A_LITTLE.test(words) ? `${got} a little` : got
  return instantCommand(phrase, app) ? phrase : null
}

/** One request to `fm serve`; its reply's text. */
function chat(socketPath: string, body: unknown, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: "/v1/chat/completions", method: "POST", headers: { "content-type": "application/json" }, signal }, (res) => {
      let text = ""
      res.setEncoding("utf8").on("data", (d) => { text += d }).on("error", reject).on("end", () => {
        if (res.statusCode !== 200) { reject(new Error(`status ${res.statusCode}`)); return }
        try { resolve(String(JSON.parse(text).choices[0].message.content)) } catch (e) { reject(e as Error) }
      })
    })
    req.on("error", reject).end(JSON.stringify(body))
  })
}

export interface AppleModelOptions {
  log: (line: string) => void
  /** Tests: a server that is already running, and the installed apps. */
  socketPath?: string
  app?: (name: string) => string | null
  timeoutMs?: number
}

/** The model for one talk: started and warmed when the talk opens, gone
 *  when it ends. */
export class AppleModel {
  private child: ChildProcess | null = null
  private dir: string | null = null
  private ready = false
  private closed = false
  private readonly ac = new AbortController()
  private readonly onExit = () => { this.child?.kill() }

  constructor(private readonly o: AppleModelOptions) {
    if (!o.socketPath) {
      this.dir = mkdtempSync(join(tmpdir(), "agentx-fm-"))
      this.child = serveLanguageModel(this.socket)
      if (!this.child) { o.log("[apple-model] not used: this computer has no on-device Apple model"); return }
      this.child.on("error", (e) => { this.ready = false; o.log(`[apple-model] did not start: ${e.message}`) })
      this.child.on("exit", (code) => { this.ready = false; if (!this.closed) o.log(`[apple-model] ended early (code ${code}): commands go on without it`) })
      process.once("exit", this.onExit)
    }
    void this.warm()
  }

  private get socket(): string { return this.o.socketPath ?? join(this.dir!, "s") }

  /** Loads the model, so the first command does not wait for it. */
  private async warm(): Promise<void> {
    const t0 = Date.now()
    const signal = AbortSignal.any([this.ac.signal, AbortSignal.timeout(WARM_TIMEOUT_MS)])
    while (!signal.aborted) {
      try {
        await chat(this.socket, pickRequest("move the page lower", () => null).body, signal)
        this.ready = true
        this.o.log(`[apple-model] ready in ${Date.now() - t0} ms`)
        return
      } catch (e: any) {
        // The socket is not there yet: try again. Anything else is final.
        if (!/ENOENT|ECONNREFUSED/.test(e?.code ?? "") || (this.child && this.child.exitCode !== null)) {
          if (!this.closed) this.o.log(`[apple-model] not used in this talk: ${e?.message ?? e}`)
          return
        }
        await new Promise((r) => setTimeout(r, 50))
      }
    }
  }

  /** The phrase the words mean, one the rules read; null when none, when
   *  the model is not ready, or on any failure. */
  async pick(text: string): Promise<string | null> {
    const words = this.ready ? askable(text) : null
    if (!words) return null
    const t0 = Date.now()
    const { choices, body } = pickRequest(words, this.o.app)
    try {
      const got = JSON.parse(await chat(this.socket, body, AbortSignal.any([this.ac.signal, AbortSignal.timeout(this.o.timeoutMs ?? PICK_TIMEOUT_MS)]))).pick
      const phrase = asPhrase(got, words, choices, this.o.app)
      this.o.log(`[apple-model] ${phrase ? `picked "${phrase}"` : "no command"} in ${Date.now() - t0} ms`)
      return phrase
    } catch (e: any) {
      if (!this.closed) this.o.log(`[apple-model] no answer after ${Date.now() - t0} ms, the words go on without it: ${e?.message ?? e}`)
      return null
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.ready = false
    this.ac.abort()
    process.off("exit", this.onExit)
    this.child?.kill()
    if (this.dir) rmSync(this.dir, { recursive: true, force: true })
  }
}
