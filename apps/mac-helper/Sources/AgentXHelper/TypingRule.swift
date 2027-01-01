import Foundation

/// When the person is typing, from nothing but how many keys have gone down
/// (#3941). One key alone is a shortcut or a stray press; two close together
/// are typing, until no key has gone down for a moment.
struct TypingRule {
    static let together: TimeInterval = 1
    static let quiet: TimeInterval = 1.5

    private var count: UInt32?
    private var presses: UInt32 = 0
    private var last: TimeInterval = -.infinity
    private(set) var typing = false

    /// `total`: every key press since login, as macOS counts them.
    mutating func see(total: UInt32, now: TimeInterval) -> Bool {
        let new = count.map { total &- $0 } ?? 0
        count = total
        if new > 0 {
            if now - last > Self.together { presses = 0 }
            presses = min(presses &+ min(new, 2), 2)
            last = now
            if presses >= 2 { typing = true }
        } else if now - last >= Self.quiet {
            typing = false
        }
        return typing
    }

    /// A box an app gave for the text cursor, or nil when it is not one:
    /// empty, endless, or too tall for a line of text.
    static func line(_ box: CGRect) -> CGRect? {
        guard !box.isNull, !box.isInfinite, box.origin.x.isFinite, box.origin.y.isFinite,
              box.width.isFinite, box.height > 2, box.height <= 120 else { return nil }
        return box
    }

    /// The text cursor's box, from what an app answers for the empty range at
    /// the cursor and for the letters beside it. Web pages give the cursor as
    /// it is drawn, with a width. Mac text fields give a box without one, a
    /// line too high, but are right about letters.
    static func caret(empty: CGRect?, before: CGRect?, after: CGRect?) -> CGRect? {
        if let empty, empty.width > 0 { return empty }
        if let after { return CGRect(x: empty?.minX ?? after.minX, y: after.minY, width: 1, height: after.height) }
        guard let empty else { return before.map { CGRect(x: $0.maxX, y: $0.minY, width: 1, height: $0.height) } }
        if let before, abs(before.maxX - empty.minX) <= 1 { return CGRect(x: empty.minX, y: before.minY, width: 1, height: before.height) }
        // An empty last line: this one or the one below it, so both.
        return CGRect(x: empty.minX, y: empty.minY, width: 1, height: empty.height * 2)
    }
}
