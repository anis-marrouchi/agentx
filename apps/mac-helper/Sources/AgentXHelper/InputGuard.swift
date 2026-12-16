import AppKit

/// Listens to the person's keyboard and mouse for a StopRule (#3382).
///
/// A listen-only event tap: it never blocks or changes an event. The
/// agent's own clicks, keys and scrolls are posted from a
/// combined-session event source (Typer), and pointer moves are warps
/// that post no event, so only events from the hardware (the HID system
/// state) are fed to the rule. Without the Accessibility permission the
/// tap cannot be made; the guard then says so on stderr and does nothing.
final class InputGuard {
    private var rule = StopRule()
    private var tap: CFMachPort?
    private let onStop: (String) -> Void

    init(onStop: @escaping (String) -> Void) { self.onStop = onStop }

    /// Turn the gestures on or off; the tap is made on first use.
    func set(esc: Bool, mouse: Bool) {
        rule.esc = esc
        rule.mouse = mouse
        if (esc || mouse) && tap == nil { start() }
        if let tap { CGEvent.tapEnable(tap: tap, enable: esc || mouse) }
    }

    private func start() {
        let types: [CGEventType] = [.keyDown, .mouseMoved, .leftMouseDown, .rightMouseDown,
                                    .leftMouseDragged, .scrollWheel]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        let me = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
                                          options: .listenOnly, eventsOfInterest: mask,
                                          callback: { _, type, event, info in
            if let info { Unmanaged<InputGuard>.fromOpaque(info).takeUnretainedValue().seen(type, event) }
            return Unmanaged.passUnretained(event)
        }, userInfo: me) else {
            FileHandle.standardError.write("presence: no event tap (Accessibility permission?); Esc and mouse stop are off\n".data(using: .utf8)!)
            return
        }
        self.tap = tap
        CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
    }

    private func seen(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap, rule.esc || rule.mouse { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        // Only the person's own hands: not what an agent posted.
        guard event.getIntegerValueField(.eventSourceStateID) == Int64(CGEventSourceStateID.hidSystemState.rawValue) else { return }
        let input: StopRule.Input
        switch type {
        case .keyDown:
            guard event.getIntegerValueField(.keyboardEventKeycode) == 53 else { return } // Esc
            input = .escape(repeat: event.getIntegerValueField(.keyboardEventAutorepeat) != 0)
        case .mouseMoved, .leftMouseDragged:
            input = .moved(dx: Double(event.getIntegerValueField(.mouseEventDeltaX)),
                           dy: Double(event.getIntegerValueField(.mouseEventDeltaY)))
        default:
            input = .pressed
        }
        if let by = rule.feed(input, at: ProcessInfo.processInfo.systemUptime) { onStop(by) }
    }
}
