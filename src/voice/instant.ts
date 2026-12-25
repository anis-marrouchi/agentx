// --- Instant commands: short spoken requests that need no model (#3382) ---
//
// "Scroll down", "next tab", "go back", "open github.com", "open Safari":
// the words already say which key or verb to send, so they go straight to
// the screen with no presence seat and no planner, in well under a second.
// Only a whole short request counts ("scroll down a bit please"); anything
// longer ("scroll down to the pricing table and click Buy") is a task for
// the planner. English, French and Arabic (with common Darija words).

import { macInstalledApps, resolveApp } from "@/computer-use/apps"

export type InstantCommand =
  | { kind: "stop" }
  | { kind: "key"; keys: string; what: string }
  | { kind: "scroll"; text: string; what: string }
  | { kind: "open"; target: string; what: string }
  | { kind: "app"; name: string; what: string }
  /** The big text panel (#3415): only when one is up, else the turn goes on. */
  | { kind: "panel"; step: "bigger" | "smaller" | "close"; what: string }
  /** The window in front (#3476): minimized, closed, maximized or made full
   *  screen, and checked it happened. `unclear` lists close installed apps
   *  when the spoken name matched several (#3778). */
  | { kind: "window"; verb: WindowVerb; what: string; /** A named app's window, else the front app's. */ app?: string; unclear?: string[] }
  /** "Type hello world" (#3476): the words go where the cursor is, as said. */
  | { kind: "type"; text: string; what: string }
  /** "Click Send" (#3476): the one control that reads it, by the computer
   *  tool's own checks (one match only, risky buttons asked first). */
  | { kind: "click"; target: string; what: string }
  /** "What's queued" (#3612): answered from the talk's own state, no screen. */
  | { kind: "queue"; what: string }

export type WindowVerb = "minimize" | "close" | "fullscreen" | "maximize"

/** A command the next word could change and that cannot be taken back:
 *  closing a window, typing, clicking (pm-agent review of #3584). It waits
 *  a longer quiet before it is done. */
export const careful = (cmd: { kind: string; verb?: string; unclear?: string[] }): boolean =>
  cmd.kind === "type" || cmd.kind === "click" || (cmd.kind === "window" && (cmd.verb === "close" || !!cmd.unclear?.length))

/** Politeness and fillers that do not change the command. */
const FILLER = /(?<=^|\s)(please|now|just|uh|um|again|also|slowly|slightly|gently|a little bit|a bit|a little|for me|s'il te pla[iî]t|s'il vous pla[iî]t|stp|svp|merci|un peu|encore|من فضلك|عافاك|لو سمحت|شوية|شويا|توا|دابا)(?=\s|$)/giu

function clean(text: string): string {
  return text.toLowerCase().replace(/[\u2019`]/g, "'")
    // Sentence marks, not the dots of an address ("github.com").
    .replace(/["«»]+|[.!?,;:،؟]+(?=\s|$)/gu, " ")
    .replace(/\s+/g, " ")
    .replace(FILLER, " ")
    .replace(/\s+/g, " ").trim()
    // "I want you to minimize the window I have open in front of me" (#3476, live-8837b613).
    .replace(LEAD_IN, "").replace(TAIL, "")
}

/** A spoken lead-in and tail around the command itself. Acknowledgements
 *  and "let's" before it, hedges after it: "Okay, great. Okay, let's
 *  minimize this window probably." (#3476, live-4713c99f). */
const ACK = "so|okay|ok|fine|great|good|alright|all right|yes|yeah|well|perfect|nice|cool|beautiful|thanks|thank you|and|then|d'accord|bon|bien|parfait"
const LEAD_IN = new RegExp(`^(?:(?:${ACK})\\s+)*(?:(?:i want you to|i'd like you to|i need you to|can you|could you|would you|will you|let's|let us|go ahead and)\\s+)?`, "u")
/** A clause that only acknowledges ("Fine", "okay", "let's give it a try"): no command, nor a different one. */
const ACK_ONLY = new RegExp(`^(?:(?:${ACK})\\s*)*(?:give (?:it|that|this) a (?:try|go)|try (?:it|that|this)(?: out)?)?$`, "u")
const TAIL = /\s+(?:(?:that )?i(?:'ve| have)(?: got)? open(?: in front of me)?|in front of me|probably|maybe|perhaps|i think|i guess|then|too|as well|if you can|if you could|right away)$/u

/** One whole request: any of the phrasings, nothing before or after. */
const whole = (...ps: string[]) => new RegExp(`^(?:${ps.join("|")})$`, "u")

/** The arrow keys, with the French phrasings. */
const ARROWS = [
  { dir: "up", words: ["appuie sur (la )?flèche (du )?haut"] },
  { dir: "down", words: ["appuie sur (la )?flèche (du )?bas"] },
  { dir: "left", words: ["appuie sur (la )?flèche (de )?gauche"] },
  { dir: "right", words: ["appuie sur (la )?flèche (de )?droite"] },
]

/** What a zoom may name: the page itself ("to the current page", "on this").
 *  "Zoom in on the chart" names a part of it, so it is the planner's. */
const ZOOMED = "(this|it|((the|this|my) )?(current )?(page|screen|window|tab))"

/** Whole-request patterns, each with what it sends. */
const KEYS: Array<{ re: RegExp; keys: string; what: string }> = [
  { re: whole("(go )?back", "reviens", "retour", "retourne", "page précédente", "ارجع", "رجع", "إرجع", "ارجع للخلف"), keys: "cmd+[", what: "back" },
  { re: whole("(go )?forward", "avance", "page suivante", "تقدم", "قدام"), keys: "cmd+]", what: "forward" },
  { re: whole("(go to )?(the )?next tab", "onglet suivant", "التبويب التالي", "التاب الجاي", "التاب اللي بعدو"), keys: "ctrl+tab", what: "next tab" },
  { re: whole("(go to )?(the )?previous tab", "onglet précédent", "التبويب السابق", "التاب اللي قبل", "التاب اللي قبلو"), keys: "ctrl+shift+tab", what: "previous tab" },
  { re: whole("(open )?(a )?new tab", "(ouvre )?(un )?nouvel onglet", "(افتح )?(تبويب جديد|تاب جديد)"), keys: "cmd+t", what: "new tab" },
  { re: whole("(reload|refresh)( the page)?", "(actualise|recharge|rafraîchis)( la page)?", "حدث الصفحة", "عاود حمل", "ريفريش"), keys: "cmd+r", what: "reload" },
  // "Switch tab to the very first one" (#3597, live-aa1894bc).
  { re: whole("((go|switch|jump)( back)? to |open |show )?(the )?(very )?first tab", "(go|switch|jump|change)( the)? tabs?( back)? to (the )?(very )?first( one)?", "((va|aller) (au|sur le) )?premier onglet", "(التبويب|التاب) (الأول|الاول)", "(أول|اول) (تبويب|تاب)"), keys: "cmd+1", what: "first tab" },
  { re: whole(`(do )?(a )?zoom in( (on|to|into))?( ${ZOOMED})?`, `zoom into ${ZOOMED}`, "zoome", "agrandis", "zoom avant", "كبر", "كبّر", "زوم"), keys: "cmd+=", what: "zoom in" },
  { re: whole("reset( the)?( page)? zoom( level)?", "zoom reset", "((go )?back to )?(the )?(actual|normal|original|default) (size|zoom)", "zoom( back)? to (normal|100( ?%| percent)?)", "(réinitialise|remets)(r)? le zoom", "zoom normal", "taille réelle", "(رجع|عاود) الزوم", "الحجم (العادي|الأصلي)"), keys: "cmd+0", what: "reset the zoom" },
  { re: whole(`(do )?(a )?zoom out( (on|of|from))?( ${ZOOMED})?`, "dézoome", "rétrécis", "zoom arrière", "صغر", "صغّر"), keys: "cmd+-", what: "zoom out" },
  // "scroll back on top" (#3476, live-25cfd3e1).
  { re: whole("(go to )?(the )?top( of the page)?", "((scroll|go) )?(back )?(up )?(on|to) (the )?top( of the page)?( back)?", "(go|scroll|jump)( all the way)?( (up|back))?( to)? (the )?very top( of the page)?", "(scroll|go) all the way up", "(tout )?en haut", "remonte tout en haut", "لفوق", "الفوق"), keys: "cmd+up", what: "top of the page" },
  { re: whole("(go to )?(the )?bottom( of the page)?", "((scroll|go) )?(down )?(to|on) (the )?bottom( of the page)?", "(go|scroll|jump)( all the way)?( down)?( to)? (the )?very bottom( of the page)?", "(scroll|go) all the way down", "(tout )?en bas", "لتحت"), keys: "cmd+down", what: "bottom of the page" },
  // Editing (#3597): select, copy, cut, paste, undo, redo, in any app.
  { re: whole("select all( (the )?(text|of it))?", "(tout )?sélectionne(r)?( tout)?", "حدد الكل", "اختار الكل"), keys: "cmd+a", what: "select all" },
  { re: whole("copy( (it|this|that|the selection|the text))?", "copie(-le| ça)?", "انسخ", "كوبي"), keys: "cmd+c", what: "copy" },
  { re: whole("cut( (it|this|that|the selection|the text))?", "coupe(-le| ça)?", "قص"), keys: "cmd+x", what: "cut" },
  { re: whole("paste( (it|this|that))?( here)?", "colle(-le| ça| ici)?", "الصق", "بيستي"), keys: "cmd+v", what: "paste" },
  { re: whole("undo( (it|this|that|the last (change|thing)))?", "annule (ça|la dernière action)", "تراجع"), keys: "cmd+z", what: "undo" },
  { re: whole("redo( (it|this|that))?", "rétablis", "refais"), keys: "cmd+shift+z", what: "redo" },
  // Game moves (Skydive 2048, #3476): a whole "press left" is one arrow key at once, with no agent turn per move.
  // A bare "left", "up" or "down" is a key (#3623: no agent turn per move). A bare "right" is not: "Right." is an
  // acknowledgement, so it needs a verb or the word "arrow".
  // "move up" and "move down" stay scrolls (SCROLL below), so "move" is a key verb only sideways.
  ...ARROWS.map(({ dir, words }) => ({
    re: whole(`(press|hit|tap|swipe|push${dir === "left" || dir === "right" ? "|move|go" : ""}) (the )?${dir}( arrow)?( key)?`, `(the )?${dir} arrow( key)?`, ...(dir === "right" ? [] : [`${dir}[.!]?`]), ...words),
    keys: dir, what: `${dir} arrow`,
  })),
]

/** "scroll on the X down" (#3476, live-25cfd3e1): the scroll goes over the
 *  window in front, so the page or app named is only heard. */
const ON = "( on (the )?[\\p{L}\\d.-]+( page| app| window| site| tab)?)?"
const SCROLL: Array<{ re: RegExp; dir: "up" | "down" }> = [
  { re: whole(`(scroll|page|move)${ON} down( \\d+)?( lines)?${ON}`, "scroll", `(keep( on)?|continue) scrolling( down)?${ON}`, "continue (de|à) défiler( vers le bas)?", "descends", "défile( vers le bas)?", "fais défiler( vers le bas)?", "plus bas", "(انزل|إنزل|هبط|اهبط|نزل)( لتحت)?"), dir: "down" },
  { re: whole(`(scroll|page|move)${ON} (up|back( up)?)( \\d+)?( lines)?${ON}`, `(keep( on)?|continue) scrolling (up|back( up)?)${ON}`, "continue (de|à) défiler vers le haut", "monte", "remonte", "défile vers le haut", "fais défiler vers le haut", "plus haut", "(اطلع|طلع|اصعد)( لفوق)?"), dir: "up" },
]

/** "Make it bigger" while a text panel is up (#3415). "Zoom in" and its
 *  words (كبر, agrandis) size the panel too while it is up: the caller decides. */
const PANEL: Array<{ re: RegExp; step: "bigger" | "smaller" | "close" }> = [
  { re: whole("(make )?(it|the text|your text|the panel|the words) (bigger|larger)", "bigger", "larger", "(even )?bigger", "(en )?plus grand", "plus gros", "agrandis(-le| le texte)", "أكبر", "اكبر", "كبرها", "كبّرها", "كبرو", "كبر الكتيبة", "كبر الكتابة"), step: "bigger" },
  { re: whole("(make )?(it|the text|your text|the panel|the words) smaller", "smaller", "(en )?plus petit", "rétrécis(-le| le texte)", "أصغر", "اصغر", "صغرها", "صغّرها", "صغرو", "صغر الكتابة"), step: "smaller" },
  { re: whole(
    "(close|hide|remove|clear|wipe) (it|the text|the panel|the words|that|the screen|the board|the whiteboard|the drawing|the drawings|the marks|the overlay)",
    "clear screen", "wipe screen",
    "ferme(-le| le texte| le panneau| le tableau| le dessin)",
    "cache(-le| le texte| le panneau| le tableau| le dessin)",
    "efface( l'écran| le tableau| le dessin| les marques| tout ça)",
    "سكرها", "سكّرها", "اخفيها", "خبيها", "نحيها", "امسح الشاشة", "امسح اللوحة", "نحي الشاشة",
  ), step: "close" },
]

/** The window in front. Close needs the word "window": "close it" may
 *  mean the panel. A window with unsaved work asks to save first, as a
 *  click on its close button does (#3476, Hakim 12-19). */
const WINDOW: { re: RegExp; verb: WindowVerb; what: string }[] = [
  { re: whole("minimi[sz]e( (it|this|that|the|my))?( (current|front|active|open))?( (window|app))?", "(réduis|minimise)( (la|cette))?( fenêtre)?"), verb: "minimize", what: "minimize the window" },
  { re: whole("close( (this|that|the|my))?( (current|front|active|open))? window", "ferme (la|cette) fenêtre"), verb: "close", what: "close the window" },
  // Fills the screen's free area, unlike full screen (#3597).
  { re: whole("maximi[sz]e( (it|this|that|the|my))?( (current|front|active|open))?( (window|app))?", "(make|put) (it|this|the window|this window) (as big as it goes|fill the screen)", "fill the screen", "agrandis (la|cette) fenêtre", "maximise la fenêtre"), verb: "maximize", what: "maximize the window" },
  { re: whole("((make|put) (it|this|the window|this window) |go |enter )?full ?screen( (it|this|the window|this window|mode))?", "(mets )?(en )?plein écran"), verb: "fullscreen", what: "make the window full screen" },
]

const STOPS = whole("stop( it| now)?", "cancel", "(cancel|stop|drop) (it )?(all|everything)( of it)?", "annule tout", "arr[eê]te tout", "الغي الكل", "ألغي الكل", "بطل كل شي", "حبس كل شي", "halt", "enough", "arr[eê]te(z)?", "stop[ -]toi", "annule", "ça suffit", "قف", "وقف", "توقف", "بركة", "يزي", "خلاص", "حبس")

/** "What's queued", "what are you doing" (#3612). */
const QUEUE = whole("what('s| is) (queued|waiting|in the queue|pending|left|next)", "what are you (doing|working on)", "what('s| is) (running|going on)", "(is )?anything (queued|waiting|running)", "qu'est-ce qui (reste|attend)", "tu fais quoi", "شنوة (باقي|تعمل|قاعد تعمل)", "ماذا (بقي|تفعل)")

/** "No, scroll up", "instead, go back" (#3612): a correction. The newest
 *  words win: steps still waiting from earlier words are dropped. */
const CORRECTION = /^(?:no|nope|not that|instead|actually|rather|wait|non|plutôt|en fait|لا|لالا|مش هكا)(?=[\s,.!;:،]|$)[\s,.!;:،]*/iu

/** The words after a correction lead-in, or null when they are none. */
export function correction(text: string): string | null {
  const t = text.trim()
  const m = CORRECTION.exec(t)
  if (!m) return null
  const rest = t.slice(m[0].length).trim()
  return rest || null
}

/** "open github.com" / "ouvre Safari" / "افتح سفاري" → what to open. */
const OPEN = /^(open|launch|start|go to|switch to|bring up|focus(?: on)?|ouvre|passe à|ouvrir|lance|va sur|افتح|إفتح|حل|طلق)\s+(.+)$/u

/** Apps named in Arabic script, by their usual spoken names. */
const APP_ALIASES: Record<string, string> = { "سفاري": "Safari", "كروم": "Google Chrome", "الرسائل": "Messages", "ميساجات": "Messages", "الملاحظات": "Notes", "الخرائط": "Maps", "الحاسبة": "Calculator", "التقويم": "Calendar", "البريد": "Mail", "واتساب": "WhatsApp", "فايندر": "Finder", "الإعدادات": "System Settings" }

/** Exact installed app name (any case, on-disk spelling returned), or null. */
function exactApp(name: string, installed: readonly string[]): string | null {
  const n = (APP_ALIASES[name] ?? name).trim()
  if (!n || /[/\\]|\.\./.test(n)) return null
  const low = n.toLowerCase()
  return installed.find((a) => a.toLowerCase() === low) ?? null
}

/** Resolve a spoken app name (or Arabic alias) against the installed apps
 *  via `resolveApp` (#3778), rejecting path fragments. */
export function resolveNamedApp(name: string, installed?: readonly string[]): { app: string } | { near: string[] } {
  const n = (APP_ALIASES[name] ?? name).trim()
  if (!n || /[/\\]|\.\./.test(n)) return { near: [] }
  const list = installed ? [...installed] : macInstalledApps()
  return resolveApp(n, list)
}

/** The installed app with this exact name (any case, on-disk spelling returned),
 *  or null. Exported for tests. */
export function findApp(name: string, dirs?: string[]): string | null {
  return exactApp(name, macInstalledApps(dirs))
}

/** "Type …" / "écris …" / "اكتب …": the rest is typed as said, so it is
 *  read off the words before they are cleaned (case and "please" kept). */
const TYPE = /^(?:type|write|tape|écris|ecris|اكتب|أكتب)\s+(.+)$/iu
/** What a typing request names instead of the words to type: "type a reply
 *  to Sam", "type my address", "type hello in the search box". The planner's. */
const NOT_WORDS = /^(?:a|an|the|my|some|something|this|that|it|in|into|un|une|le|la|les|mon|ma)\s|\s(?:in|into|on|dans) (?:the|this|that|a|le|la|ce|cette)\s/iu
/** Words to type at most: a longer dictation is the planner's. */
const TYPE_MAX_WORDS = 12

/** "Press command shift 4", "hit escape" (#3597): keys said by name. A
 *  combination needs a modifier; a lone key only the ones that send
 *  nothing (enter and delete stay with the planner, which checks them). */
const MOD_WORD = "(?:cmd|command|shift|option|opt|alt|control|ctrl|fn)"
const KEY_WORD = "(?:[a-z0-9]|f[1-9]|f1[0-2]|escape|esc|tab|space|up|down|left|right|home|end|page ?up|page ?down|enter|return|delete|backspace|minus|equals?|comma|period|slash)"
const COMBO = new RegExp(`^(?:press|hit|tap|push|do|use)?\\s*(?:the )?((?:${MOD_WORD}(?:\\s*(?:\\+|plus)\\s*|\\s+))+)(${KEY_WORD})(?: key| shortcut)?$`, "u")
const LONE = /^(?:press|hit|tap|push)\s+(?:the )?(escape|esc|tab|space|page ?up|page ?down|home|end|f[1-9]|f1[0-2])(?: key)?$/u
/** Keys a voice combination never sends at once: they submit or delete. */
const RISKY_KEY = /^(?:enter|return|delete|backspace)$/u

/** The keys said, null when none were, false for a risky one: then the
 *  words are no click either ("press command enter"). */
function keyCombo(said: string): { keys: string; what: string } | null | false {
  const lone = LONE.exec(said)
  if (lone) { const k = lone[1].replace(/\s+/g, "").replace(/^esc$/, "escape"); return { keys: k, what: `press ${k}` } }
  const m = COMBO.exec(said)
  if (!m) return null
  const alias: Record<string, string> = { command: "cmd", control: "ctrl", option: "alt", opt: "alt" }
  const mods = [...new Set(m[1].split(/\s*(?:\+|plus)\s*|\s+/u).filter(Boolean).map((w) => alias[w] ?? w))]
  const key = m[2].replace(/\s+/g, "")
  if (RISKY_KEY.test(key)) return false
  const keys = [...mods, key].join("+")
  return { keys, what: `press ${keys}` }
}

/** "Click Send" / "press the Reply button" / "clique sur Envoyer". */
const CLICK = /^(?:click|tap|press|clique|appuie)(?: (?:on|sur))?(?: (?:the|le|la|l'))?\s*(.+?)(?: (?:button|link|bouton|lien))?$/u
/** What a click names that is no control's words: "click here", "click it". */
const NOT_TARGET = /^(?:here|there|it|this|that|that one|this one|on it|ici|là|ça|enter|return|escape|esc|space|tab|delete|backspace|forward delete|and hold .+|(?:command|cmd|control|ctrl|option|alt|shift)(?: (?:plus|minus|equals?|comma|period|slash|left bracket|right bracket|[a-z0-9]))?)$/u

function typeCommand(text: string): { text: string } | null {
  const raw = text.replace(/[’`]/g, "'").replace(/\s+/g, " ").trim()
    .replace(/[.!?,;:،؟]+$/u, "")
  // The lead-in is found with its commas read as spaces ("Okay, can you
  // type …"), the same length, so the words after it keep theirs.
  const lead = new RegExp(LEAD_IN.source, "iu").exec(raw.replace(/[.!?,;:،؟](?=\s)/gu, " "))
  const body = raw.slice(lead?.[0].length ?? 0)
  const m = TYPE.exec(body)
  if (!m) return null
  const words = m[1].replace(/[,\s]+(?:please|for me|s'il te pla[iî]t|stp|svp)$/iu, "").replace(/^["«]+|["»]+$/gu, "").trim()
  if (!words || NOT_WORDS.test(`${words} `) || words.split(" ").length > TYPE_MAX_WORDS) return null
  return { text: words }
}

const looksLikeAddress = (t: string) => /^https?:\/\//i.test(t) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t)

/**
 * The instant command a spoken request is, or null when it needs the
 * planner. `app` finds an installed app by name (tests may pass a lookup
 * function or an installed-app list).
 */
export function instantCommand(text: string, app: ((name: string) => string | null) | readonly string[] = findApp): InstantCommand | null {
  const corrected = correction(text)
  if (corrected) return instantCommand(corrected, app)
  const unnamed = text.replace(TAB_NAME, "$1")
  if (unnamed !== text) return instantCommand(unnamed, app)
  const typed = typeCommand(text)
  if (typed) return { kind: "type", text: typed.text, what: `type "${typed.text}"` }
  const small = SMALL.test(text)
  const cmd = oneCommand(text, app, small)
  if (cmd) return cmd
  // Said in clauses (#3476, live-25cfd3e1): "Fine, okay, scroll on the X
  // down, scroll down. Slowly" or "Stop, stop, stop." Clauses that only
  // acknowledge drop out, a repeated one counts once; the rest must all be
  // the same kind of command, and the last one wins (the person corrected
  // or repeated it). Mixed commands ("scroll down, click Buy") are the planner's.
  const parts = [...new Set(text.split(/[.!?,;:،؟…]+(?=\s|$)/u).map((p) => p.trim()).filter((p) => { const c = clean(p); return c && !ACK_ONLY.test(c) }).map((p) => p.toLowerCase()))]
  if (parts.length < 1 || parts.length > MAX_CLAUSES) return null
  // "Just zoom, reset the zoom" (#3597): a bare "zoom" is the start of the zoom command after it.
  const zooms = (p: string) => { const c = oneCommand(p, app, small); return c?.kind === "key" && c.what.includes("zoom") }
  let last: InstantCommand | null = null
  for (const [i, p] of parts.entries()) {
    if (clean(p) === "zoom" && parts.slice(i + 1).some(zooms)) continue
    const c = oneCommand(p, app, small)
    if (!c || (last && !sameKind(last, c))) return null
    last = c
  }
  return last
}

/** The tab's name after its place ("the very first one, Google Analytics"): the
 *  place already says which. Only a name written as one, so "first tab, please
 *  summarize it" stays with the planner. */
const TAB_NAME = /(\btab\b.*\bfirst one|\bfirst tab),(?:\s+\p{Lu}[\p{L}\d]*){1,3}[.!?]*$/u

/** Most clauses one spoken command is read from. */
const MAX_CLAUSES = 4
const sameKind = (a: InstantCommand, b: InstantCommand): boolean =>
  a.kind === b.kind && (a.kind !== "window" || (b.kind === "window" && a.verb === b.verb && a.app === b.app))
  // "Select all, copy" is two keys (#3597): only the same keys count once.
  && (a.kind !== "key" || (b.kind === "key" && a.keys === b.keys))

/** "a little bit", "slowly": a short scroll. Read before the words are cleaned. */
const SMALL = /\b(?:little|bit|slowly|slightly|gently)\b|un peu|شوية|شويا/iu
/** Lines a scroll moves when no number is said, and when it is "a little". */
const SCROLL_LINES = 8
const SMALL_SCROLL_LINES = 3
/** A page step (#3597): "scroll down a page", "by one screen". */
const PAGE = /(?<=^|\s)(by )?((a|one) (full )?(page|screen)(ful)?|une page|d'une page)(?=\s|$)/u
const PAGE_SCROLL_LINES = 25

/** "minimize also the Telegram window" (#3476, live-25cfd3e1), or
 *  maximize / full screen / close a named app (#3778). Close still needs
 *  the word "window" / "app" / "fenêtre". */
const NAMED_WINDOW = /^(minimi[sz]e|maximi[sz]e|close|full ?screen|réduis|minimise|maximise|agrandis|ferme|plein écran)\s+(?:the |my |la fenêtre (?:de |d')?)?(.+?)(?:\s+(window|app|fenêtre))?$/u
const NAMED_FULLSCREEN = /^(?:(?:make|put)\s+(?:the |my )?(.+?)(?:\s+(?:window|app))?\s+(?:in(?:to)?\s+)?full ?screen|mets\s+(?:la fenêtre (?:de |d')?)?(.+?)(?:\s+fenêtre)?\s+en plein écran)$/u

/** "Click minimize on AgentX" / "press the close button of the WhatsApp
 *  window" (#3778, live-80e62555): the window's own button by its name. */
const CLICK_WINDOW = /^(?:click|press|hit)(?: on)?(?: the)? (minimi[sz]e|maximi[sz]e|close)(?: button)? (?:on|of|for) (?:the |my )?(.+?)(?: (window|app))?$/u

/** "The browser": the person's default one, found when the command runs. */
export const BROWSER = "browser"
const BROWSER_NAME = /^(?:(?:web |default )?browser|navigateur)$/u

export function windowWhat(verb: WindowVerb, app: string): string {
  return verb === "fullscreen" ? `make the ${app} window full screen` : `${verb} the ${app} window`
}

function lookupApp(name: string, app: ((name: string) => string | null) | readonly string[]): { app: string } | { near: string[] } {
  // Not with a test or lesson lookup, which decides alone what is an app.
  if ((app === findApp || Array.isArray(app)) && BROWSER_NAME.test(name)) return { app: BROWSER }
  if (app === findApp) return resolveNamedApp(name)
  if (Array.isArray(app)) return resolveNamedApp(name, app)
  const hit = (app as (name: string) => string | null)(name)
  return hit ? { app: hit } : { near: [] }
}

/** Exact-name lookup for open / go to / start: partial names stay with the agent. */
function lookupExactApp(name: string, app: ((name: string) => string | null) | readonly string[]): string | null {
  if (Array.isArray(app)) return exactApp(name, app)
  return (app as (name: string) => string | null)(name)
}

/** The command on a named app's window. Null when the name is no installed
 *  app; several matches are asked about instead of saying "not running" (#3778). */
function namedWindow(verb: WindowVerb, target: string, app: ((name: string) => string | null) | readonly string[]): InstantCommand | null {
  const found = lookupApp(target, app)
  if ("app" in found) return { kind: "window", verb, app: found.app, what: windowWhat(verb, found.app) }
  if (found.near.length > 1) return { kind: "window", verb, app: target, unclear: found.near, what: windowWhat(verb, target) }
  return null
}

function oneCommand(text: string, app: ((name: string) => string | null) | readonly string[], small: boolean): InstantCommand | null {
  const said = clean(text)
  // These are whole phrases, so their length needs no limit ("do a zoom in to the current page").
  for (const k of KEYS) if (k.re.test(said)) return { kind: "key", keys: k.keys, what: k.what }
  if (!said) return null
  // Whole phrases too: "press the minimize button on the WhatsApp window" is 8 words.
  const cw = CLICK_WINDOW.exec(said)
  if (cw) {
    const verb: WindowVerb = cw[1] === "close" ? "close" : cw[1].startsWith("max") ? "maximize" : "minimize"
    // Closing without the word "window" needs the app's exact name:
    // "click close on the book" is a button, not Font Book.
    const c = verb !== "close" || cw[3] || lookupExactApp(cw[2], app) ? namedWindow(verb, cw[2], app) : null
    if (c) return c
  }
  // Named fullscreen phrases ("put the WhatsApp window in full screen") can run 7-8 words.
  if (said.split(" ").length > 6) {
    const nf = said.split(" ").length <= 8 ? NAMED_FULLSCREEN.exec(said) : null
    if (!nf) return null
    return namedWindow("fullscreen", (nf[1] ?? nf[2]).trim(), app)
  }
  if (STOPS.test(said)) return { kind: "stop" }
  if (QUEUE.test(said)) return { kind: "queue", what: "what's queued" }
  const combo = keyCombo(said)
  if (combo === false) return null
  if (combo) return { kind: "key", ...combo }
  for (const p of PANEL) if (p.re.test(said)) return { kind: "panel", step: p.step, what: p.step === "close" ? (/^(?:clear|wipe|efface|امسح|نحي الشاشة)/u.test(said) ? "clear the screen" : "close the panel") : `make it ${p.step}` }
  for (const w of WINDOW) if (w.re.test(said)) return { kind: "window", verb: w.verb, what: w.what }
  const nw = NAMED_WINDOW.exec(said)
  const nf = !nw ? NAMED_FULLSCREEN.exec(said) : null
  if (nw || nf) {
    const verb: WindowVerb = nf ? "fullscreen"
      : /^(?:close|ferme)$/.test(nw![1]) ? "close"
      : /^(?:maximi[sz]e|maximise|agrandis)$/.test(nw![1]) ? "maximize"
      : /^(?:full ?screen|plein écran)$/.test(nw![1]) ? "fullscreen"
      : "minimize"
    if (verb !== "close" || nw?.[3]) {
      const c = namedWindow(verb, (nf ? (nf[1] ?? nf[2]) : nw![2]).trim(), app)
      if (c) return c
    }
  }
  const page = PAGE.test(said)
  const scrolled = page ? said.replace(PAGE, " ").replace(/\s+/g, " ").trim() : said
  for (const s of SCROLL) {
    const m = s.re.exec(scrolled)
    if (m) {
      const n = Number.parseInt(/\d+/.exec(scrolled)?.[0] ?? "", 10)
      const lines = Number.isFinite(n) ? Math.min(n, 50) : page ? PAGE_SCROLL_LINES : small ? SMALL_SCROLL_LINES : SCROLL_LINES
      return { kind: "scroll", text: `${s.dir} ${lines}`, what: page ? `scroll ${s.dir} a page` : `scroll ${s.dir}` }
    }
  }
  const o = OPEN.exec(said)
  if (o) {
    const target = o[2].replace(/^(the|l'|le|la|تطبيق|برنامج)\s*/u, "").replace(/\s+(app|application)$/u, "").trim()
    if (looksLikeAddress(target)) return { kind: "open", target, what: `open ${target}` }
    const name = lookupExactApp(target, app)
    if (name) return { kind: "app", name, what: `open ${name}` }
  }
  const c = CLICK.exec(said)
  if (c && c[1] && !NOT_TARGET.test(c[1])) return { kind: "click", target: c[1], what: `click ${c[1]}` }
  return null
}
