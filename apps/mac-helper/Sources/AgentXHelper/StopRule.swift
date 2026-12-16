import Foundation

/// When the person's own hands mean "stop" (#3382): Esc twice in quick
/// succession, or touching the mouse while the agent acts.
///
/// Pure logic over the events it is given and their times, so it is
/// testable without a screen. Only the person's own events come in here:
/// the caller drops what the agent posted itself (see InputGuard).
struct StopRule {
    /// Which gestures stop. Both off: nothing does.
    var esc = false
    var mouse = false
    /// The second Esc must come within this of the first.
    var escWindow: TimeInterval = 0.6
    /// Pointer travel, in points, within `moveWindow` that counts as a
    /// touch. A desk knock moves it a few points; a hand moves it more.
    var moveDistance: Double = 40
    var moveWindow: TimeInterval = 0.5

    private var lastEsc: TimeInterval?
    private var travel = 0.0
    private var travelSince: TimeInterval = 0

    init(esc: Bool = false, mouse: Bool = false) {
        self.esc = esc
        self.mouse = mouse
    }

    enum Input {
        case escape(repeat: Bool)
        case moved(dx: Double, dy: Double)
        /// A click or a scroll: a touch on its own.
        case pressed
    }

    /// "esc" or "mouse" when this event stops the agent, else nil.
    mutating func feed(_ input: Input, at t: TimeInterval) -> String? {
        switch input {
        case .escape(let isRepeat):
            guard esc, !isRepeat else { return nil }
            if let last = lastEsc, t - last <= escWindow { lastEsc = nil; return "esc" }
            lastEsc = t
            return nil
        case .moved(let dx, let dy):
            guard mouse else { return nil }
            if t - travelSince > moveWindow { travel = 0; travelSince = t }
            travel += (dx * dx + dy * dy).squareRoot()
            if travel >= moveDistance { travel = 0; return "mouse" }
            return nil
        case .pressed:
            return mouse ? "mouse" : nil
        }
    }
}
