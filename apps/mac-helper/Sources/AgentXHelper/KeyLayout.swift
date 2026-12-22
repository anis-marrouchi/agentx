import Carbon

/// Where a character sits on the keyboard layout in use (#3752). A key code
/// is a place, not a letter: the place of Z on a US keyboard is W on a
/// French one, so cmd+z closed the window there.
struct KeyLayout {

    /// A key, and what must be held with it to get the character.
    struct Key: Equatable {
        let code: CGKeyCode
        var shift = false
        var option = false
    }

    private let data: Data
    private let keyboard: UInt32

    init?(_ source: TISInputSource?, keyboard: UInt32 = UInt32(LMGetKbdType())) {
        guard let source, let p = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
        data = Unmanaged<CFData>.fromOpaque(p).takeUnretainedValue() as Data
        self.keyboard = keyboard
    }

    /// The layout in use, then the one macOS uses for Latin letters when
    /// that one has none (Arabic). Read again for each key: a person may
    /// switch at any time. The input source calls are for the main thread
    /// only; `serve` presses keys on another one.
    static func active() -> [KeyLayout] {
        guard Thread.isMainThread else { return DispatchQueue.main.sync { active() } }
        return [TISCopyCurrentKeyboardLayoutInputSource(), TISCopyCurrentASCIICapableKeyboardLayoutInputSource()]
            .compactMap { KeyLayout($0?.takeRetainedValue()) }
    }

    /// The key for `ch` in the first of `layouts` that has it. With
    /// `command`, the layout's own cmd letters come first: Arabic and
    /// "Dvorak - QWERTY ⌘" change letters while cmd is down.
    static func find(_ ch: Character, command: Bool, in layouts: [KeyLayout]) -> Key? {
        for l in layouts {
            if let k = (command ? l.key(ch, with: cmdKey) : nil) ?? l.key(ch, with: 0) { return k }
        }
        return nil
    }

    /// The key to press for `ch` with `mods`, and every modifier to hold.
    static func press(_ ch: Character, mods: CGEventFlags, in layouts: [KeyLayout]) -> (code: CGKeyCode, mods: CGEventFlags)? {
        guard let k = find(ch, command: mods.contains(.maskCommand), in: layouts) else { return nil }
        var all = mods
        // A French keyboard types digits with shift, but its shortcuts are
        // pressed without: cmd+1 is cmd and the 1 key.
        let shortcut = !mods.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate])
        if k.shift, !(ch.isNumber && shortcut) { all.insert(.maskShift) }
        if k.option { all.insert(.maskAlternate) }
        return (k.code, all)
    }

    private func key(_ ch: Character, with held: Int) -> Key? {
        let want = Array(String(ch).utf16)
        return data.withUnsafeBytes { raw in
            guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
            // The fewest modifiers win. 0...50 is the main block, without
            // the keypad; 93 and 94 are the extra Japanese keys.
            for mods in [0, shiftKey, optionKey, shiftKey | optionKey] {
                for code in Array(0...50) + [93, 94] {
                    var dead: UInt32 = 0, length = 0
                    var chars = [UniChar](repeating: 0, count: 4)
                    let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), UInt32((mods | held) >> 8), keyboard,
                                                OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, chars.count, &length, &chars)
                    if status == noErr, Array(chars.prefix(length)) == want {
                        return Key(code: CGKeyCode(code), shift: mods & shiftKey != 0, option: mods & optionKey != 0)
                    }
                }
            }
            return nil
        }
    }
}
