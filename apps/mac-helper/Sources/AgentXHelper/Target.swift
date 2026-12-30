import AppKit
import ApplicationServices

/// Which window "the focused window" means for read and OCR.
///
/// Normally the front app's focused window. The exception is AgentX's own
/// orb: when the owner holds or clicks it during a voice call, AgentX
/// becomes the front app and its focused window is the orb, so a read saw
/// only the orb and never the window the owner was talking about (#3093).
/// In that case the target is the window just under it, the top normal
/// window on screen.
enum Target {

    /// The orb's title, set in apps/desktop/src/orb-window.ts.
    static let orbTitle = "AgentX orb"

    /// One on-screen window, front to back, as the window server lists it.
    struct Win: Equatable {
        let pid: Int32
        let owner: String
        let title: String?
        let layer: Int
        let bounds: CGRect
        var number: UInt32 = 0
    }

    /// The app of the front-most normal window that is not `skip`'s. Pure.
    static func behind(_ windows: [Win], skip: String) -> String? {
        windows.first { w in
            w.layer == 0 && !w.owner.isEmpty && w.owner != skip
                && w.bounds.width >= 100 && w.bounds.height >= 100
        }?.owner
    }

    /// The window server's number for an app's window, by its frame.
    static func number(pid: pid_t, frame: CGRect) -> UInt32? {
        onScreen().first { $0.pid == pid && near($0.bounds, frame) }?.number
    }

    /// The window to read when the front window is the orb: the first
    /// normal-level (layer 0) window that is not the orb and is big enough
    /// to act on. Pure, so it is tested without a desktop.
    static func underOrb(_ windows: [Win], orbFrame: CGRect?) -> Win? {
        windows.first { w in
            w.layer == 0
                && w.title != orbTitle
                && w.bounds.width >= 50 && w.bounds.height >= 50
                && !(orbFrame.map { near($0, w.bounds) } ?? false)
        }
    }

    /// The window a background click at `p` goes to: `app`'s top one there.
    /// nil when that is a menu or a panel (not layer 0). Pure.
    static func clickable(_ windows: [Win], at p: CGPoint, app: String) -> Win? {
        guard let top = windows.first(where: { $0.owner == app && $0.bounds.contains(p) }), top.layer == 0 else { return nil }
        return top
    }

    /// The front-most normal window of the app called `app`, matched on whole
    /// words as the daemon does: "Chrome" is Google Chrome, "Code" is not
    /// Xcode. Pure.
    static func named(_ windows: [Win], app: String) -> Win? {
        let want = " \(app.trimmingCharacters(in: .whitespaces).lowercased()) "
        return windows.first { w in
            w.layer == 0 && w.bounds.width >= 100 && w.bounds.height >= 100 && " \(w.owner.lowercased()) ".contains(want)
        }
    }

    /// The window of `top`'s app that its keys go to: the one it has
    /// focused, or `top` when it does not say.
    static func focused(of top: Win) -> Win {
        guard let f = focusedWindow(AXUIElementCreateApplication(top.pid)).flatMap({ frame($0) }) else { return top }
        return onScreen().first { $0.pid == top.pid && near($0.bounds, f) } ?? top
    }

    struct Resolved {
        let app: NSRunningApplication
        let axApp: AXUIElement
        /// nil when the app has no window to read; the caller falls back
        /// to the app element, as before.
        let window: AXUIElement?
        let underOrb: Bool
    }

    /// Browsers built on Chromium: they keep a page's content out of the
    /// tree until AXEnhancedUserInterface is set (#3756). Beta and Canary
    /// builds add a suffix to the id.
    static let chromiumBrowsers = ["com.google.Chrome", "org.chromium.Chromium", "com.microsoft.edgemac",
                                   "com.brave.Browser", "com.vivaldi.Vivaldi", "company.thebrowser.Browser"]

    static func hidesPages(_ bundleId: String?) -> Bool {
        guard let id = bundleId else { return false }
        return chromiumBrowsers.contains { id == $0 || id.hasPrefix($0 + ".") }
    }

    static func resolve() -> Resolved? {
        guard let front = NSWorkspace.shared.frontmostApplication else { return nil }
        let axFront = AXUIElementCreateApplication(front.processIdentifier)
        let focused = focusedWindow(axFront)
        guard let orb = focused, string(orb, kAXTitleAttribute) == orbTitle else {
            return Resolved(app: front, axApp: axFront, window: focused, underOrb: false)
        }
        guard let below = underOrb(onScreen(), orbFrame: frame(orb)),
              let app = NSRunningApplication(processIdentifier: below.pid)
        else { return Resolved(app: front, axApp: axFront, window: focused, underOrb: false) }
        let axApp = AXUIElementCreateApplication(below.pid)
        return Resolved(app: app, axApp: axApp, window: matching(axApp, below.bounds), underOrb: true)
    }

    /// Where keys go, for `keys` and a held key. When the AgentX orb holds
    /// focus (its Mute button after a talk turn, 2026-12-18), keys sent to
    /// focus hit the orb: hand focus back to the window under it and give
    /// its app's pid, so the keys are posted to that app directly. `frame`
    /// is the window to compare before and after.
    static func forKeys() -> (pid: pid_t?, frame: CGRect?) {
        guard let t = resolve() else { return (nil, nil) }
        var pid: pid_t?
        if t.underOrb {
            AXUIElementSetAttributeValue(t.axApp, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
            pid = t.app.processIdentifier
        }
        return (pid, t.window.flatMap { frame($0) })
    }

    static func frame(_ window: AXUIElement) -> CGRect? {
        var posRef: CFTypeRef?, sizeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeRef) == .success
        else { return nil }
        var p = CGPoint.zero, s = CGSize.zero
        AXValueGetValue(posRef as! AXValue, .cgPoint, &p)
        AXValueGetValue(sizeRef as! AXValue, .cgSize, &s)
        guard s.width > 0, s.height > 0 else { return nil }
        return CGRect(origin: p, size: s)
    }

    private static func focusedWindow(_ axApp: AXUIElement) -> AXUIElement? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &ref) == .success,
              CFGetTypeID(ref) == AXUIElementGetTypeID()
        else { return nil }
        return unsafeBitCast(ref, to: AXUIElement.self)
    }

    /// On-screen windows, front to back. Both CG and AX use top-left
    /// global coordinates, so bounds compare directly.
    static func onScreen() -> [Win] {
        let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
        guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return [] }
        return list.compactMap { d in
            guard let pid = d[kCGWindowOwnerPID as String] as? Int32,
                  let b = d[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: b)
            else { return nil }
            if let alpha = d[kCGWindowAlpha as String] as? Double, alpha == 0 { return nil }
            return Win(pid: pid,
                       owner: d[kCGWindowOwnerName as String] as? String ?? "",
                       title: d[kCGWindowName as String] as? String,
                       layer: d[kCGWindowLayer as String] as? Int ?? 0,
                       bounds: rect,
                       number: d[kCGWindowNumber as String] as? UInt32 ?? 0)
        }
    }

    /// The app's AX window with the same frame as the chosen CG window;
    /// its main window if none matches.
    private static func matching(_ axApp: AXUIElement, _ bounds: CGRect) -> AXUIElement? {
        var ref: CFTypeRef?
        if AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute as CFString, &ref) == .success,
           let windows = ref as? [AXUIElement],
           let hit = windows.first(where: { frame($0).map { near($0, bounds) } ?? false }) {
            return hit
        }
        var main: CFTypeRef?
        guard AXUIElementCopyAttributeValue(axApp, kAXMainWindowAttribute as CFString, &main) == .success,
              CFGetTypeID(main) == AXUIElementGetTypeID()
        else { return nil }
        return unsafeBitCast(main, to: AXUIElement.self)
    }

    static func near(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) <= 2 && abs(a.minY - b.minY) <= 2
            && abs(a.width - b.width) <= 2 && abs(a.height - b.height) <= 2
    }

    private static func string(_ el: AXUIElement, _ attr: String) -> String? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &ref) == .success else { return nil }
        return ref as? String
    }
}
