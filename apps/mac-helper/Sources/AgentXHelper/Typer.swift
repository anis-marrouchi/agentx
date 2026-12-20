import AppKit

/// Synthetic typing and key presses.
///
/// This is the first verb here that CHANGES something rather than pointing
/// at it, so it is worth being explicit about what that means: these
/// events are indistinguishable from the keyboard to every application,
/// they go wherever focus happens to be, and nothing downstream can tell
/// them from a person. There is no undo.
///
/// Two consequences are built in rather than left to callers. Typing is
/// paced like a hand, so a field with its own debouncing or autocomplete
/// behaves the way it would for a person instead of receiving a paste-like
/// burst it never sees in production. And `submit` is a separate verb from
/// `type`, so committing a form is always its own deliberate call — never
/// a trailing newline that slipped into some text.
enum Typer {

    /// Type text at human cadence.
    ///
    /// CGEventKeyboardSetUnicodeString rather than keycodes: keycodes are
    /// layout-dependent, so the same call produces different characters on
    /// an AZERTY machine, and this host is French.
    static func type(_ text: String, wpm: Double = 260) {
        // A character every ~46ms at 260wpm — brisk but visibly typed, so
        // someone watching a lesson can read along.
        let base = 60.0 / (wpm * 5.0)
        let source = CGEventSource(stateID: .combinedSessionState)

        for ch in text {
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
            else { continue }
            var utf16 = Array(String(ch).utf16)
            down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)

            // Jitter, and a longer pause after a space — real typing is
            // bursty at word boundaries, and a metronome is the tell.
            var delay = base * Double.random(in: 0.65...1.45)
            if ch == " " { delay += base * 0.9 }
            Thread.sleep(forTimeInterval: delay)
        }
    }

    /// Named keys, for the things typing cannot express.
    private static let keyCodes: [String: CGKeyCode] = [
        "return": 36, "enter": 36, "tab": 48, "space": 49,
        "delete": 51, "escape": 53, "esc": 53,
        "left": 123, "right": 124, "down": 125, "up": 126,
        "home": 115, "pageup": 116, "forwarddelete": 117, "end": 119, "pagedown": 121,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
        "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
        // Punctuation by its place on a US/ABC keyboard. "plus" is = with shift.
        "=": 24, "plus": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41,
        "\\": 42, "/": 44, "`": 50,
        "capslock": 57, "help": 114, "insert": 114,
        "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
        "keypad0": 82, "keypad1": 83, "keypad2": 84, "keypad3": 85, "keypad4": 86,
        "keypad5": 87, "keypad6": 88, "keypad7": 89, "keypad8": 91, "keypad9": 92,
        "keypad.": 65, "keypad*": 67, "keypad+": 69, "keypadclear": 71, "keypad/": 75,
        "keypadenter": 76, "keypad-": 78, "keypad=": 81,
        // A modifier on its own, pressed or held (#3457: "hold shift").
        "cmd": 55, "command": 55, "shift": 56, "alt": 58, "option": 58, "opt": 58,
        "ctrl": 59, "control": 59, "fn": 63,
        "rightcmd": 54, "rightshift": 60, "rightalt": 61, "rightoption": 61, "rightctrl": 62,
    ]

    /// The flag a modifier key sets while it is down.
    private static let modifierKeyFlags: [CGKeyCode: CGEventFlags] = [
        55: .maskCommand, 54: .maskCommand, 56: .maskShift, 60: .maskShift,
        58: .maskAlternate, 61: .maskAlternate, 59: .maskControl, 62: .maskControl,
        63: .maskSecondaryFn, 57: .maskAlphaShift,
    ]

    /// Keys a real keyboard marks as function keys; system shortcuts such
    /// as ctrl+arrow (Spaces) are not seen without the mark.
    private static let functionKeys: Set<CGKeyCode> = [
        96, 97, 98, 99, 100, 101, 103, 109, 111, 115, 116, 117, 118, 119, 120, 121, 122,
        123, 124, 125, 126,
    ]

    private static let modifierCodes: [(CGEventFlags, CGKeyCode)] = [
        (.maskCommand, 55), (.maskShift, 56), (.maskAlternate, 58), (.maskControl, 59),
    ]

    /// Modifier names accepted by `key` and the click verbs.
    static let modifierFlags: [String: CGEventFlags] = [
        "cmd": .maskCommand, "command": .maskCommand,
        "shift": .maskShift,
        "opt": .maskAlternate, "option": .maskAlternate, "alt": .maskAlternate,
        "ctrl": .maskControl, "control": .maskControl,
        "fn": .maskSecondaryFn,
    ]

    static func flags(from names: [String]) -> CGEventFlags {
        var f = CGEventFlags()
        for n in names { if let m = modifierFlags[n.lowercased()] { f.insert(m) } }
        return f
    }

    /// The key code for a name; nil when the key is unknown.
    static func code(_ name: String) -> CGKeyCode? { keyCodes[name.lowercased()] ?? letterCode(name) }

    /// Press a named key with optional modifiers, e.g. cmd+a. `hold` is
    /// how long the key stays down, in seconds: a press and hold (#3457).
    /// Synthetic keys do not repeat while held; a repeat is a key burst.
    /// `pid` sends it to that app instead of to whatever has focus. Waits
    /// are `Burst.wait`: `Thread.sleep` ran 3-4 times long here.
    static func press(_ name: String, modifiers: [String] = [], hold: TimeInterval = 0.025, pid: pid_t? = nil) -> Bool {
        guard let code = code(name) else { return false }
        let source = CGEventSource(stateID: .combinedSessionState)
        var mods = flags(from: modifiers)
        if name.lowercased() == "plus" { mods.insert(.maskShift) }
        func post(_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags, gap: TimeInterval = 0.012) {
            let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
            e?.flags = flags
            if let pid { e?.postToPid(pid) } else { e?.post(tap: .cghidEventTap) }
            Burst.wait(gap)
        }
        // The modifiers go down and up as keys of their own: the app
        // switcher waits to see cmd released.
        // A modifier alone: down with its flag, up without (#3457).
        if let own = modifierKeyFlags[code] {
            post(code, true, mods.union(own), gap: hold)
            post(code, false, mods, gap: 0)
            return true
        }
        var held = CGEventFlags()
        let used = modifierCodes.filter { mods.contains($0.0) }
        for (flag, key) in used { held.insert(flag); post(key, true, held) }
        var own = mods
        if functionKeys.contains(code) { own.insert(.maskSecondaryFn) }
        if (123...126).contains(code) { own.insert(.maskNumericPad) }
        post(code, true, own, gap: hold)
        post(code, false, own, gap: used.isEmpty ? 0 : 0.012)
        for (flag, key) in used.reversed() { held.remove(flag); post(key, false, held) }
        return true
    }

    /// Single letters, digits, comma and period, so `key --name a --mod cmd` works.
    private static func letterCode(_ name: String) -> CGKeyCode? {
        let map: [Character: CGKeyCode] = [
            "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
            "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
            "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
            "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
            ",": 43, ".": 47,
        ]
        guard name.count == 1, let ch = name.lowercased().first else { return nil }
        return map[ch]
    }

    // MARK: Mouse

    /// A mouse button by name (#3457): left, right, middle, and the side
    /// buttons back (4) and forward (5). Nil when the name is unknown.
    struct Button {
        let cg: CGMouseButton
        let down: CGEventType, up: CGEventType, dragged: CGEventType
    }

    static let buttonNames = ["left", "right", "middle", "back", "forward"]

    static func button(_ name: String) -> Button? {
        switch name.lowercased() {
        case "left": return Button(cg: .left, down: .leftMouseDown, up: .leftMouseUp, dragged: .leftMouseDragged)
        case "right": return Button(cg: .right, down: .rightMouseDown, up: .rightMouseUp, dragged: .rightMouseDragged)
        case "middle": return Button(cg: .center, down: .otherMouseDown, up: .otherMouseUp, dragged: .otherMouseDragged)
        case "back": return Button(cg: CGMouseButton(rawValue: 3)!, down: .otherMouseDown, up: .otherMouseUp, dragged: .otherMouseDragged)
        case "forward": return Button(cg: CGMouseButton(rawValue: 4)!, down: .otherMouseDown, up: .otherMouseUp, dragged: .otherMouseDragged)
        default: return nil
        }
    }

    /// One mouse event of `b`, its button number set for the side buttons.
    static func mouseEvent(_ source: CGEventSource?, _ type: CGEventType, _ at: CGPoint, _ b: Button, _ mods: CGEventFlags) -> CGEvent? {
        let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: b.cg)
        e?.setIntegerValueField(.mouseEventButtonNumber, value: Int64(b.cg.rawValue))
        e?.flags = mods
        return e
    }

    /// Click where the cursor already is.
    ///
    /// Separate from `point` on purpose: point is safe to run against
    /// anything, and keeping the click a distinct call means nothing
    /// clicks merely because it was located.
    static func click(button: String = "left", clicks: Int = 1, modifiers: [String] = []) {
        let p = CGEvent(source: nil)?.location ?? .zero
        let source = CGEventSource(stateID: .combinedSessionState)
        arrive(at: p, source: source)
        let b = Typer.button(button) ?? Typer.button("left")!
        let mods = flags(from: modifiers)

        for i in 1...max(1, clicks) {
            let down = mouseEvent(source, b.down, p, b, mods)
            let up = mouseEvent(source, b.up, p, b, mods)
            // clickState is what makes the OS read two clicks as a
            // double-click rather than two separate ones.
            down?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
            up?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
            down?.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: Double.random(in: 0.05...0.09))
            up?.post(tap: .cghidEventTap)
            // Inside the system double-click interval, or the second click
            // starts a new sequence.
            if i < clicks { Thread.sleep(forTimeInterval: 0.08) }
        }
    }

    /// Press a mouse button where the cursor is and keep it down for
    /// `seconds`, with modifiers held: a long press (#3457).
    static func hold(button: String = "left", seconds: Double, modifiers: [String] = []) {
        let p = CGEvent(source: nil)?.location ?? .zero
        let source = CGEventSource(stateID: .combinedSessionState)
        let b = Typer.button(button) ?? Typer.button("left")!
        let mods = flags(from: modifiers)
        let down = mouseEvent(source, b.down, p, b, mods)
        let up = mouseEvent(source, b.up, p, b, mods)
        arrive(at: p, source: source)
        down?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: max(0.05, seconds))
        up?.post(tap: .cghidEventTap)
    }

    /// Scroll by wheel units at the cursor. Negative dy scrolls down.
    /// `modifiers` are held on every wheel event: ctrl+wheel zooms a map or
    /// a canvas, shift+wheel scrolls sideways (#3457). `trackpad` sends it
    /// as a two-finger swipe does: continuous, with began, changed and
    /// ended phases, which momentum views and gesture readers wait for.
    static func scroll(dx: Int32 = 0, dy: Int32 = 0, steps: Int = 10, modifiers: [String] = [], trackpad: Bool = false) {
        let source = CGEventSource(stateID: .combinedSessionState)
        let mods = flags(from: modifiers)
        var phase: Int64 = 1 // began
        // Broken into steps with easing: one large wheel event jumps, and
        // momentum-scrolling views ignore it entirely.
        let n = max(1, steps)
        for i in 1...n {
            let t = Double(i) / Double(n)
            let ease = 1 - pow(1 - t, 2)
            let prev = Double(i - 1) / Double(n)
            let prevEase = 1 - pow(1 - prev, 2)
            let stepY = Int32((Double(dy) * (ease - prevEase)).rounded())
            let stepX = Int32((Double(dx) * (ease - prevEase)).rounded())
            if stepX == 0 && stepY == 0 { continue }
            let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel,
                            wheelCount: 2, wheel1: stepY, wheel2: stepX, wheel3: 0)
            if !mods.isEmpty { e?.flags = mods }
            if trackpad {
                e?.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
                e?.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
                phase = 2 // changed
            }
            e?.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: 0.016)
        }
        if trackpad {
            let end = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: 0, wheel2: 0, wheel3: 0)
            if !mods.isEmpty { end?.flags = mods }
            end?.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
            end?.setIntegerValueField(.scrollWheelEventScrollPhase, value: 4) // ended
            end?.post(tap: .cghidEventTap)
        }
    }

    /// Press at the current point, move, release. Used for sliders,
    /// reordering and selection.
    /// `modifiers` stay held the whole way: option-drag copies, shift-drag
    /// keeps a line straight (#3457).
    /// `button` is any of `buttonNames`: a middle-drag orbits a 3D view.
    static func drag(to target: CGPoint, durationSeconds: Double = 0.6, modifiers: [String] = [], button: String = "left") {
        let from = CGEvent(source: nil)?.location ?? target
        let source = CGEventSource(stateID: .combinedSessionState)
        let mods = flags(from: modifiers)
        let b = Typer.button(button) ?? Typer.button("left")!
        func post(_ type: CGEventType, _ at: CGPoint) {
            mouseEvent(source, type, at, b, mods)?.post(tap: .cghidEventTap)
        }
        arrive(at: from, source: source)
        post(b.down, from)
        Thread.sleep(forTimeInterval: 0.06)

        let steps = max(12, Int(durationSeconds * 90))
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            let e = 10 * pow(t, 3) - 15 * pow(t, 4) + 6 * pow(t, 5)
            let p = CGPoint(x: from.x + (target.x - from.x) * e,
                            y: from.y + (target.y - from.y) * e)
            post(b.dragged, p)
            Thread.sleep(forTimeInterval: durationSeconds / Double(steps))
        }
        post(b.up, target)
    }

    /// Press at the first point, move through each in turn, release at the
    /// last: a stroke on a canvas (#3603). One call, so the button is never
    /// left down between calls.
    static func drag(through points: [CGPoint], modifiers: [String] = [], button: String = "left") {
        guard let first = points.first, let last = points.last else { return }
        let source = CGEventSource(stateID: .combinedSessionState)
        let mods = flags(from: modifiers)
        let b = Typer.button(button) ?? Typer.button("left")!
        func post(_ type: CGEventType, _ at: CGPoint) {
            mouseEvent(source, type, at, b, mods)?.post(tap: .cghidEventTap)
        }
        arrive(at: first, source: source)
        post(b.down, first)
        Thread.sleep(forTimeInterval: 0.06)
        var from = first
        for to in points.dropFirst() {
            // About one event per 4 points of travel, so the app sees a line.
            let steps = max(2, min(60, Int(hypot(to.x - from.x, to.y - from.y) / 4)))
            for i in 1...steps {
                let t = Double(i) / Double(steps)
                post(b.dragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t))
                Thread.sleep(forTimeInterval: 0.008)
            }
            from = to
        }
        post(b.up, last)
    }

    /// Tell the app the pointer is here before a press. A warp alone sends
    /// no move event, and a web canvas (Chili3D, 12-20) aims its next press
    /// at the last move it saw, so the press went nowhere.
    static func arrive(at p: CGPoint, source: CGEventSource?) {
        CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?
            .post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
    }

    /// One step of a press done in parts (#3457): `down` or `up` at `at`,
    /// or `move` to it. A move with a button down is a drag, in steps so
    /// the app sees a line rather than a jump.
    static func mouse(_ step: String, at: CGPoint, button: String = "left", modifiers: [String] = []) {
        let source = CGEventSource(stateID: .combinedSessionState)
        let mods = flags(from: modifiers)
        let b = Typer.button(button) ?? Typer.button("left")!
        let (cg, downT, upT, dragT) = (b.cg, b.down, b.up, b.dragged)
        func post(_ type: CGEventType, _ p: CGPoint) {
            mouseEvent(source, type, p, b, mods)?.post(tap: .cghidEventTap)
        }
        switch step {
        case "down":
            arrive(at: at, source: source)
            post(downT, at)
        case "up":
            post(upT, at)
        default:
            let from = CGEvent(source: nil)?.location ?? at
            let held = CGEventSource.buttonState(.combinedSessionState, button: cg)
            let steps = max(1, min(60, Int(hypot(at.x - from.x, at.y - from.y) / 4)))
            for i in 1...steps {
                let t = Double(i) / Double(steps)
                post(held ? dragT : .mouseMoved, CGPoint(x: from.x + (at.x - from.x) * t, y: from.y + (at.y - from.y) * t))
                Thread.sleep(forTimeInterval: 0.008)
            }
        }
    }
}
