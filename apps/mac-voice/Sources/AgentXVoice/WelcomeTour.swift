import AppKit

/// The welcome window's dry run (#3428): an AgentX pointer glides over the
/// screen, stops at a few places and says what it would do there. A
/// click-through window over everything: it takes no key, clicks nothing,
/// reads nothing and sends nothing. Where it goes is WelcomeMath's.
@MainActor
final class WelcomeTour {
    private var window: NSWindow?
    private var timer: Timer?

    func play(on screen: NSScreen, button: (x: Double, y: Double), talk: String, done: @escaping () -> Void) {
        stop()
        let v = screen.visibleFrame
        let stops = WelcomeMath.stops(frame: (Double(v.minX), Double(v.minY), Double(v.width), Double(v.height)),
                                      button: button, talk: talk)
        let mouse = NSEvent.mouseLocation
        let start = (x: Double(mouse.x), y: Double(mouse.y))
        let w = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        w.isOpaque = false
        w.backgroundColor = .clear
        w.ignoresMouseEvents = true
        w.level = .screenSaver
        w.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        let view = TourView(frame: NSRect(origin: .zero, size: screen.frame.size))
        w.contentView = view
        // AppKit pushes a new screen-sized window below the menu bar, which
        // would draw every stop a menu bar's height too low. setFrame is not
        // constrained, so the overlay covers the whole screen.
        w.setFrame(screen.frame, display: false)
        w.orderFrontRegardless()
        window = w

        let origin = screen.frame.origin
        let began = Date()
        let length = WelcomeMath.duration(stops: stops.count)
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
            Task { @MainActor in
                let t = Date().timeIntervalSince(began)
                let p = WelcomeMath.at(t, start: start, stops: stops)
                view.point = NSPoint(x: p.x - Double(origin.x), y: p.y - Double(origin.y))
                view.caption = p.caption
                view.needsDisplay = true
                if t >= length { self?.stop(); done() }
            }
        }
    }

    func stop() {
        timer?.invalidate(); timer = nil
        window?.orderOut(nil); window = nil
    }
}

/// The pointer (the brand blue arrow, white edge) and its caption card.
private final class TourView: NSView {
    var point = NSPoint.zero
    var caption: String?

    override func draw(_ dirtyRect: NSRect) {
        // The arrow's tip is the point; it is drawn pointing up-left.
        let s: CGFloat = 1.6
        let tip = point
        let arrow = NSBezierPath()
        let shape: [(CGFloat, CGFloat)] = [(0, 0), (0, -22), (6, -16), (10, -26), (14, -24), (10, -15), (18, -15)]
        arrow.move(to: tip)
        for (x, y) in shape.dropFirst() { arrow.line(to: NSPoint(x: tip.x + x * s, y: tip.y + y * s)) }
        arrow.close()
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 6
        shadow.shadowOffset = NSSize(width: 0, height: -2)
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
        shadow.set()
        Brand.primary.setFill()
        arrow.fill()
        NSGraphicsContext.restoreGraphicsState()
        NSColor.white.setStroke()
        arrow.lineWidth = 2
        arrow.stroke()

        guard let caption, !caption.isEmpty else { return }
        let font = NSFont.systemFont(ofSize: 17, weight: .semibold)
        let text = NSAttributedString(string: caption, attributes: [.font: font, .foregroundColor: NSColor.white])
        let size = text.size()
        let pad = NSSize(width: 14, height: 9)
        var box = NSRect(x: tip.x + 30, y: tip.y - 44 - size.height,
                         width: size.width + pad.width * 2, height: size.height + pad.height * 2)
        // Keep the card on screen.
        box.origin.x = min(max(8, box.origin.x), bounds.maxX - box.width - 8)
        box.origin.y = min(max(8, box.origin.y), bounds.maxY - box.height - 8)
        let card = NSBezierPath(roundedRect: box, xRadius: 10, yRadius: 10)
        NSColor(white: 0.08, alpha: 0.92).setFill()
        card.fill()
        NSColor(white: 1, alpha: 0.14).setStroke()
        card.lineWidth = 1
        card.stroke()
        text.draw(at: NSPoint(x: box.minX + pad.width, y: box.minY + pad.height))
    }
}
