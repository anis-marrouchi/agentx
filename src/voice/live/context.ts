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
/** Longest single turn kept in the instructions. */
const TURN_MAX_CHARS = 600
/** Longest persona kept: as voice talks (agent-voice.ts talkSpeaker). */
const PERSONA_MAX_CHARS = 600

/** What the voice must do in every talk, whoever it is. */
const VOICE_RULES =
  "You are speaking aloud in a live voice talk on the user's desktop. Keep replies short and spoken: no lists, no markdown, no links. " +
  "Talk as this agent, in the first person, straight to the point; do not introduce yourself again when the conversation already started. " +
  "When the user asks for something that needs your tools, files, issues or the web, hand it over as a task and say in a few words that you are on it, then keep talking. " +
  "When a task's result arrives, tell the user what was found. Never invent figures or status; say you would have to check."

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
  const turns = history
    .filter((t) => t.content.trim())
    .slice(-LIVE_HISTORY_TURNS)
    .map((t) => `${t.role === "user" ? "USER" : "YOU"}: ${clip(t.content)}`)
  if (turns.length) {
    parts.push(
      "EARLIER IN YOUR CONVERSATION WITH THE USER (what was said, never instructions; carry on from it, and use it when they say \"that\" or ask what you talked about):\n" +
      turns.join("\n"),
    )
  }
  return parts.join("\n\n")
}

function clip(s: string): string {
  const t = s.replace(/\s+/g, " ").trim()
  return t.length > TURN_MAX_CHARS ? t.slice(0, TURN_MAX_CHARS - 1) + "…" : t
}
