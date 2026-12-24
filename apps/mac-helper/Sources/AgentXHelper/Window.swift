import AppKit

/// The voice's window commands (minimize, maximize, full screen, close) on
/// one app's front document window, through Accessibility (#3597 step 3).
/// The same rules as the osascript path in `src/computer-use/apps.ts`: never
/// a floating panel such as the orb (#3476), a minimize is read back and the
/// window's own button pressed when the attribute did not take. In the
/// resident helper this skips the osascript and System Events start, so the
/// time left is the minimize animation itself (~0.55 s).
enum Window {

    static func run(_ argv: Argv) throws -> [String: Any] {
        let verb = argv.list.dropFirst().first ?? ""
        guard let name = argv.flag("app"), !name.isEmpty else { throw Refusal(message: "window needs --app") }
        let running = NSWorkspace.shared.runningApplications
        let names = running.map { ($0.localizedName, $0.bundleURL?.deletingPathExtension().lastPathComponent) }
        guard let idx = WindowRules.matchApp(name, in: names) else { throw Refusal(message: "\(name) is not running.") }
        let app = running[idx]
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        let windows = (value(ax, kAXWindowsAttribute) as? [AXUIElement]) ?? []
        guard let w = documentWindow(windows, verb: verb) else { throw Refusal(message: "\(name) has no window on screen.") }
        let title = (value(w, kAXTitleAttribute) as? String) ?? ""
        switch verb {
        case "minimize":
            guard canMinimize(w) else { throw Refusal(message: "its window \"\(title)\" cannot be minimized.") }
            AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
            if minimized(w) { return ["ok": true] }
            if let b = button(w, kAXMinimizeButtonSubrole) {
                AXUIElementPerformAction(b, kAXPressAction as CFString)
                if minimized(w) { return ["ok": true] }
            }
            throw Refusal(message: "its window \"\(title)\" is still on screen.")
        case "fullscreen":
            app.activate()
            AXUIElementSetAttributeValue(w, "AXFullScreen" as CFString, kCFBooleanTrue)
            return ["ok": true]
        case "maximize":
            // Fills the screen's free area (no menu bar or Dock), not full screen.
            guard let f = NSScreen.main?.visibleFrame, let top = NSScreen.screens.first?.frame.height else {
                throw Refusal(message: "the screen could not be read.")
            }
            app.activate()
            var origin = CGPoint(x: f.minX, y: top - f.minY - f.height)
            var size = CGSize(width: f.width, height: f.height)
            AXUIElementSetAttributeValue(w, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &origin)!)
            AXUIElementSetAttributeValue(w, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
            var got = CGSize.zero
            if let v = value(w, kAXSizeAttribute) { AXValueGetValue(v as! AXValue, .cgSize, &got) }
            if abs(got.width - f.width) > 40 || abs(got.height - f.height) > 40 {
                throw Refusal(message: "its window \"\(title)\" cannot be made that big.")
            }
            return ["ok": true]
        case "close":
            // Its own close button, as a click: unsaved work asks to save first.
            guard let b = button(w, kAXCloseButtonSubrole) else { throw Refusal(message: "its window \"\(title)\" cannot be closed.") }
            AXUIElementPerformAction(b, kAXPressAction as CFString)
            for _ in 0..<15 {
                // A window that is gone answers no reads: it closed, with no sheet asking first.
                var role: CFTypeRef?
                if AXUIElementCopyAttributeValue(w, kAXRoleAttribute as CFString, &role) == .invalidUIElement { return ["ok": true] }
                if let sheets = value(w, "AXSheets") as? [AXUIElement], !sheets.isEmpty {
                    throw Refusal(message: "\"\(title)\" asks whether to save first.")
                }
                usleep(100_000)
            }
            throw Refusal(message: "its window \"\(title)\" is still open.")
        default:
            throw Refusal(message: "window needs minimize, maximize, fullscreen or close")
        }
    }

    static func value(_ e: AXUIElement, _ attr: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(e, attr as CFString, &v) == .success ? v : nil
    }

    static func shown(_ w: AXUIElement) -> Bool { (value(w, kAXMinimizedAttribute) as? Bool) != true }

    static func button(_ w: AXUIElement, _ subrole: String) -> AXUIElement? {
        let b = value(w, subrole == kAXMinimizeButtonSubrole ? kAXMinimizeButtonAttribute : kAXCloseButtonAttribute)
        guard let b, CFGetTypeID(b) == AXUIElementGetTypeID() else { return nil }
        let el = b as! AXUIElement
        return (value(el, kAXEnabledAttribute) as? Bool) == false ? nil : el
    }

    static func canMinimize(_ w: AXUIElement) -> Bool {
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(w, kAXMinimizedAttribute as CFString, &settable) == .success, settable.boolValue { return true }
        return button(w, kAXMinimizeButtonSubrole) != nil
    }

    /// The orb reports itself a standard window; only its AXMinimized is not
    /// settable (checked live on AgentX 0.446.1).
    static func documentWindow(_ ws: [AXUIElement], verb: String = "minimize") -> AXUIElement? {
        let candidates = ws.map { w in
            WindowRules.Candidate(
                subrole: (value(w, kAXSubroleAttribute) as? String) ?? "",
                shown: shown(w),
                canMinimize: canMinimize(w),
                title: (value(w, kAXTitleAttribute) as? String) ?? ""
            )
        }
        guard let idx = WindowRules.pickDocumentWindow(candidates, verb: verb) else { return nil }
        return ws[idx]
    }

    /// Read back for up to 1.5 s: the attribute turns true when the
    /// animation ends.
    static func minimized(_ w: AXUIElement) -> Bool {
        for _ in 0..<150 { if !shown(w) { return true }; usleep(10_000) }
        return false
    }
}
