// Made by `pnpm gen:state-words` from src/daemon/ui/pages/hub-agents.ts
// (haStateWord, haStateIconName). Do not edit: change the Hub's words there
// and run it again. test/state-words-swift.test.ts fails while this file
// differs (#2101 R11).

/// An agent's state, worded and drawn as the Hub side menu does.
enum HubState: String, CaseIterable {
    case needs, failed, working, done, idle

    /// The state in words: the side menu's word.
    var word: String {
        switch self {
        case .needs: return "Waiting on you"
        case .failed: return "Failed"
        case .working: return "Working"
        case .done: return "Done"
        case .idle: return "Idle"
        }
    }

    /// The side menu's lucide icon.
    var lucide: String {
        switch self {
        case .needs: return "circle-alert"
        case .failed: return "circle-x"
        case .working: return "loader-circle"
        case .done: return "circle-check"
        case .idle: return "circle"
        }
    }

    /// The icon as an SF Symbol; nil for the turning spinner.
    var symbol: String? {
        switch self {
        case .needs: return "exclamationmark.circle"
        case .failed: return "xmark.circle"
        case .working: return nil
        case .done: return "checkmark.circle"
        case .idle: return "circle"
        }
    }

    /// Its colour: "warn", "err", "ok", "muted", or "spin" (text-2, turning).
    var tone: String {
        switch self {
        case .needs: return "warn"
        case .failed: return "err"
        case .working: return "spin"
        case .done: return "ok"
        case .idle: return "muted"
        }
    }
}
