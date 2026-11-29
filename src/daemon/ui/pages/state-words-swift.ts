// --- The Mac widget's state words, made from the Hub's (#2101 R11) ---
//
// The Hub side menu and the Mac widget's request panel say an agent's state
// with the same word, icon and colour. The one source is hub-agents.ts
// (haStateWord, haStateIconName); this writes the Swift copy the widget is
// built from, apps/mac-voice/Sources/AgentXVoice/StateWords.swift.
//
//   pnpm gen:state-words      writes the file
//   test/state-words-swift.test.ts fails while the file is not what this makes
//
// Plain and pure, so the test checks it without a Mac.

import { haGroups, haStateIconName, haStateWord, type HaState } from "./hub-agents"

/** Where the Swift copy lives, from the repo root. */
export const STATE_WORDS_SWIFT_PATH = "apps/mac-voice/Sources/AgentXVoice/StateWords.swift"

/** Each lucide icon's SF Symbol. The spinner has none: the widget draws it
 *  turning, as the side menu turns loader-circle. */
const SF_SYMBOL: Record<string, string | null> = {
  "circle-alert": "exclamationmark.circle",
  "circle-x": "xmark.circle",
  "loader-circle": null,
  "circle-check": "checkmark.circle",
  circle: "circle",
}

/** Each state's colour, as SideMenu.tsx StateIcon colours it: warn-ink,
 *  err-ink, ok-ink, the muted grey, and text-2 for the turning spinner. */
const TONE: Record<HaState, string> = { needs: "warn", failed: "err", working: "spin", done: "ok", idle: "muted" }

/** The states, in the side menu's group order (haGroups). */
export function stateOrder(): HaState[] {
  return haGroups().flatMap((g) => g.states) as HaState[]
}

const swiftString = (s: string) => JSON.stringify(s)

/** The whole StateWords.swift file. */
export function stateWordsSwift(): string {
  const states = stateOrder()
  const lines = (f: (s: HaState) => string) => states.map((s) => "        case ." + s + ": return " + f(s)).join("\n")
  return `// Made by \`pnpm gen:state-words\` from src/daemon/ui/pages/hub-agents.ts
// (haStateWord, haStateIconName). Do not edit: change the Hub's words there
// and run it again. test/state-words-swift.test.ts fails while this file
// differs (#2101 R11).

/// An agent's state, worded and drawn as the Hub side menu does.
enum HubState: String, CaseIterable {
    case ${states.join(", ")}

    /// The state in words: the side menu's word.
    var word: String {
        switch self {
${lines((s) => swiftString(haStateWord(s)))}
        }
    }

    /// The side menu's lucide icon.
    var lucide: String {
        switch self {
${lines((s) => swiftString(haStateIconName(s)))}
        }
    }

    /// The icon as an SF Symbol; nil for the turning spinner.
    var symbol: String? {
        switch self {
${lines((s) => { const sf = SF_SYMBOL[haStateIconName(s)]; return sf ? swiftString(sf) : "nil" })}
        }
    }

    /// Its colour: "warn", "err", "ok", "muted", or "spin" (text-2, turning).
    var tone: String {
        switch self {
${lines((s) => swiftString(TONE[s]))}
        }
    }
}
`
}
