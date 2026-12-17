import { choice, noul } from "../questions"
import type { AnswersFor, ChoiceAnswer, NoulAnswer, StateValue } from "../types"

// How an agent shows up on screen for this voice turn.
//
// Decided on every voice turn, because the same agent should sometimes
// only talk, sometimes point at the screen while the user drives, and
// sometimes run a live lesson. A rule cannot tell "what's on my calendar"
// (talk) from "show me how to export this" (teach) from "where's the
// export button" (watch); a person hears the difference at once.
//
// The policy stays in code, not in the seat:
//   - below MIN_CONFIDENCE (the probability of the chosen mode, the number
//     that is logged and calibrated) the turn falls back to talk;
//   - act only when the agent's config allows actions, else talk: a
//     request to do something is answered and done by the agent's turn,
//     never turned into a lesson the listener did not ask for;
//   - act not for work (an issue, a PR, merge, deploy, implement) unless
//     the screen is named (asksToAct), else talk: the agent's turn does
//     the work, a screen session would only end with nothing done (#3405);
//   - teach and watch only when the listener asked to be shown or
//     coached (asksToBeShown), else talk: a lesson takes the screen
//     and the door, so it is never the seat's guess alone;
//   - click and type only in act, else highlight.

export const PRESENCE_MODE_SEAT = "presence-mode"

export const PRESENCE_MODES = ["talk", "act", "teach", "watch", "quiet"] as const
export type PresenceMode = (typeof PRESENCE_MODES)[number]
export const NEXT_ACTIONS = ["speak", "point", "highlight", "click", "type", "wait_for_user"] as const
export type NextAction = (typeof NEXT_ACTIONS)[number]

export const presenceModeQuestions = {
  mode: choice(
    {
      talk: "Answer by voice only: a question, a status, a decision. Nothing on screen needs showing.",
      act: "The user asks the agent to do something on screen itself: click, fill in, operate an app for them.",
      teach: "The user wants to learn how to do something in an app, step by step, with the agent leading and showing where.",
      watch: "The user is driving and wants a coach: where a control is, what to do next, while they do it themselves.",
      quiet: "The agent should not appear on screen at all: a private matter, or the user is presenting or recording.",
    },
    "How the agent should show up on screen for this turn.",
  ),
  persist: noul("The agent's on-screen presence should stay after this turn, because the conversation is likely to continue on screen."),
  nextAction: choice(
    {
      speak: "Just say something.",
      point: "Move the agent's cursor to a control so the user sees where it is.",
      highlight: "Outline a control or area so the user sees what to look at.",
      click: "Press a control for the user.",
      type: "Type text into a field for the user.",
      wait_for_user: "Wait for the user to do something or say something first.",
    },
    "The agent's first on-screen action this turn.",
  ),
}

export type PresenceModeAnswers = AnswersFor<typeof presenceModeQuestions>

export interface PresenceModeInput {
  agent: string
  /** What the user just said. */
  request: string
  /** Frontmost app and window, when known. */
  app?: string | null
  window?: string | null
  /** Whether this agent may click and type for the user. */
  actionsAllowed: boolean
  /** Mode of the previous voice turn, if the agent is still on screen. */
  previousMode?: PresenceMode | null
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)

export function presenceModeState(input: PresenceModeInput): StateValue {
  return {
    agent: input.agent,
    request: clip(input.request, 800),
    frontmostApp: input.app ?? null,
    window: input.window ? clip(input.window, 120) : null,
    actionsAllowed: input.actionsAllowed,
    previousMode: input.previousMode ?? null,
  }
}

/** Below this, the mode falls back to talk. */
export const MIN_CONFIDENCE = 0.55

export interface PresenceDecision {
  mode: PresenceMode
  persist: boolean
  nextAction: NextAction
  /** What the seat chose, and its probability, before any fallback. */
  chose: PresenceMode | null
  probability: number
  /** Why the seat's choice was not used as is, when it was not. */
  override?: "no-decision" | "low-confidence" | "actions-not-allowed" | "not-asked-to-show" | "not-asked-to-act"
}

export const TALK: PresenceDecision = { mode: "talk", persist: false, nextAction: "speak", chose: null, probability: 0, override: "no-decision" }

// Teach and watch take the screen, so the listener has to ask for that in
// so many words. A bare "how do" or "where are" is not enough: "where are
// we on the HeyGen test" and "how do things look today" are status
// questions, answered by voice (#1493).

/** Asking outright to be shown, taught or coached: "show me how to…",
 *  "teach me…", "walk me through…", and French. "show me how things look"
 *  is not a how-to, and "walk me through the status" is about work, so
 *  these still need !ABOUT_WORK. */
const SHOW_ME =
  /\b(show|guide)\s+(me|us)\s+(how\s+(to|i|we)\b|where\b)|\bteach\s+(me|us)\b|\b(walk|guide)\s+(me|us)\s+through\b|\bcoach\s+(me|us)\b|\bmontre[- ]?(moi|nous)\s+(comment|o[uù])\b|\bapprends[- ]?(moi|nous)\b|\bguide[- ]?(moi|nous)\b/i

/** Asks that name the screen or the listener's own doing: "show me on
 *  screen…", "watch me do it". These open a lesson whatever they are about. */
const SHOW_ON_SCREEN =
  /\b(show|guide)\s+(me|us)\s+on\s+(the\s+)?screen\b|\bwatch\s+(me|us)\s+(do|try|while|as)\b/i

/** A how-to or where-is question about the listener's own hands: "how do
 *  I…", "how to…", "where is the…", "où est le…". "where are we",
 *  "how do things" and "how is it" are not. */
const HOW_OR_WHERE =
  /\bhow\s+(do|can|would|should)\s+(i|we)\b|\bhow\s+to\b|\bwhere\s+(is|are|'s)\s+(the|my|this|that)\b|\bwhere's\s+(the|my|this|that)\b|\bwhere\s+(do|can)\s+(i|we)\s+(find|click|set|change|turn)\b|\bcomment\s+(je|on|faire)\b|\bo[uù]\s+(est|sont|se\s+trouvent?)\s+(le|la|les|l'|mon|ma|mes|ce|cette)/i

/** …which only counts when it names something on screen. */
const ON_SCREEN =
  /\b(button|menu|toolbar|sidebar|tab|field|icon|checkbox|toggle|dropdown|shortcut)s?\b|\bon\s+(the\s+|my\s+|this\s+)?screen\b|\bin\s+this\s+(app|window|page|tab)\b|\b(bouton|menu|onglet|champ|ic[oô]ne|raccourci)s?\b|\b[àa]\s+l'[ée]cran\b|\bsur\s+l'[ée]cran\b|\bdans\s+cette\s+(app|appli|fen[eê]tre|page)\b/i

/** Words that make a how or where question about work, not about a
 *  control: "where's the tab redesign PR", "where is the menu fix deploy",
 *  "walk me through where we are", "…what happened yesterday",
 *  "montre-moi où on en est". */
const ABOUT_WORK =
  /\b(pr|mr|issue|ticket|branch|commit|merge|deploy|release|status|progress|update|test|draft|task|project|client|invoice)s?\b|#\d+|\bwhere\s+we\s+(are|stand)\b|\bhow\s+we('re|\s+are)\s+doing\b|\bhow\s+(we|things|it)('re|\s+are|'s|\s+is)\s+(doing|going|looking)\b|\bwhat\s+happened\b|\bhow\s+things\s+(look|stand|are)\b|\b(is|are|'s|'re)\s+going\b|\bon\s+en\s+est\b|\bo[uù]\s+en\s+(est|sont|sommes)\b|(?:^|[^\wÀ-ÿ])[çc]a\s+avance\b|\b(statut|projet|d[ée]ploiement|facture|avancement)s?\b/i

/** The listener asked to be shown, taught or coached on screen, in
 *  English or French. "Go merge PR 40", "finish the drafts" or "where are
 *  we on X" never match: those are work and status. */
export function asksToBeShown(request: string): boolean {
  const said = request.replace(/[‘’]/g, "'")
  if (SHOW_ON_SCREEN.test(said)) return true
  if (ABOUT_WORK.test(said)) return false
  return SHOW_ME.test(said) || (HOW_OR_WHERE.test(said) && ON_SCREEN.test(said))
}

/** Work for the agent's own turn, not for the screen: "implement the
 *  issue on my clipboard", "open a pull request", "merge then deploy". */
const WORK_FOR_AGENT = /\b(pull|merge)\s+requests?\b|\bimplement\w*\b|\bclipboard\b/i

/** Names the screen outright: "do it on my screen", "in this window". */
const NAMES_SCREEN =
  /\bon\s+(the\s+|my\s+|this\s+)?screen\b|\b(in|on)\s+this\s+(app|window|page|tab)\b|\b[àa]\s+l'[ée]cran\b|\bsur\s+l'[ée]cran\b/i

/** A screen command said as one: click, tap, scroll, type, fill in, press
 *  a key or button, or open a named control ("open the Issues tab"). The
 *  verb has to start the ask, so "the click handler issue" or "what type
 *  of test" stay work (#3459). */
const SCREEN_COMMAND = new RegExp(
  String.raw`(?:^|[,.;:!?]\s*|\b(?:ok(?:ay)?|so|now|please|just|then|and|can\s+you|could\s+you|would\s+you|go\s+ahead\s+and)\s+)` +
    String.raw`(?:(?:double|right)[- ]?click\b|click\b|tap\b|scroll\b|type\s+\S|fill\s+in\b|clique[rz]?\b|` +
    String.raw`press\s+(?:enter|return|escape|tab|space|(?:the\s+)?(?:\S+\s+){0,2}(?:button|key)s?\b)|` +
    String.raw`open\s+(?:the\s+|a\s+|this\s+|that\s+)?(?:\S+\s+){0,2}(?:button|menu|tab|field|icon|checkbox|toggle|dropdown|link|window)s?\b)`,
  "i",
)

/** The seat's act stands unless the words are about work and do not name
 *  the screen or give a screen command: "go merge and deploy 40" is the
 *  agent's turn (#3405), "click Merge" is the screen's (#3459). */
export function asksToAct(request: string): boolean {
  const said = request.replace(/[‘’]/g, "'").trim()
  if (SHOW_ON_SCREEN.test(said) || NAMES_SCREEN.test(said) || SCREEN_COMMAND.test(said)) return true
  return !(ABOUT_WORK.test(said) || WORK_FOR_AGENT.test(said))
}

/** Apply the policy to the seat's answers; null answers mean talk.
 *  `request` is what the listener said; teach and watch need it to ask. */
export function toPresence(answers: PresenceModeAnswers | null, actionsAllowed: boolean, request: string, min = MIN_CONFIDENCE): PresenceDecision {
  if (!answers) return TALK
  const mode = answers.mode as ChoiceAnswer<PresenceMode>
  const next = answers.nextAction as ChoiceAnswer<NextAction>
  const probability = mode.probabilities[mode.choice] ?? 0
  const persist = (answers.persist as NoulAnswer).noul >= 0.5
  const chose = mode.choice
  if (probability < min) return { mode: "talk", persist: false, nextAction: "speak", chose, probability, override: "low-confidence" }
  let chosen = mode.choice
  let nextAction = next.choice
  let override: PresenceDecision["override"]
  if (chosen === "act" && !actionsAllowed) { chosen = "talk"; override = "actions-not-allowed" }
  if (chosen === "act" && !asksToAct(request)) { chosen = "talk"; override = "not-asked-to-act" }
  if ((chosen === "teach" || chosen === "watch") && !asksToBeShown(request)) { chosen = "talk"; override = "not-asked-to-show" }
  if ((nextAction === "click" || nextAction === "type") && chosen !== "act") nextAction = "highlight"
  if (chosen === "talk" || chosen === "quiet") nextAction = "speak"
  return { mode: chosen, persist: chosen !== "quiet" && persist, nextAction, chose, probability, ...(override ? { override } : {}) }
}
