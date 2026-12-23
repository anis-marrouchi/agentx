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
///   {"cmd":"shape","id":"agentx-panel","kind":"panel","text":"✊ ✋ ✌️","size":140,"at":"center"}
///   {"cmd":"clear"}            every mark
///   {"cmd":"shape","id":"penalty","kind":"focus","x":600,"y":300,"w":220,"h":60,
///    "style":{"shape":"rounded","colors":["#8B5CF6","#EC4899"],"animate":"spin"},
///    "label":"penalty λ‖w‖²","labelAt":"below","group":"l2"}
///   {"cmd":"clear","id":"sun"} one mark
///   {"cmd":"clear","group":"l2"} every mark of a group
///   {"cmd":"shape","kind":"rect","follow":true,...}  a mark with follow:true moves
///                              with the page when the person scrolls (not focus or panel)
///   {"cmd":"share","on":true}  show the marks to screen capture (a recording
///                              or a screenshot that asks for them)
///   {"cmd":"ping"}             nothing; keeps an idle overlay alive
///
/// Kinds: line, arrow (head at the last point), path (freehand), rect,
/// ellipse, underline (under the rect), highlight (a marker wash over the
/// rect), focus (the animated square of `point`, `style` as there; #3446),
/// text (top-left at x, y). rect, ellipse, highlight and focus take a
/// `label`: its words sit beside the area in a small card, with a short
/// arrow to it, on `labelAt` or the first side with room (above, below,
/// right, left). A shape with an id already drawn replaces it. `fade` seconds > 0 takes the mark away on its own.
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
        let style: Brand.FocusStyle
        let group: String
        /// Tells a redrawn mark from the one it replaced (its focus layer).
        let serial: Int
        /// The label's card and its arrow, AppKit global; nil: no label.
        let label: Label?
        /// Moves with the page when the person scrolls (#3414).
        var follow = false

        /// The same mark, `dx`, `dy` further (AppKit points).
        func moved(dx: CGFloat, dy: CGFloat) -> Mark {
            var m = Mark(id: id, kind: kind, points: points.map { CGPoint(x: $0.x + dx, y: $0.y + dy) },
                         rect: rect.offsetBy(dx: dx, dy: dy), color: color, width: width, fill: fill,
                         text: text, size: size, style: style, group: group, serial: serial,
                         label: label.map { Label(text: $0.text, frame: $0.frame.offsetBy(dx: dx, dy: dy),
                                                  from: CGPoint(x: $0.from.x + dx, y: $0.from.y + dy),
                                                  to: CGPoint(x: $0.to.x + dx, y: $0.to.y + dy)) })
            m.follow = follow
            return m
        }
    }

    struct Label {
        let text: NSAttributedString
        let frame: CGRect
        let from: CGPoint
        let to: CGPoint
    }

    /// Where a label goes: on `side`, or the first side with room on the
    /// display under the area. `rect` and the answer are AppKit global.
    static func place(_ words: String, by rect: CGRect, side: String?) -> Label {
        let text = NSAttributedString(string: words, attributes: [
            .font: NSFont.systemFont(ofSize: 16, weight: .semibold), .foregroundColor: Brand.text,
        ])
        let size = CGSize(width: ceil(text.size().width) + 16, height: ceil(text.size().height) + 8)
        let gap: CGFloat = 28, edge: CGFloat = 4
        let mid = CGPoint(x: rect.midX, y: rect.midY)
        let screen = (NSScreen.screens.first { $0.frame.contains(mid) } ?? NSScreen.main)?.frame ?? rect
        let room: [String: Bool] = [
            "above": rect.maxY + gap + size.height <= screen.maxY - edge,
            "below": rect.minY - gap - size.height >= screen.minY + edge,
            "right": rect.maxX + gap + size.width <= screen.maxX - edge,
            "left": rect.minX - gap - size.width >= screen.minX + edge,
        ]
        let chosen = side ?? ["above", "below", "right", "left"].first { room[$0] == true } ?? "above"
        let clampX = { (x: CGFloat) in min(max(x, screen.minX + edge), screen.maxX - edge - size.width) }
        let clampY = { (y: CGFloat) in min(max(y, screen.minY + edge), screen.maxY - edge - size.height) }
        var frame: CGRect, from: CGPoint, to: CGPoint
        switch chosen {
        case "below":
            frame = CGRect(origin: CGPoint(x: clampX(rect.midX - size.width / 2), y: rect.minY - gap - size.height), size: size)
            from = CGPoint(x: frame.midX, y: frame.maxY); to = CGPoint(x: min(max(frame.midX, rect.minX + 6), rect.maxX - 6), y: rect.minY - 4)
        case "right":
            frame = CGRect(origin: CGPoint(x: rect.maxX + gap, y: clampY(rect.midY - size.height / 2)), size: size)
            from = CGPoint(x: frame.minX, y: frame.midY); to = CGPoint(x: rect.maxX + 4, y: min(max(frame.midY, rect.minY + 6), rect.maxY - 6))
        case "left":
            frame = CGRect(origin: CGPoint(x: rect.minX - gap - size.width, y: clampY(rect.midY - size.height / 2)), size: size)
            from = CGPoint(x: frame.maxX, y: frame.midY); to = CGPoint(x: rect.minX - 4, y: min(max(frame.midY, rect.minY + 6), rect.maxY - 6))
        default:
            frame = CGRect(origin: CGPoint(x: clampX(rect.midX - size.width / 2), y: rect.maxY + gap), size: size)
            from = CGPoint(x: frame.midX, y: frame.minY); to = CGPoint(x: min(max(frame.midX, rect.minX + 6), rect.maxX - 6), y: rect.maxY + 4)
        }
        return Label(text: text, frame: frame, from: from, to: to)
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
        case "rect", "ellipse", "underline", "highlight", "focus": if rect.width <= 0 || rect.height <= 0 { return nil }
        case "text": if (o["text"] as? String ?? "").isEmpty || (num("x") == nil) { return nil }
        case "panel": if (o["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
        default: return nil
        }
        let size = max(8, min(200, num("size") ?? 24))
        if kind == "panel" { rect = panelFrame(o["text"] as? String ?? "", size: size, at: o["at"] as? String ?? "center") }
        let style = Brand.FocusStyle(o["style"])
        // A panel's words are white on its dark card unless a colour is asked.
        let tint = kind == "focus" ? style.glow : kind == "panel" && o["color"] == nil ? .white : color(o["color"])
        let words = (o["label"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let side = (o["labelAt"] as? String).flatMap { ["above", "below", "left", "right"].contains($0) ? $0 : nil }
        let label = !words.isEmpty && ["rect", "ellipse", "highlight", "focus"].contains(kind)
            ? place(words, by: rect, side: side) : nil
        var made = Mark(id: o["id"] as? String ?? "m\(serial)", kind: kind, points: pts, rect: rect,
                    color: tint, width: max(1, min(40, num("width") ?? 4)),
                    fill: o["fill"] as? Bool ?? false, text: o["text"] as? String ?? "",
                    size: size, style: style,
                    group: o["group"] as? String ?? "", serial: serial, label: label)
        // A focus mark is a layer placed once, and a panel sits on the display: neither follows.
        made.follow = o["follow"] as? Bool ?? false && kind != "focus" && kind != "panel"
        return made
    }

    /// A panel's words: bold, centred, as measured and as drawn (#3415).
    static func panelText(_ text: String, size: CGFloat, color: NSColor = .white) -> NSAttributedString {
        let para = NSMutableParagraphStyle()
        para.alignment = .center
        return NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: size, weight: .bold), .foregroundColor: color, .paragraphStyle: para,
        ])
    }

    /// WCAG relative luminance of a colour, 0 (black) to 1 (white).
    static func luminance(_ c: NSColor) -> CGFloat {
        guard let s = c.usingColorSpace(.sRGB) else { return 0.5 }
        let lin = { (v: CGFloat) in v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(s.redComponent) + 0.7152 * lin(s.greenComponent) + 0.0722 * lin(s.blueComponent)
    }

    /// A text mark's card (#3537): dark, or light for dark words, whichever
    /// gives the words more contrast. The screen behind it no longer matters.
    static func textCard(for words: NSColor) -> (fill: NSColor, edge: NSColor) {
        let l = luminance(words)
        let onDark = (l + 0.05) / 0.05, onLight = 1.05 / (l + 0.05)
        return onDark >= onLight
            ? (NSColor(white: 0.08, alpha: 0.9), NSColor(white: 1, alpha: 0.14))
            : (NSColor(white: 0.98, alpha: 0.94), NSColor(white: 0, alpha: 0.12))
    }

    /// A text mark: its words on their own rounded card, `topLeft` the
    /// card's top-left in the view's (unflipped) coordinates.
    static func drawText(_ text: String, topLeft: CGPoint, size: CGFloat, color: NSColor) {
        let s = NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: size, weight: .semibold), .foregroundColor: color,
        ])
        let pad = CGSize(width: max(6, size * 0.4), height: max(3, size * 0.18))
        let box = s.size()
        let card = CGRect(x: topLeft.x, y: topLeft.y - box.height - 2 * pad.height,
                          width: ceil(box.width) + 2 * pad.width, height: ceil(box.height) + 2 * pad.height)
        let radius = min(14, card.height * 0.3)
        let path = NSBezierPath(roundedRect: card, xRadius: radius, yRadius: radius)
        let (fill, edge) = textCard(for: color)
        fill.setFill()
        path.fill()
        path.lineWidth = 1
        edge.setStroke()
        path.stroke()
        s.draw(at: CGPoint(x: card.minX + pad.width, y: card.minY + pad.height))
    }

    /// The card's padding around the words, across and down.
    static func panelPad(_ size: CGFloat) -> CGSize { CGSize(width: size * 0.45, height: size * 0.22) }

    /// A panel's card, AppKit global: sized to its words (wrapped at 90% of
    /// the display), on the display under the mouse, at `at`: center, top,
    /// bottom, a corner, or beside the mouse pointer; kept on that display.
    static func panelFrame(_ text: String, size: CGFloat, at: String) -> CGRect {
        let mouse = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main else { return .zero }
        let vis = screen.visibleFrame, pad = panelPad(size), margin: CGFloat = 32
        let box = panelText(text, size: size).boundingRect(
            with: CGSize(width: vis.width * 0.9 - 2 * pad.width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading])
        let w = min(vis.width - 2 * margin, ceil(box.width) + 2 + 2 * pad.width)
        let h = min(vis.height - 2 * margin, ceil(box.height) + 2 * pad.height)
        var o: CGPoint
        switch at {
        case "top": o = CGPoint(x: vis.midX - w / 2, y: vis.maxY - margin - h)
        case "bottom": o = CGPoint(x: vis.midX - w / 2, y: vis.minY + margin)
        case "top-left": o = CGPoint(x: vis.minX + margin, y: vis.maxY - margin - h)
        case "top-right": o = CGPoint(x: vis.maxX - margin - w, y: vis.maxY - margin - h)
        case "bottom-left": o = CGPoint(x: vis.minX + margin, y: vis.minY + margin)
        case "bottom-right": o = CGPoint(x: vis.maxX - margin - w, y: vis.minY + margin)
        // Below and right of the pointer's tip, clear of the arrow.
        case "pointer": o = CGPoint(x: mouse.x + 24, y: mouse.y - 24 - h)
        default: o = CGPoint(x: vis.midX - w / 2, y: vis.midY - h / 2)
        }
        o.x = max(vis.minX + 8, min(vis.maxX - 8 - w, o.x))
        o.y = max(vis.minY + 8, min(vis.maxY - 8 - h, o.y))
        return CGRect(origin: o, size: CGSize(width: w, height: h))
    }

    /// One display's marks, drawn in its own coordinates.
    final class Canvas: NSView {
        var marks: [Mark] = [] { didSet { syncFocus() } }
        /// The animated focus marks, as layers above the drawing, by serial.
        private var focus: [Int: CALayer] = [:]
        /// Their own layer-hosting view above the drawing: sublayers added to
        /// the drawn view's backing layer can take its drawing with them.
        private lazy var focusHost: CALayer = {
            let v = NSView(frame: bounds)
            v.autoresizingMask = [.width, .height]
            let l = CALayer()
            v.layer = l
            v.wantsLayer = true
            addSubview(v)
            return l
        }()
        override var isFlipped: Bool { false }

        /// Add the focus marks that are new, drop the ones that went: a
        /// mark already up keeps turning instead of starting over.
        private func syncFocus() {
            guard let screen = window?.frame.origin else { return }
            let live = Dictionary(uniqueKeysWithValues: marks.filter { $0.kind == "focus" }.map { ($0.serial, $0) })
            for (serial, l) in focus where live[serial] == nil { l.removeFromSuperlayer(); focus[serial] = nil }
            for (serial, m) in live where focus[serial] == nil {
                let pad = 9 + m.style.width
                let frame = m.rect.offsetBy(dx: -screen.x, dy: -screen.y).insetBy(dx: -pad, dy: -pad)
                let bounds = CGRect(origin: .zero, size: frame.size)
                let l = Brand.pointSquare(around: bounds.insetBy(dx: pad, dy: pad), in: bounds, style: m.style)
                l.frame = frame
                focusHost.addSublayer(l)
                Brand.enter(l)
                focus[serial] = l
            }
        }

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
                    // x, y is the card's top-left.
                    Annotate.drawText(m.text, topLeft: CGPoint(x: r.minX, y: r.minY), size: m.size, color: m.color)
                case "panel":
                    // A dark card, lifted by a soft shadow, the words centred in it.
                    let card = NSBezierPath(roundedRect: r, xRadius: min(32, m.size * 0.3), yRadius: min(32, m.size * 0.3))
                    NSGraphicsContext.saveGraphicsState()
                    let shadow = NSShadow()
                    shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
                    shadow.shadowBlurRadius = 24
                    shadow.shadowOffset = NSSize(width: 0, height: -6)
                    shadow.set()
                    NSColor(white: 0.08, alpha: 0.9).setFill()
                    card.fill()
                    NSGraphicsContext.restoreGraphicsState()
                    card.lineWidth = 1
                    NSColor(white: 1, alpha: 0.14).setStroke()
                    card.stroke()
                    let pad = Annotate.panelPad(m.size)
                    Annotate.panelText(m.text, size: m.size, color: m.color).draw(in: r.insetBy(dx: pad.width, dy: pad.height))
                default: break
                }
                if let label = m.label { draw(label, shift: shift, color: m.color) }
            }
        }

        /// A label: a small card with the words, and an arrow to the area.
        private func draw(_ label: Label, shift: (CGPoint) -> CGPoint, color: NSColor) {
            let a = shift(label.from), b = shift(label.to)
            let line = NSBezierPath()
            line.lineWidth = 2.5
            line.lineCapStyle = .round
            color.set()
            line.move(to: a)
            line.line(to: b)
            line.stroke()
            arrowHead(from: a, to: b, width: 2.5).fill()
            let o = shift(label.frame.origin)
            let card = NSBezierPath(roundedRect: CGRect(origin: o, size: label.frame.size), xRadius: 8, yRadius: 8)
            Brand.surface.withAlphaComponent(0.95).setFill()
            card.fill()
            card.lineWidth = 2
            color.setStroke()
            card.stroke()
            label.text.draw(at: CGPoint(x: o.x + 8, y: o.y + 4))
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
        /// Small clickable control bar on every display (#3776): sits above
        /// the click-through canvas so the person can hide, show or close.
        var bars: [NSPanel] = []
        var marks: [Mark] = []
        var fades: [String: DispatchWorkItem] = [:]
        var shared = false
        var marksHidden = false
        var serial = 0
        private var scrollMonitor: Any?
        /// Listen-only Esc-twice exit from any app (#3776); never steals single Esc.
        private lazy var inputGuard = InputGuard { [weak self] by in
            DispatchQueue.main.async {
                guard let self, !self.marks.isEmpty else { return }
                self.dismiss(by: by)
            }
        }

        init() { layout(); watchScroll() }

        /// Marks that follow the page move by what the person scrolls. A
        /// trackpad reports points; a wheel reports lines, taken as 10 points
        /// each (a guess, not measured).
        func watchScroll() {
            scrollMonitor = NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] e in
                guard let self, !self.marksHidden, self.marks.contains(where: { $0.follow }) else { return }
                let k: CGFloat = e.hasPreciseScrollingDeltas ? 1 : 10
                let dx = e.scrollingDeltaX * k, dy = -e.scrollingDeltaY * k
                if dx == 0 && dy == 0 { return }
                self.marks = self.marks.map { $0.follow ? $0.moved(dx: dx, dy: dy) : $0 }
                self.redraw()
            }
        }

        /// A canvas panel and companion control bar over every display; redone
        /// when displays change.
        func layout() {
            panels.forEach { $0.orderOut(nil) }
            bars.forEach { $0.orderOut(nil) }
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
            let barLevel = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
            bars = NSScreen.screens.map { screen in
                let origin = AnnotateRules.barOrigin(barSize: AnnotateBar.size, visibleFrame: screen.visibleFrame)
                let frame = NSRect(origin: origin, size: AnnotateBar.size)
                let p = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                                backing: .buffered, defer: false)
                p.level = barLevel
                p.isOpaque = false
                p.backgroundColor = .clear
                p.hasShadow = true
                p.ignoresMouseEvents = false
                p.sharingType = shared ? .readOnly : .none
                p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
                let bar = AnnotateBar(frame: NSRect(origin: .zero, size: AnnotateBar.size))
                bar.marksHidden = marksHidden
                bar.onToggleHide = { [weak self] in self?.toggleHidden() }
                bar.onClose = { [weak self] in self?.dismiss(by: "button") }
                p.contentView = bar
                p.setFrame(frame, display: false)
                return p
            }
            redraw()
            syncChrome()
        }

        func redraw() {
            let visible = marksHidden ? [] : marks
            for p in panels {
                guard let c = p.contentView as? Canvas else { continue }
                // Every display gets every mark: what falls off its edge is clipped.
                c.marks = visible
                c.needsDisplay = true
                c.displayIfNeeded()
            }
        }

        /// Show the control bar and arm Esc-twice only while at least one mark
        /// or panel is up.
        func syncChrome() {
            let active = !marks.isEmpty
            if !active { marksHidden = false }
            inputGuard.set(esc: active, mouse: false)
            for p in bars {
                if let bar = p.contentView as? AnnotateBar { bar.marksHidden = marksHidden }
                if active { p.orderFrontRegardless() } else { p.orderOut(nil) }
            }
        }

        func toggleHidden() {
            guard !marks.isEmpty else { return }
            marksHidden.toggle()
            redraw()
            syncChrome()
            emit(["event": marksHidden ? "hidden" : "restored"])
        }

        func dismiss(by: String) {
            fades.values.forEach { $0.cancel() }
            fades = [:]
            marks = []
            marksHidden = false
            redraw()
            syncChrome()
            emit(["event": "cleared", "by": by])
        }

        func remove(_ id: String) {
            fades.removeValue(forKey: id)?.cancel()
            marks.removeAll { $0.id == id }
        }

        private func screenSize(for rect: CGRect) -> CGSize? {
            let mid = CGPoint(x: rect.midX, y: rect.midY)
            return (NSScreen.screens.first { $0.frame.contains(mid) } ?? NSScreen.main)?.frame.size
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
                syncChrome()
                emit(["event": "shown", "id": m.id])
                let requested = (o["fade"] as? NSNumber)?.doubleValue ?? 0
                let scr = screenSize(for: m.rect)
                let fade = AnnotateRules.effectiveFade(
                    kind: m.kind, fill: m.fill,
                    width: Double(m.rect.width), height: Double(m.rect.height),
                    screenWidth: scr.map { Double($0.width) }, screenHeight: scr.map { Double($0.height) },
                    requestedFade: requested
                )
                if fade > 0 {
                    let work = DispatchWorkItem { [weak self] in
                        guard let self else { return }
                        self.remove(m.id)
                        self.redraw()
                        self.syncChrome()
                        self.emit(["event": "faded", "id": m.id])
                        if self.marks.isEmpty { self.emit(["event": "cleared", "by": "fade"]) }
                    }
                    fades[m.id] = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + fade, execute: work)
                }
            case "clear":
                if let id = o["id"] as? String, !id.isEmpty { remove(id) }
                else if let group = o["group"] as? String, !group.isEmpty {
                    marks.filter { $0.group == group }.forEach { remove($0.id) }
                } else { fades.values.forEach { $0.cancel() }; fades = [:]; marks = [] }
                redraw()
                syncChrome()
            case "share":
                shared = o["on"] as? Bool ?? false
                panels.forEach { $0.sharingType = shared ? .readOnly : .none }
                bars.forEach { $0.sharingType = shared ? .readOnly : .none }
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
