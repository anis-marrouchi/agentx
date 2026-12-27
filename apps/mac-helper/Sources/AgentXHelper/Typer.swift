import AppKit

/// Synthetic typing and key presses.
///
/// This is the first verb here that CHANGES something rather than pointing
/// at it, so it is worth being explicit about what that means: these
/// events are indistinguishable from the keyboard to every application,
/// they go wherever focus happens to be, and nothing downstream can tell
/// them from a person. There is no undo.
///
/// Two consequences are built in rather than left to callers. Typing goes
/// one character at a time, so a field with its own autocomplete sees keys
/// instead of a paste; how fast is `TypePace`. And `submit` is a separate verb from
/// `type`, so committing a form is always its own deliberate call — never
/// a trailing newline that slipped into some text.
enum Typer {

    /// Type text, `wpm` words of five characters a minute.
    ///
    /// CGEventKeyboardSetUnicodeString rather than keycodes: keycodes are
    /// layout-dependent, so the same call produces different characters on
    /// an AZERTY machine, and this host is French.
    /// `softBreaks`: a new line is pressed as Shift+Return, a line break
    /// that sends nowhere (#3880).
    static func type(_ text: String, wpm: Double = TypePace.task, softBreaks: Bool = false) {
        let source = CGEventSource(stateID: .combinedSessionState)

        for ch in text {
            if softBreaks, ch.isNewline {
                _ = press("return", modifiers: ["shift"])
                Burst.wait(TypePace.delay(after: ch, wpm: wpm, jitter: .random(in: TypePace.jitter)))
                continue
            }
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
            else { continue }
            var utf16 = TypePace.units(ch)
            down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)

            // Burst.wait: Thread.sleep runs 3-4 times long here.
            Burst.wait(TypePace.delay(after: ch, wpm: wpm, jitter: .random(in: TypePace.jitter)))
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
        // Every other key on a full keyboard (#3457): caps lock, a
        // modifier on its own, F13-F20, help/insert and the keypad.
        "capslock": 57, "help": 114, "insert": 114,
        "cmd": 55, "command": 55, "rightcmd": 54, "shift": 56, "rightshift": 60,
        "alt": 58, "opt": 58, "option": 58, "rightalt": 61, "ctrl": 59, "control": 59, "rightctrl": 62,
        "fn": 63,
        "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
        "keypad0": 82, "keypad1": 83, "keypad2": 84, "keypad3": 85, "keypad4": 86,
        "keypad5": 87, "keypad6": 88, "keypad7": 89, "keypad8": 91, "keypad9": 92,
        "keypaddecimal": 65, "keypadmultiply": 67, "keypadplus": 69, "keypadclear": 71,
        "keypaddivide": 75, "keypadenter": 76, "keypadminus": 78, "keypadequals": 81,
    ]

    /// The keys over the function row: volume, brightness, media and the
    /// keyboard light. They are system events, not key codes (NX_KEYTYPE).
    private static let mediaKeys: [String: Int] = [
        "volumeup": 0, "volumedown": 1, "brightnessup": 2, "brightnessdown": 3, "mute": 7,
        "playpause": 16, "nexttrack": 17, "previoustrack": 18,
        "keyboardlightup": 21, "keyboardlightdown": 22,
    ]

    private static let keypadCodes: Set<CGKeyCode> = [65, 67, 69, 71, 75, 76, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92]

    /// A modifier key's own flag, so a lone shift goes down as shift.
    private static let modifierOfCode: [CGKeyCode: CGEventFlags] = [
        55: .maskCommand, 54: .maskCommand, 56: .maskShift, 60: .maskShift,
        58: .maskAlternate, 61: .maskAlternate, 59: .maskControl, 62: .maskControl,
        57: .maskAlphaShift, 63: .maskSecondaryFn,
    ]

    /// Whether the helper can press this key at all.
    static func known(_ name: String) -> Bool { key(name, mods: []) != nil || mediaKeys[name.lowercased()] != nil }

    /// Press a media key: down, then up, as the keyboard sends it.
    private static func media(_ key: Int) {
        for down in [true, false] {
            let state = down ? 0xa : 0xb
            NSEvent.otherEvent(with: .systemDefined, location: .zero,
                               modifierFlags: NSEvent.ModifierFlags(rawValue: UInt(state << 8)),
                               timestamp: 0, windowNumber: 0, context: nil, subtype: 8,
                               data1: (key << 16) | (state << 8), data2: -1)?
                .cgEvent?.post(tap: .cghidEventTap)
            Burst.wait(0.02)
        }
    }

    /// Keys a real keyboard marks as function keys; system shortcuts such
    /// as ctrl+arrow (Spaces) are not seen without the mark.
    private static let functionKeys: Set<CGKeyCode> = [
        96, 97, 98, 99, 100, 101, 103, 109, 111, 115, 116, 117, 118, 119, 120, 121, 122,
        123, 124, 125, 126, 105, 107, 113, 106, 64, 79, 80, 90, 114,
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

    /// The key for a name in the layout in use, with the modifiers its
    /// character needs there (#3752); nil when no key has it.
    static func key(_ name: String, mods: CGEventFlags) -> (code: CGKeyCode, mods: CGEventFlags)? {
        let n = name.lowercased()
        guard let ch = n == "plus" ? "+" : n.first, n == "plus" || n.count == 1 else { return code(n).map { ($0, mods) } }
        let layouts = KeyLayout.active()
        // No layout to read: the US places, as before.
        guard !layouts.isEmpty else { return code(n).map { ($0, n == "plus" ? mods.union(.maskShift) : mods) } }
        return KeyLayout.press(ch, mods: mods, in: layouts)
    }

    /// The key code for a name by its place on a US keyboard; nil when the
    /// key is unknown. Keys held with no cmd, ctrl or alt use it: games read
    /// W, A, S, D by place.
    static func code(_ name: String) -> CGKeyCode? { keyCodes[name.lowercased()] ?? letterCode(name) }

    /// Press a named key with optional modifiers, e.g. cmd+a. `hold` is
    /// how long the key stays down, in seconds: a press and hold (#3457).
    /// Synthetic keys do not repeat while held; a repeat is a key burst.
    /// `pid` sends it to that app instead of to whatever has focus. Waits
    /// are `Burst.wait`: `Thread.sleep` ran 3-4 times long here.
    static func press(_ name: String, modifiers: [String] = [], hold: TimeInterval = 0.025, pid: pid_t? = nil) -> Bool {
        if let m = mediaKeys[name.lowercased()] { media(m); return true }
        guard let (code, mods) = key(name, mods: flags(from: modifiers)) else { return false }
        let source = CGEventSource(stateID: .combinedSessionState)
        func post(_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags, gap: TimeInterval = 0.012) {
            let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
            e?.flags = flags
            if let pid { e?.postToPid(pid) } else { e?.post(tap: .cghidEventTap) }
            Burst.wait(gap)
        }
        // The modifiers go down and up as keys of their own: the app
        // switcher waits to see cmd released.
        var held = CGEventFlags()
        let used = modifierCodes.filter { mods.contains($0.0) }
        for (flag, key) in used { held.insert(flag); post(key, true, held) }
        let own = mods.union(marks(code))
        post(code, true, own.union(modifierOfCode[code] ?? []), gap: hold)
        post(code, false, own, gap: used.isEmpty ? 0 : 0.012)
        for (flag, key) in used.reversed() { held.remove(flag); post(key, false, held) }
        return true
    }

    /// The flags a real keyboard puts on this key by itself.
    private static func marks(_ code: CGKeyCode) -> CGEventFlags {
        var f = CGEventFlags()
        if functionKeys.contains(code) { f.insert(.maskSecondaryFn) }
        if (123...126).contains(code) || keypadCodes.contains(code) { f.insert(.maskNumericPad) }
        return f
    }

    /// One held key (#3718) going down or coming up, with the modifiers
    /// held beside it. No wait: `Held` decides the pace.
    static func heldKey(_ name: String, code: CGKeyCode? = nil, down: Bool, mods: [String], pid: pid_t?) {
        guard let code = code ?? self.code(name) else { return }
        var f = flags(from: mods).union(marks(code))
        if name.lowercased() == "plus" { f.insert(.maskShift) }
        if down { f.formUnion(modifierOfCode[code] ?? []) }
        let e = CGEvent(keyboardEventSource: CGEventSource(stateID: .combinedSessionState), virtualKey: code, keyDown: down)
        e?.flags = f
        if let pid { e?.postToPid(pid) } else { e?.post(tap: .cghidEventTap) }
    }

    /// One held mouse button (#3718) going down or coming up, at a point
    /// or where the pointer is.
    static func heldButton(_ name: String, down: Bool, at: CGPoint?, mods: [String]) {
        guard let b = button(name) else { return }
        let source = CGEventSource(stateID: .combinedSessionState)
        let p = at ?? CGEvent(source: nil)?.location ?? .zero
        if down, at != nil { arrive(at: p, source: source) }
        post(down ? b.down : b.up, p, b, flags(from: mods), source: source)
    }

    /// One small pointer move with whatever is held (#3718): to a point, or
    /// by dx,dy. The event also carries the distance itself, which is what a
    /// game reads when it keeps the pointer in place.
    static func heldMove(to: CGPoint?, dx: Double, dy: Double, button name: String?, mods: [String]) {
        guard let from = CGEvent(source: nil)?.location else { return }
        let p = to ?? Pointer.awayFromCorners(CGPoint(x: from.x + dx, y: from.y + dy), from: from)
        let b = name.flatMap { button($0) }
        let e = CGEvent(mouseEventSource: CGEventSource(stateID: .combinedSessionState), mouseType: b?.dragged ?? .mouseMoved,
                        mouseCursorPosition: p, mouseButton: b?.cg ?? .left)
        if let b { e?.setIntegerValueField(.mouseEventButtonNumber, value: b.number) }
        e?.setIntegerValueField(.mouseEventDeltaX, value: Int64(dx.rounded()))
        e?.setIntegerValueField(.mouseEventDeltaY, value: Int64(dy.rounded()))
        e?.flags = flags(from: mods)
        e?.post(tap: .cghidEventTap)
    }

    /// Half a press (#3457): the key (and its modifiers) `down` and left
    /// there, or let `up`, so it is held across other actions, like space
    /// held to pan while the mouse drags. A media key has no halves.
    static func step(_ name: String, modifiers: [String] = [], down: Bool, pid: pid_t? = nil) -> Bool {
        guard let (code, mods) = key(name, mods: flags(from: modifiers)) else { return false }
        let source = CGEventSource(stateID: .combinedSessionState)
        let used = modifierCodes.filter { mods.contains($0.0) }
        func post(_ code: CGKeyCode, _ isDown: Bool, _ flags: CGEventFlags) {
            let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: isDown)
            e?.flags = flags
            if let pid { e?.postToPid(pid) } else { e?.post(tap: .cghidEventTap) }
            Burst.wait(0.012)
        }
        let own = mods.union(modifierOfCode[code] ?? [])
        if down {
            var held = CGEventFlags()
            for (flag, key) in used { held.insert(flag); post(key, true, held) }
            post(code, true, own)
        } else {
            post(code, false, mods)
            var held = mods
            for (flag, key) in used.reversed() { held.remove(flag); post(key, false, held) }
        }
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

    /// A mouse button's events. Back and forward are the side buttons
    /// (numbers 3 and 4), sent as "other" button events like the middle one.
    struct Button {
        let number: Int64
        let down: CGEventType, up: CGEventType, dragged: CGEventType
        var cg: CGMouseButton { number == 0 ? .left : number == 1 ? .right : .center }
    }

    /// The buttons every mouse verb takes (#3457).
    static let buttonNames = ["left", "right", "middle", "back", "forward"]

    static func button(_ name: String) -> Button? {
        switch name.lowercased() {
        case "left": return Button(number: 0, down: .leftMouseDown, up: .leftMouseUp, dragged: .leftMouseDragged)
        case "right": return Button(number: 1, down: .rightMouseDown, up: .rightMouseUp, dragged: .rightMouseDragged)
        case "middle": return Button(number: 2, down: .otherMouseDown, up: .otherMouseUp, dragged: .otherMouseDragged)
        case "back": return Button(number: 3, down: .otherMouseDown, up: .otherMouseUp, dragged: .otherMouseDragged)
        case "forward": return Button(number: 4, down: .otherMouseDown, up: .otherMouseUp, dragged: .otherMouseDragged)
        default: return nil
        }
    }

    /// One mouse event of `b`, with its button number and modifiers.
    private static func post(_ type: CGEventType, _ at: CGPoint, _ b: Button, _ mods: CGEventFlags,
                             source: CGEventSource?, clickState: Int64? = nil) {
        let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: b.cg)
        e?.setIntegerValueField(.mouseEventButtonNumber, value: b.number)
        // clickState is what makes the OS read two clicks as a
        // double-click rather than two separate ones.
        if let clickState { e?.setIntegerValueField(.mouseEventClickState, value: clickState) }
        e?.flags = mods
        e?.post(tap: .cghidEventTap)
    }

    private static let left = button("left")!

    /// Click where the cursor already is.
    ///
    /// Separate from `point` on purpose: point is safe to run against
    /// anything, and keeping the click a distinct call means nothing
    /// clicks merely because it was located.
    /// `quick` (#3626): one frame for the move and a short press, the
    /// resident helper's pace; Burst.wait, as Thread.sleep runs long.
    static func click(button name: String = "left", clicks: Int = 1, modifiers: [String] = [], quick: Bool = false) {
        let p = CGEvent(source: nil)?.location ?? .zero
        let source = CGEventSource(stateID: .combinedSessionState)
        // p is where the cursor already is; quick keeps the move only so
        // the app sees a hover before the press.
        arrive(at: p, source: source, settle: quick ? 0.005 : 0.03)
        let b = button(name) ?? left
        let mods = flags(from: modifiers)

        for i in 1...max(1, clicks) {
            post(b.down, p, b, mods, source: source, clickState: Int64(i))
            if quick { Burst.wait(Double.random(in: 0.02...0.03)) } else { Thread.sleep(forTimeInterval: Double.random(in: 0.05...0.09)) }
            post(b.up, p, b, mods, source: source, clickState: Int64(i))
            // Inside the system double-click interval, or the second click
            // starts a new sequence. Burst.wait: Thread.sleep made 80 ms ~300 ms.
            if i < clicks { Burst.wait(0.08) }
        }
    }

    /// Press a mouse button where the cursor is and keep it down for
    /// `seconds`, with modifiers held: a long press (#3457).
    static func hold(button name: String = "left", seconds: Double, modifiers: [String] = []) {
        let p = CGEvent(source: nil)?.location ?? .zero
        let source = CGEventSource(stateID: .combinedSessionState)
        let b = button(name) ?? left
        let mods = flags(from: modifiers)
        arrive(at: p, source: source)
        post(b.down, p, b, mods, source: source)
        Thread.sleep(forTimeInterval: max(0.05, seconds))
        post(b.up, p, b, mods, source: source)
    }

    /// Scroll by wheel units at the cursor. Negative dy scrolls down.
    static func scroll(dx: Int32 = 0, dy: Int32 = 0, steps: Int = 10) {
        let source = CGEventSource(stateID: .combinedSessionState)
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
            CGEvent(scrollWheelEvent2Source: source, units: .pixel,
                    wheelCount: 2, wheel1: stepY, wheel2: stepX, wheel3: 0)?
                .post(tap: .cghidEventTap)
            // Burst.wait: Thread.sleep ran ~4× long here (10 steps took
            // ~600 ms, not ~160 ms), the slowest part of a voice scroll (#3457).
            Burst.wait(0.016)
        }
    }

    /// Press at the current point, move, release. Used for sliders,
    /// reordering and selection.
    /// `modifiers` stay held the whole way: option-drag copies, shift-drag
    /// keeps a line straight (#3457). `button` right or middle drags with
    /// that button (orbit and pan in a 3D view).
    static func drag(to target: CGPoint, durationSeconds: Double = 0.6, modifiers: [String] = [], button name: String = "left") {
        let from = CGEvent(source: nil)?.location ?? target
        let source = CGEventSource(stateID: .combinedSessionState)
        let b = button(name) ?? left
        let mods = flags(from: modifiers)
        arrive(at: from, source: source)
        post(b.down, from, b, mods, source: source)
        Thread.sleep(forTimeInterval: 0.06)

        let steps = max(12, Int(durationSeconds * 90))
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            let e = 10 * pow(t, 3) - 15 * pow(t, 4) + 6 * pow(t, 5)
            let p = CGPoint(x: from.x + (target.x - from.x) * e,
                            y: from.y + (target.y - from.y) * e)
            post(b.dragged, p, b, mods, source: source)
            Thread.sleep(forTimeInterval: durationSeconds / Double(steps))
        }
        post(b.up, target, b, mods, source: source)
    }

    /// Press at the first point, move through each in turn, release at the
    /// last: a stroke on a canvas (#3603). One call, so the button is never
    /// left down between calls.
    static func drag(through points: [CGPoint], modifiers: [String] = [], button name: String = "left") {
        guard let first = points.first, let last = points.last else { return }
        let source = CGEventSource(stateID: .combinedSessionState)
        let b = button(name) ?? left
        let mods = flags(from: modifiers)
        arrive(at: first, source: source)
        post(b.down, first, b, mods, source: source)
        Thread.sleep(forTimeInterval: 0.06)
        var from = first
        for to in points.dropFirst() {
            // About one event per 4 points of travel, so the app sees a line.
            let steps = max(2, min(60, Int(hypot(to.x - from.x, to.y - from.y) / 4)))
            for i in 1...steps {
                let t = Double(i) / Double(steps)
                post(b.dragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t), b, mods, source: source)
                Thread.sleep(forTimeInterval: 0.008)
            }
            from = to
        }
        post(b.up, last, b, mods, source: source)
    }

    /// Tell the app the pointer is here before a press. A warp alone sends
    /// no move event, and a web canvas (Chili3D, 12-20) aims its next press
    /// at the last move it saw, so the press went nowhere.
    static func arrive(at p: CGPoint, source: CGEventSource?, settle: Double = 0.03) {
        CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?
            .post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: settle)
    }

    /// One step of a press done in parts (#3457): `down` or `up` at `at`,
    /// or `move` to it. A move with a button down is a drag, in steps so
    /// the app sees a line rather than a jump.
    static func mouse(_ step: String, at: CGPoint, button name: String = "left", modifiers: [String] = []) {
        let source = CGEventSource(stateID: .combinedSessionState)
        let mods = flags(from: modifiers)
        let b = button(name) ?? left
        switch step {
        case "down":
            arrive(at: at, source: source)
            post(b.down, at, b, mods, source: source)
        case "up":
            post(b.up, at, b, mods, source: source)
        default:
            let from = CGEvent(source: nil)?.location ?? at
            let held = CGEventSource.buttonState(.combinedSessionState, button: CGMouseButton(rawValue: UInt32(b.number)) ?? b.cg)
            let steps = max(1, min(60, Int(hypot(at.x - from.x, at.y - from.y) / 4)))
            for i in 1...steps {
                let t = Double(i) / Double(steps)
                post(held ? b.dragged : .mouseMoved, CGPoint(x: from.x + (at.x - from.x) * t, y: from.y + (at.y - from.y) * t), b, mods, source: source)
                Thread.sleep(forTimeInterval: 0.008)
            }
        }
    }
}
