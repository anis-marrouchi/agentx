/// The pill's two forms (#457): full, or reduced. Reduced, the pill is its
/// orb alone, a small circle with no words and no buttons; with the
/// character, it is the character alone, with no speech bubble.
///
/// Which form is chosen, which one shows, and when the full form goes back
/// by itself. The reduced form is a choice (the menu, or voice.startReduced)
/// that the full pill opens over for a while: a click opens it until a turn
/// has run; a call, an answer to read or a caption until that is over. Then
/// it goes back to the reduced form on its own. Free of AppKit, so the
/// tests can drive it.
struct PillForm: Equatable {
    /// The reduced form is the one chosen.
    private(set) var chosen = false
    /// The reduced form shows now.
    private(set) var reduced = false
    /// Open over the reduced form, something has happened since that sends
    /// it back once over: a turn, a call, an answer or a caption.
    private(set) var pending = false
    /// voice.orbTextAlways off (#3573): reduced, the words open over the
    /// orb only while the pointer is on it, so the orb never gets in the
    /// way. A call still opens them by itself: it must not be missed.
    var textOnHover = true
    /// Open over the reduced form because the pointer is on the orb.
    private(set) var peeking = false

    /// Something that happened opens the full pill by itself: a call
    /// always; an answer or a caption only with the text pinned.
    func opensByItself(call: Bool) -> Bool { call || !textOnHover }

    /// The menu or the setting: the reduced form, or the full one, from now on.
    mutating func choose(reduced on: Bool) {
        chosen = on
        reduced = on
        pending = false
        peeking = false
    }

    /// The pointer came onto the orb: its words open over it. True when
    /// the form changed.
    @discardableResult
    mutating func peek() -> Bool {
        guard textOnHover, reduced else { return false }
        reduced = false
        pending = false
        peeking = true
        return true
    }

    /// The pointer left: back to the orb at once, unless a call came
    /// meanwhile (`holding`), which keeps the pill until it is over. True
    /// when the form changed.
    @discardableResult
    mutating func unpeek(holding: Bool) -> Bool {
        guard peeking else { return false }
        peeking = false
        if holding { pending = true; return false }
        reduced = chosen
        pending = false
        return reduced
    }

    /// The full form over the reduced one. A click opens it until a turn
    /// has run; a call, an answer or a caption until it is over. True when
    /// the form changed.
    @discardableResult
    mutating func open(clicked: Bool = false) -> Bool {
        guard reduced else { return false }
        reduced = false
        pending = !clicked
        return true
    }

    /// What is on screen now: `atRest` while idle (or holding
    /// notifications), `holds` while there is something to read or to use:
    /// an answer, the call buttons, a caption. True when the full form
    /// goes back to the reduced one: it is chosen, a turn has run or
    /// something was held since it opened, and that is over.
    @discardableResult
    mutating func rendered(atRest: Bool, holds: Bool) -> Bool {
        // Pointed at, it stays open until the pointer leaves.
        guard chosen, !reduced, !peeking else { return false }
        if !atRest || holds {
            pending = true
            return false
        }
        guard pending else { return false }
        reduced = true
        pending = false
        return true
    }
}
