import AppKit

/// Marks an agent draws over the live screen (#3414): lines, arrows, boxes,
/// ellipses, freehand paths, text and highlights.
///
/// One transparent, click-through panel per display, above the person's
/// windows. Nothing is copied from the screen and nothing reaches the app
/// underneath: it keeps running and keeps taking the mouse and keyboard.
///
/// Long-lived, so a mark shows as soon as its line arrives. Driven over
/// stdin, one JSON object per line:
///
///   {"cmd":"shape","id":"sun","kind":"ellipse","x":900,"y":80,"w":120,"h":120,
///    "color":"#F59E0B","width":4,"fill":true,"fade":0}
///   {"cmd":"shape","id":"road","kind":"line","points":[[100,700],[1200,640]]}
///   {"cmd":"shape","kind":"text","x":120,"y":40,"text":"Home","size":28}
///   {"cmd":"clear"}            every mark
///   {"cmd":"clear","id":"sun"} one mark
///   {"cmd":"share","on":true}  show the marks to screen capture (a recording
///                              or a screenshot that asks for them)
///   {"cmd":"ping"}             nothing; keeps an idle overlay alive
///
/// Kinds: line, arrow (head at the last point), path (freehand), rect,
/// ellipse, underline (under the rect), highlight (a marker wash over the
/// rect), text (top-left at x, y). A shape with an id already drawn
/// replaces it. `fade` seconds > 0 takes the mark away on its own.
///
/// Reports on stdout, one JSON object per line: {"event":"shown","id":…}
/// once a mark is on screen, so its owner can time call to screen.
///
/// Coordinates are accessibility coordinates (top-left origin, global),
/// the same as `read`, `ocr`, `point` and `presence`.
///
/// Hidden from screen capture by default (sharingType .none), so `capture`
/// and the agent's own screenshots read the app, not the marks.
///
/// It never outlives its owner: EOF, the owner's death (`--parent`, or
/// being re-parented to launchd) or `--idle` seconds without a command end
/// it, and every mark with it.
enum Annotate {

    struct Mark {
        let id: String
        let kind: String
        /// AppKit global coordinates.
        let points: [CGPoint]
        let rect: CGRect
        let color: NSColor
        let width: CGFloat
        let fill: Bool
        let text: String
        let size: CGFloat
    }

    static let named: [String: UInt32] = [
        "red": 0xEF4444, "orange": 0xF97316, "yellow": 0xFACC15, "green": 0x22C55E,
        "blue": 0x1F66E5, "teal": 0x14B8A6, "purple": 0x8B5CF6, "pink": 0xEC4899,
        "brown": 0x92400E, "black": 0x0A0A0A, "white": 0xFFFFFF, "gray": 0x6B7280, "grey": 0x6B7280,
    ]

    /// "#RRGGBB", "#RRGGBBAA" or a plain name; anything else is AgentX blue.
    static func color(_ v: Any?) -> NSColor {
        guard let s = (v as? String)?.trimmingCharacters(in: .whitespaces).lowercased(), !s.isEmpty else { return Brand.accent }
        var hex: UInt32 = 0, alpha: CGFloat = 1
        if let n = named[s] { hex = n }
        else if s.hasPrefix("#"), let n = UInt32(s.dropFirst(), radix: 16) {
            if s.count == 9 { hex = n >> 8; alpha = CGFloat(n & 0xff) / 255 }
            else if s.count == 7 { hex = n }
            else { return Brand.accent }
        } else { return Brand.accent }
        return NSColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                       blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
    }

    static func mark(_ o: [String: Any], serial: Int) -> Mark? {
        let kind = o["kind"] as? String ?? ""
        let num = { (k: String) in (o[k] as? NSNumber).map { CGFloat($0.doubleValue) } }
        let pts = (o["points"] as? [[Any]] ?? []).compactMap { p -> CGPoint? in
            guard p.count >= 2, let x = p[0] as? NSNumber, let y = p[1] as? NSNumber else { return nil }
            return Presence.toAppKit(CGPoint(x: x.doubleValue, y: y.doubleValue))
        }
        var rect = CGRect.zero
        if let x = num("x"), let y = num("y") {
            rect = Presence.toAppKit(CGRect(x: x, y: y, width: num("w") ?? 0, height: num("h") ?? 0))
        }
        switch kind {
        case "line", "arrow", "path": if pts.count < 2 { return nil }
        case "rect", "ellipse", "underline", "highlight": if rect.width <= 0 || rect.height <= 0 { return nil }
        case "text": if (o["text"] as? String ?? "").isEmpty || (num("x") == nil) { return nil }
        default: return nil
        }
        return Mark(id: o["id"] as? String ?? "m\(serial)", kind: kind, points: pts, rect: rect,
                    color: color(o["color"]), width: max(1, min(40, num("width") ?? 4)),
                    fill: o["fill"] as? Bool ?? false, text: o["text"] as? String ?? "",
                    size: max(8, min(200, num("size") ?? 24)))
    }

    /// One display's marks, drawn in its own coordinates.
    final class Canvas: NSView {
        var marks: [Mark] = []
        override var isFlipped: Bool { false }

        override func draw(_ dirtyRect: NSRect) {
            guard let screen = window?.frame.origin else { return }
            let shift = { (p: CGPoint) in CGPoint(x: p.x - screen.x, y: p.y - screen.y) }
            for m in marks {
                let r = m.rect.offsetBy(dx: -screen.x, dy: -screen.y)
                let path = NSBezierPath()
                path.lineWidth = m.width
                path.lineCapStyle = .round
                path.lineJoinStyle = .round
                m.color.set()
                switch m.kind {
                case "line", "path", "arrow":
                    let ps = m.points.map(shift)
                    path.move(to: ps[0])
                    for p in ps.dropFirst() { path.line(to: p) }
                    path.stroke()
                    if m.kind == "arrow" { arrowHead(from: ps[ps.count - 2], to: ps[ps.count - 1], width: m.width).fill() }
                case "rect":
                    path.appendRoundedRect(r, xRadius: 6, yRadius: 6)
                    if m.fill { path.fill() } else { path.stroke() }
                case "ellipse":
                    path.appendOval(in: r)
                    if m.fill { path.fill() } else { path.stroke() }
                case "underline":
                    path.move(to: CGPoint(x: r.minX, y: r.minY - m.width))
                    path.line(to: CGPoint(x: r.maxX, y: r.minY - m.width))
                    path.stroke()
                case "highlight":
                    m.color.withAlphaComponent(0.3).setFill()
                    NSBezierPath(roundedRect: r, xRadius: 4, yRadius: 4).fill()
                case "text":
                    let font = NSFont.systemFont(ofSize: m.size, weight: .semibold)
                    let s = NSAttributedString(string: m.text, attributes: [
                        .font: font, .foregroundColor: m.color,
                        .strokeColor: NSColor.white.withAlphaComponent(0.85), .strokeWidth: -2.5,
                    ])
                    // x, y is the text's top-left.
                    s.draw(at: CGPoint(x: r.minX, y: r.minY - s.size().height))
                default: break
                }
            }
        }

        private func arrowHead(from a: CGPoint, to b: CGPoint, width: CGFloat) -> NSBezierPath {
            let angle = atan2(b.y - a.y, b.x - a.x)
            let len = max(14, width * 4), spread = CGFloat.pi / 7
            let head = NSBezierPath()
            head.move(to: b)
            head.line(to: CGPoint(x: b.x - len * cos(angle - spread), y: b.y - len * sin(angle - spread)))
            head.line(to: CGPoint(x: b.x - len * cos(angle + spread), y: b.y - len * sin(angle + spread)))
            head.close()
            return head
        }
    }

    private final class Controller {
        var panels: [NSPanel] = []
        var marks: [Mark] = []
        var fades: [String: DispatchWorkItem] = [:]
        var shared = false
        var serial = 0

        init() { layout() }

        /// A panel over every display; redone when displays change.
        func layout() {
            panels.forEach { $0.orderOut(nil) }
            panels = NSScreen.screens.map { screen in
                let p = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                                backing: .buffered, defer: false)
                // Above the person's windows and the agent's own cursor panels.
                p.level = .statusBar
                p.isOpaque = false
                p.backgroundColor = .clear
                p.hasShadow = false
                p.ignoresMouseEvents = true
                p.sharingType = shared ? .readOnly : .none
                p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
                p.setFrame(screen.frame, display: false)
                p.contentView = Canvas(frame: NSRect(origin: .zero, size: screen.frame.size))
                p.orderFrontRegardless()
                return p
            }
            redraw()
        }

        func redraw() {
            for p in panels {
                guard let c = p.contentView as? Canvas else { continue }
                // Every display gets every mark: what falls off its edge is clipped.
                c.marks = marks
                c.needsDisplay = true
                c.displayIfNeeded()
            }
        }

        func remove(_ id: String) {
            fades.removeValue(forKey: id)?.cancel()
            marks.removeAll { $0.id == id }
        }

        func handle(_ o: [String: Any]) {
            switch o["cmd"] as? String {
            case "shape":
                serial += 1
                guard let m = Annotate.mark(o, serial: serial) else {
                    emit(["event": "refused", "id": o["id"] as? String ?? ""]); return
                }
                remove(m.id)
                marks.append(m)
                redraw()
                emit(["event": "shown", "id": m.id])
                if let fade = (o["fade"] as? NSNumber)?.doubleValue, fade > 0 {
                    let work = DispatchWorkItem { [weak self] in self?.remove(m.id); self?.redraw() }
                    fades[m.id] = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + fade, execute: work)
                }
            case "clear":
                if let id = o["id"] as? String, !id.isEmpty { remove(id) }
                else { fades.values.forEach { $0.cancel() }; fades = [:]; marks = [] }
                redraw()
            case "share":
                shared = o["on"] as? Bool ?? false
                panels.forEach { $0.sharingType = shared ? .readOnly : .none }
                emit(["event": "shared", "on": shared])
            default:
                break
            }
        }

        func emit(_ o: [String: Any]) {
            guard var d = try? JSONSerialization.data(withJSONObject: o) else { return }
            d.append(0x0a)
            FileHandle.standardOutput.write(d)
        }
    }

    /// Read commands until stdin closes, the owner dies, or it goes idle.
    static func run(parent: pid_t?, idle: TimeInterval) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let ctl = Controller()
        var lastCommand = Date()
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                               object: nil, queue: .main) { _ in ctl.layout() }
        DispatchQueue(label: "tn.acme.agentx.annotate.stdin").async {
            while let line = readLine(strippingNewline: true) {
                guard let data = line.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
                DispatchQueue.main.async {
                    lastCommand = Date()
                    ctl.handle(obj)
                }
            }
            DispatchQueue.main.async { exit(0) }
        }
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
            let orphaned = getppid() == 1 || (parent.map { kill($0, 0) != 0 && errno == ESRCH } ?? false)
            let idled = idle > 0 && Date().timeIntervalSince(lastCommand) > idle
            if orphaned || idled { exit(0) }
        }
        app.run()
    }
}
