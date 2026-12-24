import AppKit

/// Small floating control bar for on-screen marks (#3776).
///
/// Sits in its own clickable panel above the click-through canvas on every
/// display so the person can always hide/show or close an agent's drawing,
/// even when a whiteboard covers the screen. Styled with the Hub's Orca
/// tokens (`Brand.swift`): quiet monochrome chrome, Lucide vector cross,
/// sentence case, no emoji.
final class AnnotateBar: NSView, NSViewToolTipOwner {
    /// True while marks are temporarily hidden (bar stays visible with "Show").
    var marksHidden = false { didSet { if oldValue != marksHidden { updateTooltips(); needsDisplay = true } } }
    var onToggleHide: (() -> Void)?
    var onClose: (() -> Void)?

    static let height: CGFloat = 30
    static let padX: CGFloat = 10
    static let toggleWidth: CGFloat = 68
    static let closeWidth: CGFloat = 72
    static let dividerGap: CGFloat = 1
    static let size = NSSize(width: toggleWidth + dividerGap + closeWidth, height: height)

    private enum Hit { case none, toggle, close }
    private var hovered: Hit = .none
    private var pressed: Hit = .none
    private var dragFrom: NSPoint?
    private var windowFrom: NSPoint = .zero
    private var dragged = false
    private var tracker: NSTrackingArea?

    override init(frame: NSRect) {
        super.init(frame: NSRect(origin: .zero, size: AnnotateBar.size))
        wantsLayer = true
        updateTooltips()
    }
    required init?(coder: NSCoder) { fatalError() }

    override var fittingSize: NSSize { AnnotateBar.size }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private var toggleRect: NSRect {
        NSRect(x: 0, y: 0, width: AnnotateBar.toggleWidth, height: bounds.height)
    }
    private var closeRect: NSRect {
        NSRect(x: AnnotateBar.toggleWidth + AnnotateBar.dividerGap, y: 0,
               width: AnnotateBar.closeWidth, height: bounds.height)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracker { removeTrackingArea(tracker) }
        let area = NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracker = area
    }

    private func updateTooltips() {
        removeAllToolTips()
        addToolTip(toggleRect, owner: self, userData: UnsafeMutableRawPointer(bitPattern: 1))
        addToolTip(closeRect, owner: self, userData: UnsafeMutableRawPointer(bitPattern: 2))
    }

    func view(_ view: NSView, stringForToolTip tag: NSView.ToolTipTag, point: NSPoint, userData data: UnsafeMutableRawPointer?) -> String {
        if data == UnsafeMutableRawPointer(bitPattern: 1) {
            return marksHidden ? "Show overlay" : "Hide overlay"
        }
        return "Close overlay (Esc twice)"
    }

    private func hitAt(_ p: NSPoint) -> Hit {
        if toggleRect.contains(p) { return .toggle }
        if closeRect.contains(p) { return .close }
        return .none
    }

    override func draw(_ dirtyRect: NSRect) {
        let card = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5),
                                xRadius: Brand.Radius.base, yRadius: Brand.Radius.base)
        Brand.surface.setFill()
        card.fill()

        // Subtle hover/press surface tint clipped to the card's rounded shape.
        if hovered != .none || pressed != .none {
            NSGraphicsContext.saveGraphicsState()
            card.addClip()
            let active = pressed != .none ? pressed : hovered
            let r = active == .toggle ? toggleRect : closeRect
            let alpha: CGFloat = pressed != .none ? 0.14 : 0.08
            (Brand.dark ? NSColor.white : NSColor.black).withAlphaComponent(alpha).setFill()
            r.fill()
            NSGraphicsContext.restoreGraphicsState()
        }

        Brand.hairline.setStroke()
        card.lineWidth = 1
        card.stroke()

        // Hairline divider between Hide/Show and Close.
        let div = NSBezierPath()
        let dx = AnnotateBar.toggleWidth + 0.5
        div.move(to: NSPoint(x: dx, y: 6))
        div.line(to: NSPoint(x: dx, y: bounds.height - 6))
        div.lineWidth = 1
        Brand.hairline.setStroke()
        div.stroke()

        // Left action: Hide / Show (with small accent dot when marks are hidden).
        let label = marksHidden ? "Show" : "Hide"
        let labelColor = marksHidden ? Brand.accent : Brand.text
        if marksHidden {
            let dot = NSRect(x: toggleRect.minX + 12, y: toggleRect.midY - 3, width: 6, height: 6)
            Brand.accent.setFill()
            NSBezierPath(ovalIn: dot).fill()
            drawText(label, in: NSRect(x: toggleRect.minX + 18, y: 0, width: toggleRect.width - 22, height: bounds.height),
                     color: labelColor)
        } else {
            drawText(label, in: toggleRect, color: labelColor)
        }

        // Right action: Close + Lucide `x` vector strokes.
        let textR = NSRect(x: closeRect.minX + 8, y: 0, width: 38, height: bounds.height)
        drawText("Close", in: textR, color: Brand.text)
        let cx = closeRect.maxX - 18, cy = closeRect.midY, half: CGFloat = 3.5
        let cross = NSBezierPath()
        cross.move(to: NSPoint(x: cx - half, y: cy - half))
        cross.line(to: NSPoint(x: cx + half, y: cy + half))
        cross.move(to: NSPoint(x: cx - half, y: cy + half))
        cross.line(to: NSPoint(x: cx + half, y: cy - half))
        cross.lineWidth = 1.5
        cross.lineCapStyle = .round
        Brand.muted.setStroke()
        cross.stroke()
    }

    private func drawText(_ s: String, in r: NSRect, color: NSColor) {
        let a: [NSAttributedString.Key: Any] = [
            .font: Brand.body(size: 12, weight: .medium),
            .foregroundColor: color,
        ]
        let sz = (s as NSString).size(withAttributes: a)
        (s as NSString).draw(at: NSPoint(x: r.midX - sz.width / 2, y: r.midY - sz.height / 2), withAttributes: a)
    }

    // MARK: Mouse

    override func mouseMoved(with event: NSEvent) {
        let next = hitAt(convert(event.locationInWindow, from: nil))
        if next != hovered { hovered = next; needsDisplay = true }
    }

    override func mouseExited(with event: NSEvent) {
        if hovered != .none { hovered = .none; needsDisplay = true }
    }

    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        pressed = hitAt(p)
        dragFrom = NSEvent.mouseLocation
        windowFrom = window?.frame.origin ?? .zero
        dragged = false
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let from = dragFrom, let w = window else { return }
        let now = NSEvent.mouseLocation
        let dx = now.x - from.x, dy = now.y - from.y
        if !dragged && hypot(dx, dy) < 3 { return }
        dragged = true
        if pressed != .none { pressed = .none; needsDisplay = true }
        w.setFrameOrigin(NSPoint(x: windowFrom.x + dx, y: windowFrom.y + dy))
    }

    override func mouseUp(with event: NSEvent) {
        let was = pressed
        let wasDragged = dragged
        pressed = .none
        dragFrom = nil
        dragged = false
        needsDisplay = true
        guard !wasDragged else { return }
        let p = convert(event.locationInWindow, from: nil)
        guard hitAt(p) == was else { return }
        switch was {
        case .toggle: onToggleHide?()
        case .close: onClose?()
        case .none: break
        }
    }
}
