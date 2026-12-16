// --- The safety gate on acting on the screen (#3382) ---
//
// Two rules, both decided here by fixed words so no model can relax them:
// a step that would send, delete, pay or post waits for the person's spoken
// yes; and nothing is read for a plan or acted on while an excluded app is
// in front. A model (src/decisions/seats/screen-risk.ts) may only add a
// question, never remove one.

export type RiskKind = "send" | "delete" | "pay" | "post" | "confirm"

/** Apps the agent never touches unless `voice.excludedApps` says otherwise. */
export const DEFAULT_EXCLUDED_APPS = ["1Password", "Bitwarden", "Keychain Access", "Passwords"]

/** Is this app on the list? "1Password" also covers "1Password 7". */
export function isExcludedApp(app: string | null | undefined, excluded: string[] = DEFAULT_EXCLUDED_APPS): boolean {
  const a = (app ?? "").trim().toLowerCase().replace(/\.app$/, "")
  if (!a) return false
  return excluded.some((x) => {
    const e = x.trim().toLowerCase()
    return !!e && (a === e || a.startsWith(`${e} `))
  })
}

/** Any of these as whole words, in any script (\b only knows Latin). An
 *  Arabic word may carry the article "ال". */
const words = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:ال)?(?:${list})(?![\\p{L}\\p{N}])`, "iu")

const RISKY: Array<[RiskKind, RegExp]> = [
  ["delete", words("delete|remove|erase|trash|discard|empty (?:the )?bin|move to bin|supprimer|effacer|retirer|corbeille|jeter|حذف|احذف|مسح|امسح|فسخ|إزالة")],
  ["pay", words("pay|pay now|buy|purchase|order|checkout|check out|subscribe|donate|transfer|payer|acheter|commander|virement|s'abonner|دفع|ادفع|شراء|اشتر|اشتري|تحويل|خلص")],
  ["send", words("send|submit|envoyer|envoie|soumettre|إرسال|ارسال|أرسل|ارسل|ابعث")],
  ["post", words("post|publish|tweet|share|merge|deploy|publier|poster|partager|نشر|انشر|مشاركة")],
  ["confirm", words("confirm|sign|confirmer|signer|تأكيد|أكد")],
]

/** A control that only takes the cursor: clicking "Search posts" posts nothing. */
const TEXT_INPUT = /^AX(TextField|TextArea|ComboBox|SearchField)$/

/** What clicking a control with this name would commit, or null. */
export function riskyClick(label: string, role?: string): RiskKind | null {
  if (role && TEXT_INPUT.test(role)) return null
  const l = label.replace(/’/g, "'")
  return RISKY.find(([, re]) => re.test(l))?.[0] ?? null
}

/** Fields where Return only looks something up: search fields and the
 *  browser's address bar. Not "address" or "location" alone: "Email
 *  address" and "Shipping address" are form fields, and Return there submits. */
const LOOKUP_FIELD = words("search|find|url|address bar|recherche|rechercher|barre d'adresse|بحث|ابحث|شريط العنوان")

/** What a key press would commit. `typedIn` names the field the last step
 *  typed into (null when the last step was not typing): Return in a search
 *  or address field is not a send, and Delete while typing edits text. */
export function riskyKey(keys: string, typedIn: string | null = null): RiskKind | null {
  const parts = keys.toLowerCase().replace(/\s+/g, "").split("+")
  const key = parts.pop() ?? ""
  const mods = new Set(parts.map((m) => (m === "command" || m === "⌘" ? "cmd" : m)))
  if (key === "enter" || key === "return") {
    return !mods.size && typedIn !== null && LOOKUP_FIELD.test(typedIn) ? null : "send"
  }
  if (key === "delete" || key === "backspace" || key === "forwarddelete") {
    return mods.has("cmd") || mods.has("shift") || typedIn === null ? "delete" : null
  }
  // Mail's Send.
  return key === "d" && mods.has("cmd") && mods.has("shift") ? "send" : null
}

/** Only a whole, plain yes counts: anything else in the sentence ("yes but
 *  not yet", "no") is not one. English, French, Arabic and Darija. */
const YES = "yes|yeah|yep|sure|confirm|confirmed|go ahead|do it|send it|delete it|pay it|post it|oui|vas[- ]y|confirme|d'accord|envoie|نعم|أجل|ايه|إيه|أيوه|آه|باهي|أكد|ابعث"
const POLITE = "please|ok|okay|sure|thanks|merci|stp|svp|من فضلك|عافاك"
const YES_ONLY = new RegExp(`^(?:(?:${POLITE}) )*(?:${YES})(?: (?:${YES}|${POLITE}))*$`, "u")

export function isSpokenYes(text: string): boolean {
  const said = text.toLowerCase().replace(/’/g, "'").replace(/[.!?,;:،؟«»"]+/gu, " ").replace(/\s+/g, " ").trim()
  return YES_ONLY.test(said)
}
