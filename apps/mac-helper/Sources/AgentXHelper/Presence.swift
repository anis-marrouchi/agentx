import AppKit

/// An agent's own cursor on screen: an AgentX blue arrow, its initial, its name.
///
/// Drawn, never driven. `point` moves the person's real mouse, which is
/// right for a lesson the person watches and wrong for one they take part
/// in — their hand is on that mouse. This cursor is a click-through arrow
/// that glides to what the agent means, highlights it, and says a line in
/// a bubble, while the real pointer stays exactly where the person left it.
///
/// Driven over stdin, one JSON object per line, like the HUD:
///
///   {"cmd":"move","x":120,"y":80,"w":90,"h":24,"highlight":true}
///   "style":{"shape":"circle","colors":["#22c55e","#06b6d4"],"animate":"pulse",
///            "width":4,"seconds":0} on a move: how its square looks (#3446)
///   {"cmd":"say","text":"The export button is top right."}
///   {"cmd":"clear"}   drop the highlight
///   {"cmd":"park"}    return beside the person's own pointer, no highlight
///   {"cmd":"wait","seconds":45}  the owner waits on the person: Skip and
///                     a countdown on the tag; 0 takes them away
///   {"cmd":"ping"}    nothing; keeps an idle overlay alive
///   {"cmd":"guard","esc":true,"mouse":true}  stop on Esc twice and/or on
///                     the person touching the mouse (InputGuard, #3382)
///
/// and reports on stdout what the person did to it, one JSON object per line:
///
///   {"event":"dismiss"}  the × on the name tag was clicked; it then fades out
///   {"event":"skip"}     Skip was clicked: the owner stops waiting
///   {"event":"stop","by":"esc"}    Esc pressed twice (when guarded)
///   {"event":"stop","by":"mouse"}  the person moved, clicked or scrolled
///
/// The arrow rests (#1591): `--rest` seconds after its last move or wait
/// it fades out, and comes back on the next move; the square on the target
/// stays until a clear, the next move or `squareSeconds`. A
/// park while resting moves it unseen. The tag stays, so the × and Skip
/// are always there to use. `--tag-only` draws no arrow at all, only the
/// tag: the controls of a lesson whose pointer is the character.
///
/// Coordinates are accessibility coordinates (top-left origin, global),
/// the same as `read`, `ocr` and `point`.
///
/// Only the arrow and highlight are click-through. The name tag and bubble
/// (PresenceTag) can be dragged out of the way; with `--pos-file` the spot
/// is remembered for this agent and the tag stays there on later turns.
///
/// It never outlives its owner: EOF, the owner's death (`--parent`, or
/// being re-parented to launchd) or `--idle` seconds without a command
/// fade everything out and exit. One process draws one cursor, on one
/// screen; it follows across Spaces but is never duplicated per display.
enum Presence {

    /// The square on a pointed target goes this long after it was drawn,
    /// unless a move, clear, park or the × takes it first.
    static let squareSeconds: TimeInterval = 60

    // MARK: Geometry

    /// Accessibility → AppKit. Global AX coordinates are measured from the
    /// top of the PRIMARY display, whichever screen the point is on.
    static func toAppKit(_ p: CGPoint) -> CGPoint {
        let h = NSScreen.screens.first?.frame.maxY ?? 0
        return CGPoint(x: p.x, y: h - p.y)
    }

    static func toAppKit(_ r: CGRect) -> CGRect {
        let o = toAppKit(CGPoint(x: r.minX, y: r.maxY))
        return CGRect(x: o.x, y: o.y, width: r.width, height: r.height)
    }

    // MARK: Windows

    /// Floating, not screen-saver level: above the windows the person works
    /// in, below menus, alerts and Spotlight.
    fileprivate static func panel(_ rect: NSRect, clickThrough: Bool = true) -> NSPanel {
        let p = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        p.level = .floating
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        // The arrow and the highlight are click-through: the person's clicks
        // land on the app underneath. Only the name tag takes the mouse.
        p.ignoresMouseEvents = clickThrough
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        return p
    }

    /// The arrow alone: the system cursor's silhouette, in AgentX blue.
    private final class ArrowView: NSView {
        /// Room around the arrow so its shadow is not clipped.
        static let size = NSSize(width: 30, height: 38)
        /// The arrow tip, in view coordinates (bottom-left origin).
        static let tip = NSPoint(x: 6, y: size.height - 6)

        init() {
            super.init(frame: NSRect(origin: .zero, size: ArrowView.size))
        }
        required init?(coder: NSCoder) { fatalError() }

        override func draw(_ dirtyRect: NSRect) {
            let t = ArrowView.tip
            let arrow = NSBezierPath()
            arrow.move(to: t)
            // The system arrow's size, not larger (#3407: "bulky").
            arrow.line(to: NSPoint(x: t.x, y: t.y - 21))
            arrow.line(to: NSPoint(x: t.x + 5.5, y: t.y - 16))
            arrow.line(to: NSPoint(x: t.x + 9.5, y: t.y - 24))
            arrow.line(to: NSPoint(x: t.x + 13, y: t.y - 22.5))
            arrow.line(to: NSPoint(x: t.x + 9, y: t.y - 14.5))
            arrow.line(to: NSPoint(x: t.x + 16, y: t.y - 14.5))
            arrow.close()
            // A faint lift, then a surface-coloured hairline edge so it reads
            // on light and dark alike.
            NSGraphicsContext.current?.saveGraphicsState()
            let shadow = NSShadow()
            shadow.shadowBlurRadius = 3
            shadow.shadowOffset = NSSize(width: 0, height: -1)
            shadow.shadowColor = NSColor.black.withAlphaComponent(0.2)
            shadow.set()
            Brand.accent.setFill(); arrow.fill()
            NSGraphicsContext.current?.restoreGraphicsState()
            arrow.lineJoinStyle = .round
            Brand.onAccent.setStroke(); arrow.lineWidth = 1; arrow.stroke()
        }
    }

    // MARK: Pinned position

    /// Where the person dragged this agent's tag: its top-left, AppKit
    /// coordinates, as {"x":…,"y":…}. Ignored if no screen shows it any more.
    static func loadPin(_ file: String?) -> NSPoint? {
        guard let file, let data = FileManager.default.contents(atPath: file),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let x = o["x"] as? Double, let y = o["y"] as? Double else { return nil }
        let p = NSPoint(x: x, y: y)
        // The badge row hangs below the top-left; it must be on a screen.
        let row = NSPoint(x: x + 12, y: y - 12)
        return NSScreen.screens.contains(where: { $0.frame.contains(row) }) ? p : nil
    }

    static func savePin(_ p: NSPoint?, to file: String?) {
        guard let file else { return }
        guard let p else { try? FileManager.default.removeItem(atPath: file); return }
        let url = URL(fileURLWithPath: file)
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: ["x": Double(p.x), "y": Double(p.y)])
            try data.write(to: url, options: .atomic)
        } catch {
            FileHandle.standardError.write("presence: could not save position: \(error)\n".data(using: .utf8)!)
        }
    }

    // MARK: Behaviour

    private final class Controller {
        let arrow: NSPanel
        let tagPanel: NSPanel
        let tag: PresenceTag
        let ring: NSPanel
        let posFile: String?
        let tagOnly: Bool
        /// Seconds after the last move or wait before the arrow rests; 0 never.
        let rest: TimeInterval
        var lastAction = Date()
        private(set) var resting = false
        var at: CGPoint          // tip position, AppKit coordinates
        /// The tag's top-left once the person has dragged it; nil rides with the arrow.
        var pinned: NSPoint?
        var timer: Timer?
        var squareTimer: Timer?

        init(initial: String, name: String, posFile: String?, tagOnly: Bool = false, rest: TimeInterval = 0) {
            self.posFile = posFile
            self.tagOnly = tagOnly
            self.rest = rest
            arrow = Presence.panel(NSRect(origin: .zero, size: ArrowView.size))
            arrow.contentView = ArrowView()
            tag = PresenceTag(initial: initial, name: name)
            tagPanel = Presence.panel(NSRect(origin: .zero, size: tag.frame.size), clickThrough: false)
            tagPanel.contentView = tag
            tagPanel.hasShadow = true
            ring = Presence.panel(.zero)
            let ringView = NSView()
            ringView.wantsLayer = true
            ring.contentView = ringView
            pinned = Presence.loadPin(posFile)
            at = Controller.parking()
            tag.onPin = { [weak self] p in self?.pinned = p; Presence.savePin(p, to: posFile) }
            tag.onUnpin = { [weak self] in
                guard let self else { return }
                self.pinned = nil
                Presence.savePin(nil, to: posFile)
                self.place(self.at)
            }
            place(at)
            for p in tagOnly ? [tagPanel] : [arrow, tagPanel] {
                p.alphaValue = 0
                p.orderFrontRegardless()
            }
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = Brand.durEnter
                ctx.timingFunction = Brand.easeOut
                if !tagOnly { arrow.animator().alphaValue = 1 }
                tagPanel.animator().alphaValue = 1
            }
        }

        /// Top centre of the main screen, below a window's tab bar and
        /// toolbar so it covers neither: where a tag with no arrow to ride
        /// sits until it is dragged.
        static func topCentre(width: CGFloat) -> NSPoint {
            let v = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            return NSPoint(x: v.midX - width / 2, y: v.maxY - 96)
        }

        /// No move or wait for `rest` seconds: the arrow fades out. The
        /// overlay, the tag and the square on the target stay: the square
        /// fading after a moment is what Anis asked to fix (2026-12-17).
        func restIfIdle() {
            guard !tagOnly, rest > 0, !resting, Date().timeIntervalSince(lastAction) > rest else { return }
            resting = true
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.4
                arrow.animator().alphaValue = 0
            }
        }

        private func wake() {
            lastAction = Date()
            guard resting else { return }
            resting = false
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = Brand.durEnter
                ctx.timingFunction = Brand.easeOut
                arrow.animator().alphaValue = 1
            }
        }

        /// Just below and right of the person's real pointer, so handing
        /// back reads as returning to them, without covering their cursor.
        static func parking() -> CGPoint {
            let m = NSEvent.mouseLocation
            let v = (NSScreen.screens.first(where: { $0.frame.contains(m) }) ?? NSScreen.main)?.visibleFrame
                ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            return CGPoint(x: min(max(m.x + 28, v.minX), v.maxX - 40), y: min(max(m.y - 28, v.minY + 40), v.maxY))
        }

        func place(_ tip: CGPoint) {
            arrow.setFrameOrigin(NSPoint(x: tip.x - ArrowView.tip.x, y: tip.y - ArrowView.tip.y))
            if tag.dragged { return }
            let size = tagPanel.frame.size
            if tagOnly {
                let top = pinned ?? Controller.topCentre(width: size.width)
                tagPanel.setFrameOrigin(NSPoint(x: top.x, y: top.y - size.height))
                return
            }
            var top = pinned ?? NSPoint(x: tip.x + 20, y: tip.y - 26)
            if pinned == nil {
                // Below and right of the tip; left of it for a right-to-left
                // line, or when the right edge of the screen is too near.
                let screen = NSScreen.screens.first(where: { $0.frame.contains(tip) }) ?? NSScreen.main
                if let v = screen?.visibleFrame {
                    let left = tip.x - 4 - size.width
                    if tag.rtl ? left >= v.minX : top.x + size.width > v.maxX { top.x = left }
                }
            }
            tagPanel.setFrameOrigin(NSPoint(x: top.x, y: top.y - size.height))
        }

        /// Glide with minimum-jerk easing; duration follows distance, as in
        /// Pointer, so a long move reads as a reach and a short one as a nudge.
        func glide(to target: CGPoint) {
            timer?.invalidate()
            if Brand.reduceMotion { at = target; place(at); return }
            let from = at
            let d = hypot(target.x - from.x, target.y - from.y)
            let duration = min(0.9, max(0.2, 0.12 + d / 2200))
            let start = Date()
            timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] t in
                guard let self else { t.invalidate(); return }
                let u = min(1, Date().timeIntervalSince(start) / duration)
                let e = 10 * pow(u, 3) - 15 * pow(u, 4) + 6 * pow(u, 5)
                self.at = CGPoint(x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e)
                self.place(self.at)
                if u >= 1 { t.invalidate() }
            }
        }

        /// The animated green square (`Brand.pointSquare`), eased in from
        /// 95%. It stays while the arrow rests, and goes on the next move,
        /// a clear or park, the ×, or `Presence.squareSeconds` (or the
        /// style's `seconds`; 0 keeps it until cleared) after it was drawn.
        func highlight(_ rect: CGRect?, style: Brand.FocusStyle = Brand.FocusStyle()) {
            squareTimer?.invalidate()
            guard let rect else { ring.orderOut(nil); return }
            let seconds = style.seconds ?? Presence.squareSeconds
            if seconds > 0 {
                squareTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
                    self?.ring.orderOut(nil)
                }
            }
            let pad: CGFloat = 9 + style.width  // room for the glow
            ring.setFrame(Presence.toAppKit(rect).insetBy(dx: -pad, dy: -pad), display: true)
            if let host = ring.contentView?.layer {
                host.sublayers?.forEach { $0.removeFromSuperlayer() }
                let bounds = CGRect(origin: .zero, size: ring.frame.size)
                let halo = Brand.pointSquare(around: bounds.insetBy(dx: pad, dy: pad), in: bounds, style: style)
                host.addSublayer(halo)
                Brand.enter(halo)
            }
            ring.orderFrontRegardless()
            arrow.orderFrontRegardless()
            tagPanel.orderFrontRegardless()
        }

        func handle(_ obj: [String: Any]) {
            switch obj["cmd"] as? String {
            case "move":
                guard !tagOnly, let x = obj["x"] as? Double, let y = obj["y"] as? Double else { return }
                wake()
                let w = obj["w"] as? Double ?? 0, h = obj["h"] as? Double ?? 0
                let rect = CGRect(x: x, y: y, width: w, height: h)
                // Aim just inside the control's lower-left third, so the
                // arrow points AT it rather than covering its label.
                let aim = CGPoint(x: x + min(w * 0.5, 24), y: y + h * 0.7)
                glide(to: Presence.toAppKit(aim))
                highlight((obj["highlight"] as? Bool ?? false) && w > 0 && h > 0 ? rect : nil,
                          style: Brand.FocusStyle(obj["style"]))
            case "say":
                tag.setBubble(obj["text"] as? String ?? "")
                place(at)
            case "clear":
                highlight(nil)
            case "park":
                guard !tagOnly else { return }
                // Resting, it goes back unseen: only a move shows it again.
                highlight(nil)
                glide(to: Controller.parking())
            case "wait":
                lastAction = Date()
                tag.setWait(obj["seconds"] as? Double ?? 0)
                place(at)
            default:
                break
            }
        }

        func fadeOut(_ done: @escaping () -> Void) {
            ring.orderOut(nil)
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.25
                ctx.timingFunction = Brand.easeIn
                arrow.animator().alphaValue = 0
                tagPanel.animator().alphaValue = 0
            } completionHandler: { done() }
        }
    }

    /// Read commands until stdin closes, the owner dies, or it goes idle.
    static func run(name: String, initial: String, parent: pid_t?, idle: TimeInterval,
                    posFile: String? = nil, tagOnly: Bool = false, rest: TimeInterval = 0) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let ctl = Controller(initial: initial, name: name, posFile: posFile,
                             tagOnly: tagOnly, rest: rest)
        var lastCommand = Date()
        var quitting = false
        // Main thread only. The fade is a courtesy: exit follows regardless.
        func quit() {
            if quitting { return }
            quitting = true
            ctl.fadeOut { exit(0) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { exit(0) }
        }
        // The × on the tag: tell the owner, then go, whether or not it listens.
        ctl.tag.onClose = {
            FileHandle.standardOutput.write("{\"event\":\"dismiss\"}\n".data(using: .utf8)!)
            quit()
        }
        ctl.tag.onSkip = {
            FileHandle.standardOutput.write("{\"event\":\"skip\"}\n".data(using: .utf8)!)
        }
        let guardInput = InputGuard { by in
            FileHandle.standardOutput.write("{\"event\":\"stop\",\"by\":\"\(by)\"}\n".data(using: .utf8)!)
        }
        // Checked often enough that the rest lands close to its second.
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in ctl.restIfIdle() }
        DispatchQueue(label: "tn.acme.agentx.presence.stdin").async {
            while let line = readLine(strippingNewline: true) {
                guard let data = line.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
                DispatchQueue.main.async {
                    lastCommand = Date()
                    if obj["cmd"] as? String == "guard" {
                        guardInput.set(esc: obj["esc"] as? Bool ?? false, mouse: obj["mouse"] as? Bool ?? false)
                    } else { ctl.handle(obj) }
                }
            }
            DispatchQueue.main.async { quit() }
        }
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
            let orphaned = getppid() == 1 || (parent.map { kill($0, 0) != 0 && errno == ESRCH } ?? false)
            let idled = idle > 0 && Date().timeIntervalSince(lastCommand) > idle
            if orphaned || idled { quit() }
        }
        app.run()
    }
}
