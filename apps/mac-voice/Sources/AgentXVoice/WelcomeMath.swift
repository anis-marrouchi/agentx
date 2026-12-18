import Foundation

/// First open (#3428): what the welcome window says and in what order,
/// which permission is next, and where the dry run's pointer is at each
/// moment. Foundation only, so the tests can count on it.
enum WelcomeMath {
    enum Grant: String, CaseIterable {
        case microphone, accessibility, screen
    }

    struct Step: Equatable {
        let grant: Grant
        let title: String
        /// Who gets the switch and why, in one line.
        let why: String
        /// The System Settings pane.
        let pane: String
        /// macOS applies the switch only to a fresh start of the app.
        let reopen: Bool
    }

    static let steps: [Step] = [
        Step(grant: .microphone, title: "Microphone",
             why: "AgentX Voice hears you only while you hold the talk key.",
             pane: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
             reopen: false),
        Step(grant: .accessibility, title: "Accessibility",
             why: "AgentX Helper clicks and types for you when you ask.",
             pane: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
             reopen: false),
        Step(grant: .screen, title: "Screen Recording",
             why: "AgentX Helper reads the screen to find what you name.",
             pane: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
             reopen: true),
    ]

    /// The first step not yet allowed, in order; nil when all are.
    static func next(_ allowed: [Grant: Bool]) -> Grant? {
        steps.first { allowed[$0.grant] != true }?.grant
    }

    /// Opened at launch until the person presses Done: a Quit & Reopen
    /// comes back to the step it left.
    static func showAtLaunch(done: Bool) -> Bool { !done }

    /// The talk key as words: "opt+space" → "Hold ⌥ Space".
    static func talkLine(_ display: String) -> String { "Hold \(display), speak, let go." }

    /// What is sent, to whom. Plain words, one row each.
    static let privacy: [(what: String, where: String)] = [
        ("Your voice", "Turned into text on this Mac, or by ElevenLabs if you add an ElevenLabs key."),
        ("Your words", "Go to AgentX on this Mac, which sends them to your agent's model provider."),
        ("Your screen", "Read on this Mac only when you ask for something on it; the model sees what is read."),
        ("Answers", "Spoken by macOS, or by ElevenLabs for an agent set to use it."),
        ("See it work", "Stays on this Mac, sends nothing and clicks nothing."),
    ]

    // MARK: Dry run

    /// One stop of the dry run: a point in screen coordinates, as AppKit
    /// counts them (from the bottom left), and the caption shown there.
    struct Stop: Equatable {
        let x: Double
        let y: Double
        let caption: String
    }

    /// Seconds to glide to a stop, and to rest at it.
    static let glide = 0.7
    static let rest = 1.8

    /// The dry run's stops on a screen `frame` (x, y, width, height, the
    /// visible area: no menu bar, no Dock), ending at `button`: the menu
    /// bar, the Dock, the middle, then the window's own button.
    static func stops(frame: (x: Double, y: Double, w: Double, h: Double), button: (x: Double, y: Double), talk: String) -> [Stop] {
        // The menu bar is just above the visible area's top edge.
        let top = frame.y + frame.h
        return [
            Stop(x: frame.x + frame.w - 220, y: top + 10, caption: "I live up here, in the menu bar."),
            Stop(x: frame.x + frame.w / 2, y: frame.y + 24, caption: "Say \u{201C}open Notes\u{201D} and I open it by name."),
            Stop(x: frame.x + frame.w / 2, y: frame.y + frame.h / 2, caption: "\(talk) Then I act."),
            Stop(x: button.x, y: button.y, caption: "I point before I click. Dry run: nothing is clicked."),
        ]
    }

    /// Total length of a dry run with `n` stops.
    static func duration(stops n: Int) -> Double { Double(n) * (glide + rest) }

    /// Where the pointer is `t` seconds in, starting from `start`, and the
    /// caption to show (nil while gliding). Past the end: the last stop.
    static func at(_ t: Double, start: (x: Double, y: Double), stops: [Stop]) -> (x: Double, y: Double, caption: String?) {
        guard let last = stops.last else { return (start.x, start.y, nil) }
        var from = start
        var t = max(0, t)
        for stop in stops {
            if t < glide {
                let k = ease(t / glide)
                return (from.x + (stop.x - from.x) * k, from.y + (stop.y - from.y) * k, nil)
            }
            t -= glide
            if t < rest { return (stop.x, stop.y, stop.caption) }
            t -= rest
            from = (stop.x, stop.y)
        }
        return (last.x, last.y, last.caption)
    }

    /// Ease out, cubic: quick off the mark, soft landing.
    static func ease(_ k: Double) -> Double {
        let c = min(1, max(0, k))
        return 1 - pow(1 - c, 3)
    }
}
