import AppKit

/// The part of an agent's presence the person can touch: one card holding
/// the initial badge, the name and the line it is saying.
///
/// It sits in its own panel, apart from the click-through arrow, so it can
/// take the mouse without the arrow ever stealing a click:
///
///   drag anywhere        move it; it stays there (pinned) for this agent
///   click ×              close: the owner ends what it was showing
///   click Skip           while the owner waits on the person: stop waiting
///   double-click line    dismiss the line for the rest of this overlay
///   double-click name    unpin; it rides next to the arrow again
///
/// The view is top-anchored: the name row stays put as the line comes and
/// goes, and the window grows or shrinks underneath it. A line that starts
/// in a right-to-left script mirrors the card.
final class PresenceTag: NSView {
    let initial: String
    let name: String
    let bubble = NSTextField(wrappingLabelWithString: "")
    /// True when the line reads right to left.
    private(set) var rtl = false

    static let padX: CGFloat = 12
    static let padY: CGFloat = 8
    static let row: CGFloat = 18
    static let gap: CGFloat = 6

    /// Called with the window's new top-left once a drag ends.
    var onPin: ((NSPoint) -> Void)?
    var onUnpin: (() -> Void)?
    /// Called when the × in the name row is clicked.
    var onClose: (() -> Void)?
    /// Called when Skip is clicked, while there is a wait to skip.
    var onSkip: (() -> Void)?
    /// A click that started on the × and has not moved: a close, not a drag.
    private var pressingClose = false
    private var pressingSkip = false
    /// While the owner waits on the person: when the wait runs out. Skip
    /// and the seconds left show in the name row until then.
    private var waitUntil: Date?
    private var countdown: Timer?
    /// A double-click on the line hides it; later lines stay hidden too.
    private(set) var dismissed = false

    private var dragFrom: NSPoint?
    private var windowFrom: NSPoint = .zero
    /// True mid-drag, so a glide doesn't pull the card out of the hand.
    private(set) var dragged = false

    init(initial: String, name: String) {
        self.initial = initial; self.name = name
        super.init(frame: .zero)
        wantsLayer = true
        bubble.font = Brand.body()
        bubble.wantsLayer = true
        bubble.cell?.truncatesLastVisibleLine = true
        bubble.isHidden = true
        addSubview(bubble)
        setFrameSize(fittingSize)
    }
    required init?(coder: NSCoder) { fatalError() }

    private static let nameFont = Brand.body(size: 12, weight: .medium)
    private static func width(of s: String) -> CGFloat {
        ceil((s as NSString).size(withAttributes: [.font: nameFont]).width)
    }
    private var nameWidth: CGFloat { PresenceTag.width(of: name) }
    /// "Skip · 45s" is measured at its widest, so the row does not jitter.
    private static let skipWidth: CGFloat = width(of: "Skip · 88s") + 12
    private var skipShown: Bool { waitUntil != nil }
    /// Badge, name, Skip while there is a wait, ×.
    private var rowWidth: CGFloat {
        PresenceTag.row + 6 + nameWidth + (skipShown ? 8 + PresenceTag.skipWidth : 0) + 8 + PresenceTag.row
    }

    /// A rect in the name row, `x` from the card's leading edge.
    private func rowRect(_ x: CGFloat, _ width: CGFloat) -> NSRect {
        NSRect(x: rtl ? bounds.width - PresenceTag.padX - x - width : PresenceTag.padX + x,
               y: bounds.maxY - PresenceTag.padY - PresenceTag.row, width: width, height: PresenceTag.row)
    }
    private var skipRect: NSRect { rowRect(PresenceTag.row + 6 + nameWidth + 8, PresenceTag.skipWidth) }
    /// The close button, at the trailing end of the row.
    private var closeRect: NSRect { rowRect(bounds.width - 2 * PresenceTag.padX - PresenceTag.row, PresenceTag.row) }
    /// The name row and its padding, from the top.
    private var rowBottom: CGFloat { bounds.maxY - PresenceTag.padY - PresenceTag.row }

    /// Show Skip and count down `seconds`; 0 or less hides them.
    func setWait(_ seconds: Double) {
        countdown?.invalidate()
        countdown = nil
        waitUntil = seconds > 0 ? Date().addingTimeInterval(seconds) : nil
        if waitUntil != nil {
            countdown = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.needsDisplay = true }
        }
        refit()
    }

    private var secondsLeft: Int { max(0, Int((waitUntil?.timeIntervalSinceNow ?? 0).rounded(.up))) }

    override var fittingSize: NSSize {
        let w = max(rowWidth, bubble.isHidden ? 0 : bubble.frame.width) + 2 * PresenceTag.padX
        let h = 2 * PresenceTag.padY + PresenceTag.row + (bubble.isHidden ? 0 : PresenceTag.gap + bubble.frame.height)
        return NSSize(width: w, height: h)
    }

    /// The direction of the first letter that has one (Hebrew, Arabic and
    /// their presentation forms are right to left).
    static func isRightToLeft(_ text: String) -> Bool {
        for s in text.unicodeScalars where s.properties.isAlphabetic {
            let v = s.value
            return (0x0590...0x08FF).contains(v) || (0xFB1D...0xFDFF).contains(v) || (0xFE70...0xFEFF).contains(v)
        }
        return false
    }

    func setBubble(_ text: String) {
        let changed = text != bubble.stringValue
        bubble.isHidden = text.isEmpty || dismissed
        rtl = PresenceTag.isRightToLeft(text)
        bubble.stringValue = text
        bubble.textColor = Brand.text
        bubble.alignment = rtl ? .right : .left
        bubble.baseWritingDirection = rtl ? .rightToLeft : .leftToRight
        // A sentence runs two lines. A lesson's bubble is several short lines
        // (what, why, how to end it), and the way out must not be cut.
        bubble.maximumNumberOfLines = text.contains("\n") ? 6 : 2
        bubble.preferredMaxLayoutWidth = Brand.textWidth
        let fit = bubble.sizeThatFits(NSSize(width: Brand.textWidth, height: 120))
        bubble.setFrameSize(NSSize(width: min(Brand.textWidth, ceil(fit.width)), height: min(120, ceil(fit.height))))
        if changed, let layer = bubble.layer {
            let fade = CATransition()
            fade.type = .fade
            fade.duration = Brand.durEnter
            layer.add(fade, forKey: "line")
        }
        refit()
    }

    /// Resize the window to the content, keeping its top-left where it is.
    private func refit() {
        let size = fittingSize
        setFrameSize(size)
        // Right to left, a short line hugs the card's right edge.
        bubble.setFrameOrigin(NSPoint(x: rtl ? size.width - PresenceTag.padX - bubble.frame.width : PresenceTag.padX,
                                      y: PresenceTag.padY))
        needsDisplay = true
        guard let w = window else { return }
        let top = NSPoint(x: w.frame.minX, y: w.frame.maxY)
        w.setFrame(NSRect(x: top.x, y: top.y - size.height, width: size.width, height: size.height), display: true)
        // The window's shadow follows what was drawn.
        w.invalidateShadow()
    }

    override func draw(_ dirtyRect: NSRect) {
        let card = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5),
                                xRadius: Brand.Radius.base, yRadius: Brand.Radius.base)
        Brand.surface.setFill(); card.fill()
        Brand.hairline.setStroke(); card.lineWidth = 1; card.stroke()
        bubble.textColor = Brand.text

        let badge = rowRect(0, PresenceTag.row)
        Brand.accent.setFill(); NSBezierPath(ovalIn: badge).fill()
        draw(initial, in: badge, size: 10, color: Brand.onAccent)
        draw(name, in: rowRect(PresenceTag.row + 6, nameWidth), size: 12, color: Brand.text)

        if skipShown {
            let pill = NSBezierPath(roundedRect: skipRect, xRadius: 6, yRadius: 6)
            Brand.hairline.setStroke(); pill.lineWidth = 1; pill.stroke()
            draw("Skip · \(secondsLeft)s", in: skipRect, size: 12, color: Brand.text)
        }

        // Lucide `x`: two round-capped strokes.
        let x = closeRect.insetBy(dx: 5, dy: 5)
        let cross = NSBezierPath()
        cross.move(to: NSPoint(x: x.minX, y: x.minY)); cross.line(to: NSPoint(x: x.maxX, y: x.maxY))
        cross.move(to: NSPoint(x: x.minX, y: x.maxY)); cross.line(to: NSPoint(x: x.maxX, y: x.minY))
        cross.lineWidth = 1.5
        cross.lineCapStyle = .round
        Brand.muted.setStroke(); cross.stroke()
    }

    private func draw(_ s: String, in r: NSRect, size: CGFloat, color: NSColor) {
        let a: [NSAttributedString.Key: Any] = [.font: Brand.body(size: size, weight: .medium), .foregroundColor: color]
        let sz = (s as NSString).size(withAttributes: a)
        (s as NSString).draw(at: NSPoint(x: r.midX - sz.width / 2, y: r.midY - sz.height / 2), withAttributes: a)
    }

    // MARK: Mouse

    /// The label would swallow clicks meant for the drag.
    override func hitTest(_ point: NSPoint) -> NSView? {
        frame.contains(point) ? self : nil
    }
    /// The panel never activates this app, so the first click must count.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        if event.clickCount == 2 {
            if p.y >= rowBottom {
                onUnpin?()
            } else if !bubble.isHidden {
                dismissed = true
                bubble.isHidden = true
                refit()
            }
            dragFrom = nil
            return
        }
        pressingClose = closeRect.insetBy(dx: -3, dy: -3).contains(p)
        pressingSkip = skipShown && skipRect.insetBy(dx: -2, dy: -3).contains(p)
        dragFrom = NSEvent.mouseLocation
        windowFrom = window?.frame.origin ?? .zero
        dragged = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let from = dragFrom, let w = window else { return }
        let now = NSEvent.mouseLocation
        let dx = now.x - from.x, dy = now.y - from.y
        if !dragged && hypot(dx, dy) < 3 { return }
        dragged = true
        w.setFrameOrigin(NSPoint(x: windowFrom.x + dx, y: windowFrom.y + dy))
    }

    override func mouseUp(with event: NSEvent) {
        defer { dragFrom = nil; dragged = false; pressingClose = false; pressingSkip = false }
        if pressingClose && !dragged { onClose?(); return }
        if pressingSkip && !dragged { setWait(0); onSkip?(); return }
        guard dragged, let w = window else { return }
        onPin?(NSPoint(x: w.frame.minX, y: w.frame.maxY))
    }
}
