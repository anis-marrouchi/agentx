import Foundation

/// Pure app-matching and document-window selection rules for `Window.swift` (#3778),
/// kept free of live AXUIElement handles so `apps/mac-helper/test.sh` covers them.
enum WindowRules {

    struct Candidate {
        let subrole: String
        let shown: Bool
        let canMinimize: Bool
        let title: String
    }

    /// Exact match first, then case-insensitive fallback so spoken lowercase
    /// ("agentx", "whatsapp") still finds a running app even if an older caller
    /// sends it directly (#3778).
    static func matchApp(_ name: String, in apps: [(localized: String?, bundle: String?)]) -> Int? {
        if let exact = apps.firstIndex(where: { $0.localized == name || $0.bundle == name }) {
            return exact
        }
        return apps.firstIndex(where: {
            $0.localized?.caseInsensitiveCompare(name) == .orderedSame ||
            $0.bundle?.caseInsensitiveCompare(name) == .orderedSame
        })
    }

    /// Pick the front document window, never the floating AgentX orb (#3476, #3778).
    /// The orb reports itself as `AXStandardWindow`, but its `AXMinimized` is not
    /// settable (`canMinimize == false`). Any minimizable standard window wins; if
    /// only the orb is on screen, `minimize` still reaches the "cannot be minimized"
    /// refusal while `maximize`/`fullscreen`/`close` skip the orb entirely.
    static func pickDocumentWindow(_ windows: [Candidate], verb: String) -> Int? {
        let open = windows.enumerated().filter { (_, w) in
            (w.subrole.isEmpty || w.subrole == "AXStandardWindow") && w.shown
        }
        if let doc = open.first(where: { $0.element.canMinimize }) { return doc.offset }
        if verb == "minimize" { return open.first?.offset }
        return open.first(where: { $0.element.title.caseInsensitiveCompare("AgentX orb") != .orderedSame })?.offset
    }
}
