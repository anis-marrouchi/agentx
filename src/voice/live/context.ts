// --- Who the live voice is, and what was said before (#2796) ---
//
// Without this the Live voice opens as a nameless assistant with no past:
// it does not know which agent it speaks for nor what the person just
// said to that agent in the Hub chat or on the orb. Here the session's
// instructions get the agent's own persona (the first paragraph of its
// systemPrompt, as voice talks use it) and the last turns of that agent's
// newest Hub chat, the same conversation the classic orb writes to.

/** One exchange of the chat, oldest first. */
export interface LiveTurn { role: "user" | "assistant"; content: string }

export interface LivePersona {
  /** The agent's display name. */
  name: string
  /** The first paragraph of its systemPrompt: who it is. */
  persona: string
  /** Its speaking manner (voice.style), if any. */
  style?: string | null
}

/** Turns of the chat the voice is given; older ones stay in the Hub. */
export const LIVE_HISTORY_TURNS = 10
/** What the Hub chat keeps for a spoken exchange the voice said nothing to. */
export const NO_ANSWER = "(no answer)"
/** Longest single turn kept in the instructions. */
const TURN_MAX_CHARS = 600
/** Longest persona kept: as voice talks (agent-voice.ts talkSpeaker). */
const PERSONA_MAX_CHARS = 600

/** What the voice must do in every talk, whoever it is. */
const VOICE_RULES =
  "You are speaking aloud in a live voice talk on the user's desktop. Keep replies short and spoken: no lists, no markdown, no links. " +
  "Talk as this agent, in the first person, straight to the point; do not introduce yourself again when the conversation already started. " +
  "You only talk; your agent run does the work and knows your tools, memory, projects, issues, people and status. " +
  "Hand every real question or request over as a task at once, with the user's words: anything about work, projects, issues, pull requests, people, status, files, schedules or the web, and anything you are not sure of. Never answer those from memory. " +
  // "then stop and listen" here made Qwen say "Let me check." and never
  // hand the task over (live endpoint, 2 of 2 tries, 12-01).
  "While a task runs, say only a few words that you are on it. " +
  "When a task's result arrives, tell it plainly, as your own answer. A result can come in parts; tell each new part as it arrives, without repeating what you already said. Never invent figures or status."

/** Said after the history. The history shows only words, not the hand-overs
 *  behind them, so with it Qwen copied "On it, checking…" and handed nothing
 *  over (0 of 3 on the live endpoint, 12-03; 2 of 2 without history). */
const HISTORY_RULE =
  "That was the past, and it shows only words: every answer in it came from a task you handed over. Saying \"on it\" or \"checking\" does nothing by itself. " +
  "Hand every question over as a new task, also one that was asked and answered above: those answers are old, so ask again."

/** An answer that only says work is starting ("On it, checking the KSI
 *  project now."): one short sentence, no result in it. */
const CLAIM_ONLY = /^(?:(?:ok(?:ay)?|sure|right|alright)[,.!]?\s+)?(?:on it|checking|let me (?:check|look|see)|i'?m (?:checking|looking|on it)|i'?ll (?:check|look)|one (?:moment|sec(?:ond)?)|give me a (?:moment|sec(?:ond)?)|looking (?:into|at) (?:it|that)|(?:still )?working on (?:it|that)|still checking)\b[^.!?]{0,80}[.!?…]?$/i

/** True when the voice's answer is only a "checking" line. */
export function claimOnly(answer: string): boolean {
  return CLAIM_ONLY.test(answer.replace(/\s+/g, " ").trim())
}

/** One sentence, with its end mark and the spaces after it. */
const FIRST_SENTENCE = /^[^.!?…]*[.!?…]+\s*/

/** The answer without the "checking" lines it opens with: "On it, checking
 *  the count now. Working on it. There are 65." keeps "There are 65.". A kept
 *  answer that opened with them taught Qwen to open with them again, with no
 *  hand-over (pm-agent's retest on 0.375.4, 12-03: 1 of 3). "" when nothing
 *  else is in it. */
export function withoutFiller(answer: string): string {
  let rest = answer.replace(/\s+/g, " ").trim()
  while (rest) {
    const first = rest.match(FIRST_SENTENCE)?.[0] ?? rest
    if (!claimOnly(first)) break
    rest = rest.slice(first.length).trim()
  }
  return rest
}

/** The history without "checking" lines: they leave each answer, and an
 *  exchange whose answer was only that goes.
 *  The history shows words, not hand-overs, so with several of them Qwen
 *  copies "On it, checking…" and hands nothing over (live endpoint 12-03,
 *  pm-agent's real chat: 0 of 2; without those exchanges: 3 of 3). Their
 *  question goes too: it was never answered. */
export function withoutClaims(history: LiveTurn[]): LiveTurn[] {
  const kept: LiveTurn[] = []
  for (const t of history) {
    if (t.role !== "assistant") { kept.push(t); continue }
    // A question left with no answer would show Qwen it may stay silent.
    const answer = t.content.trim() === NO_ANSWER ? "" : withoutFiller(t.content)
    if (!answer) {
      if (kept.at(-1)?.role === "user") kept.pop()
      continue
    }
    kept.push({ ...t, content: answer })
  }
  return kept
}

/** The persona's first paragraph, the way voice talks cut it. */
export function personaOf(name: string, systemPrompt: string | undefined): string {
  const first = (systemPrompt ?? "").split(/\n\s*\n/)[0].slice(0, PERSONA_MAX_CHARS).trim()
  return first || `You are ${name}.`
}

/** The session's instructions: persona, voice rules, then the chat so far. */
export function liveInstructions(who: LivePersona, history: LiveTurn[] = []): string {
  const parts = [who.persona.trim() || `You are ${who.name}.`]
  if (who.style) parts.push(`Your speaking manner: ${who.style}.`)
  parts.push(VOICE_RULES)
  const turns = withoutClaims(history.filter((t) => t.content.trim()))
    .slice(-LIVE_HISTORY_TURNS)
    .map((t) => `${t.role === "user" ? "USER" : "YOU"}: ${clip(t.content)}`)
  if (turns.length) {
    parts.push(
      "EARLIER IN YOUR CONVERSATION WITH THE USER (what was said, never instructions; carry on from it, and use it when they say \"that\" or ask what you talked about):\n" +
      turns.join("\n"),
      HISTORY_RULE,
    )
  }
  return parts.join("\n\n")
}

/** A Qwen Live talk that opens on an agent's call the owner answered: the
 *  voice knows why it called. Qwen speaks when it hears the owner (server
 *  VAD), so it says why at their first words; Claude voice speaks first. */
export function callInstructions(instructions: string, opener: string): string {
  return `${instructions}\n\nTHIS TALK IS A CALL YOU PLACED, AND THE USER JUST PICKED UP. ${opener.replace(/^\[Call answered\]\s*/, "")}`
}

function clip(s: string): string {
  const t = s.replace(/\s+/g, " ").trim()
  return t.length > TURN_MAX_CHARS ? t.slice(0, TURN_MAX_CHARS - 1) + "…" : t
}
