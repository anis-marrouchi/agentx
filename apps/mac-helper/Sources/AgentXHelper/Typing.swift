import AppKit
import ApplicationServices

/// Tells the desktop app when the person types and where the text cursor is,
/// so the orb can step aside (#3941).
///
/// It never learns what is typed: macOS gives the number of key presses, not
/// the keys, and the app in front is asked for the cursor's box, never for its
/// text. Each change is one line, `{"typing":true,"caret":{x,y,width,height}}`,
/// with `caret` null when there is none or the app does not say. Points, from
/// the top left of the main screen.
///
/// The lines go to a socket the app listens on, because macOS starts this
/// through `open` (for AgentX Helper's own access), which has no pipe. The
/// socket closing is the end of it: it never outlives the app.
enum Typing {

    static func run(socket path: String) -> Never {
        let fd = connect(path)
        guard fd >= 0 else { fail("typing could not reach \(path)") }
        signal(SIGPIPE, SIG_IGN)
        DispatchQueue(label: "tn.acme.agentx.typing.end").async {
            var byte: UInt8 = 0
            while read(fd, &byte, 1) > 0 {}
            exit(0)
        }

        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let looking = DispatchQueue(label: "tn.acme.agentx.typing.caret", qos: .utility)
        var rule = TypingRule()
        var caret: CGRect?
        var busy = false
        var looked: TimeInterval = -.infinity
        var said = ""

        func say() {
            let box: Any = caret.map { ["x": Int($0.minX), "y": Int($0.minY), "width": Int($0.width.rounded(.up)), "height": Int($0.height.rounded(.up))] } ?? NSNull()
            guard let d = try? JSONSerialization.data(withJSONObject: ["typing": rule.typing, "caret": box], options: .sortedKeys),
                  let line = String(data: d, encoding: .utf8), line != said else { return }
            said = line
            let bytes = Array((line + "\n").utf8)
            if write(fd, bytes, bytes.count) < 0 { exit(0) }
        }

        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
            let now = ProcessInfo.processInfo.systemUptime
            _ = rule.see(total: CGEventSource.counterForEventType(.combinedSessionState, eventType: .keyDown), now: now)
            say()
            // The cursor moves after a key, a click or a scroll; otherwise a
            // slow look is enough (another window came to the front).
            let age = [CGEventType.keyDown, .leftMouseDown, .leftMouseUp, .scrollWheel]
                .map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min() ?? 0
            guard !busy, now - looked >= (age < 1.5 ? 0.3 : 3) else { return }
            busy = true
            looked = now
            let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier
            looking.async {
                let found = pid.flatMap(box)
                DispatchQueue.main.async {
                    caret = found
                    busy = false
                    say()
                }
            }
        }
        app.run()
        exit(0)
    }

    private static func connect(_ path: String) -> Int32 {
        var at = sockaddr_un()
        at.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard !bytes.isEmpty, bytes.count < MemoryLayout.size(ofValue: at.sun_path) else { return -1 }
        withUnsafeMutableBytes(of: &at.sun_path) { $0.copyBytes(from: bytes) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return -1 }
        let ok = withUnsafePointer(to: &at) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        if ok == 0 { return fd }
        close(fd)
        return -1
    }

    // MARK: - Where the cursor is. The text itself (AXValue) is never read.

    private static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]

    static func box(pid: pid_t) -> CGRect? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.3)
        guard let ref = copy(app, kAXFocusedUIElementAttribute), CFGetTypeID(ref) == AXUIElementGetTypeID() else { return nil }
        let field = unsafeBitCast(ref, to: AXUIElement.self)
        AXUIElementSetMessagingTimeout(field, 0.3)
        guard textRoles.contains(copy(field, kAXRoleAttribute) as? String ?? "") else { return nil }
        return fromRange(field) ?? fromMarker(field) ?? fromFrame(field)
    }

    private static func fromRange(_ field: AXUIElement) -> CGRect? {
        guard let ref = copy(field, kAXSelectedTextRangeAttribute), CFGetTypeID(ref) == AXValueGetTypeID() else { return nil }
        var sel = CFRange()
        guard AXValueGetValue(unsafeBitCast(ref, to: AXValue.self), .cfRange, &sel), sel.location >= 0 else { return nil }
        let end = sel.location + sel.length
        return TypingRule.caret(
            empty: bounds(field, CFRange(location: end, length: 0)),
            before: end > 0 ? bounds(field, CFRange(location: end - 1, length: 1)) : nil,
            after: bounds(field, CFRange(location: end, length: 1)))
    }

    private static func bounds(_ field: AXUIElement, _ range: CFRange) -> CGRect? {
        var range = range
        guard let v = AXValueCreate(.cfRange, &range) else { return nil }
        return ask(field, kAXBoundsForRangeParameterizedAttribute, v)
    }

    /// Web pages can answer with markers instead. Chrome and Electron answer
    /// only once AXManualAccessibility or AXEnhancedUserInterface is set. It is
    /// not set here: VS Code would switch to its screen reader mode.
    private static func fromMarker(_ field: AXUIElement) -> CGRect? {
        copy(field, "AXSelectedTextMarkerRange").flatMap { ask(field, "AXBoundsForTextMarkerRange", $0) }
    }

    /// A field of one line is close enough to its cursor; a page of text is not.
    private static func fromFrame(_ field: AXUIElement) -> CGRect? {
        guard let p = copy(field, kAXPositionAttribute), let s = copy(field, kAXSizeAttribute),
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var at = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(unsafeBitCast(p, to: AXValue.self), .cgPoint, &at),
              AXValueGetValue(unsafeBitCast(s, to: AXValue.self), .cgSize, &size), size.height <= 60 else { return nil }
        return TypingRule.line(CGRect(origin: at, size: size))
    }

    private static func ask(_ field: AXUIElement, _ name: String, _ of: CFTypeRef) -> CGRect? {
        var ref: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(field, name as CFString, of, &ref) == .success,
              let v = ref, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
        var rect = CGRect.null
        guard AXValueGetValue(unsafeBitCast(v, to: AXValue.self), .cgRect, &rect) else { return nil }
        return TypingRule.line(rect)
    }

    private static func copy(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
        var ref: CFTypeRef?
        return AXUIElementCopyAttributeValue(e, name as CFString, &ref) == .success ? ref : nil
    }
}
