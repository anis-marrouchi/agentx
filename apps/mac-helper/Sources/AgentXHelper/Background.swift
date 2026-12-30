import AppKit

/// Input sent to one app's process instead of the whole Mac (#3504): the
/// person's pointer stays where it is, and their window stays in front. Used
/// when a control takes no Accessibility press. Nothing here moves focus.
enum Background {

    /// Tells the event where it is inside the window. Without it an app that
    /// is not in front never gets the click. Exported by CoreGraphics but not
    /// in its headers, so it is looked up; missing, the caller is refused and
    /// clicks with the pointer.
    private typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void
    private static let setWindowLocation: SetWindowLocation? = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventSetWindowLocation")
        .map { unsafeBitCast($0, to: SetWindowLocation.self) }

    /// bgclick --x --y [--expect TEXT] [--settle S]: one plain left click on
    /// the window at that point. Refuses before anything is sent, never after.
    static func click(_ a: Argv, resident: Bool = false) throws -> [String: Any] {
        guard let x = Double(a.flag("x") ?? ""), let y = Double(a.flag("y") ?? "") else { throw Refusal(message: "bgclick needs --x --y") }
        let p = CGPoint(x: x, y: y)
        guard let place = setWindowLocation else { throw Refusal(message: "this macOS has no way to click a window in the background") }
        guard let hit = Vision.hitTest(x: x, y: y) else { throw Refusal(message: "what is at \(Int(x)),\(Int(y)) could not be read") }
        try Press.guardClick(hit, expected: a.flag("expect"), at: p)
        guard let win = Target.clickable(Target.onScreen(), at: p, app: hit.app) else {
            throw Refusal(message: "no plain window of \(hit.app) at \(Int(x)),\(Int(y))")
        }
        let events = [(NSEvent.EventType.mouseMoved, 0), (.leftMouseDown, 1), (.leftMouseUp, 1)].compactMap { type, clicks in
            event(type, clicks: clicks, at: p, in: win, place: place)
        }
        guard events.count == 3 else { throw Refusal(message: "the background click could not be built") }

        let watch = Press.ClickWatch(at: p, window: win.bounds, resident: resident)
        for (i, e) in events.enumerated() {
            if i > 0 { Burst.wait(0.03) }
            e.postToPid(win.pid)
        }
        let changed = watch.changed(settle: Double(a.flag("settle") ?? "") ?? 0.45)
        return ["ok": true, "clicked": true, "via": "background", "app": hit.app, "changed": changed as Any]
    }

    private static func event(_ type: NSEvent.EventType, clicks: Int, at p: CGPoint, in win: Target.Win, place: SetWindowLocation) -> CGEvent? {
        let f = win.bounds
        guard let e = NSEvent.mouseEvent(
            with: type, location: NSPoint(x: p.x - f.minX, y: f.height - (p.y - f.minY)), modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(win.number), context: nil,
            eventNumber: 0, clickCount: clicks, pressure: type == .leftMouseDown ? 1 : 0)?.cgEvent else { return nil }
        e.location = p
        e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(win.number))
        e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(win.number))
        place(e, CGPoint(x: p.x - f.minX, y: p.y - f.minY))
        return e
    }

    /// bgkeys --app NAME [--title WORDS] --names LIST [--refuse LIST]: `keys`
    /// for an app that is not in front. The keys go to the window that app
    /// has focused, so a --title that is not its title is refused.
    static func keys(_ a: Argv) throws -> [String: Any] {
        guard let app = a.flag("app"), !app.isEmpty else { throw Refusal(message: "bgkeys needs --app") }
        guard let top = Target.named(Target.onScreen(), app: app) else { throw Refusal(message: "\(app) has no window on screen, so no key is pressed") }
        if PrivateApps.refused(top.owner, by: PrivateApps.parse(a.flag("refuse"))) {
            throw Refusal(message: "\(top.owner) is a private app: no key is pressed")
        }
        let win = Target.focused(of: top)
        if let title = a.flag("title"), !title.isEmpty, !(win.title ?? "").localizedCaseInsensitiveContains(title) {
            throw Refusal(message: "\(win.owner) has \"\(win.title ?? "")\" focused, not \"\(title)\", so no key is pressed")
        }
        var out = try Press.burst(a, pid: win.pid, focusOf: win.pid) { Vision.quickGrid(win.bounds, window: win.number) }
        out["app"] = win.owner
        return out
    }
}
