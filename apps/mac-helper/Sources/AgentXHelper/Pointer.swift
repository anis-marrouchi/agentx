import AppKit

/// Shows where a control is, at a speed a person can follow. Does not click.
///
/// The first version warped the cursor, then eased it over a flat 280ms.
/// Both read as machine motion: a teleport is missed entirely, and a
/// constant-duration slide is the same speed whether it crosses the screen
/// or nudges thirty points. Neither looks like a hand.
///
/// Real pointing has three properties worth copying, all cheap:
///
///   1. Duration follows Fitts's law — far targets and small targets take
///      longer. A fixed duration is the single biggest tell.
///   2. Velocity is minimum-jerk: accelerate, cruise, decelerate. Linear
///      motion reads as a glitch; abrupt stops read as a snap.
///   3. The path bows slightly. Hands do not travel in straight lines, and
///      a perfectly straight traverse is conspicuous on a long move.
///
/// There is deliberately no click here. The point tier exists so a model's
/// choice is visible and reviewable BEFORE anything irreversible happens.
enum Pointer {

    static func point(x: Double, y: Double, width: Double, height: Double, label: String,
                      holdSeconds: Double = 2.5, instant: Bool = false) {
        move(x: x, y: y, width: width, height: height, instant: instant)
        annotate(CGRect(x: x, y: y, width: width, height: height),
                 label: label, holdSeconds: holdSeconds)
    }

    /// The pointer to the middle of a rect, at once or like a hand. Plain
    /// CoreGraphics, so the resident helper runs it off the main thread.
    static func move(x: Double, y: Double, width: Double, height: Double, instant: Bool) {
        let target = CGPoint(x: x + width / 2, y: y + height / 2)
        if instant {
            CGWarpMouseCursorPosition(target)
        } else {
            humanMove(to: target, targetSize: min(width, height))
        }
        CGAssociateMouseAndMouseCursorPosition(1)
    }

    /// The point ring for the resident helper (#3626): on the main thread,
    /// gone by itself, never waited for and never in a screen capture.
    static func ring(_ rect: CGRect, label: String, holdSeconds: Double) {
        annotate(rect, label: label, holdSeconds: holdSeconds, wait: false)
    }

    // MARK: Movement

    /// Move the real pointer by screen points and send the move as an
    /// event: a warp alone opens no tooltip or hover menu.
    static func nudge(dx: Double, dy: Double) {
        guard let from = CGEvent(source: nil)?.location else { return }
        let to = awayFromCorners(CGPoint(x: from.x + dx, y: from.y + dy), from: from)
        CGEvent(mouseEventSource: CGEventSource(stateID: .combinedSessionState), mouseType: .mouseMoved,
                mouseCursorPosition: to, mouseButton: .left)?.post(tap: .cghidEventTap)
        CGAssociateMouseAndMouseCursorPosition(1)
        Thread.sleep(forTimeInterval: 0.05)
    }

    /// A hover keeps off the screen corners: a hot corner there opens
    /// Mission Control or the desktop, which needs the person's yes.
    private static func awayFromCorners(_ p: CGPoint, from: CGPoint) -> CGPoint {
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        var count: UInt32 = 0
        CGGetActiveDisplayList(16, &ids, &count)
        let screens = ids.prefix(Int(count)).map(CGDisplayBounds)
        guard let s = screens.first(where: { $0.contains(p) })
            ?? screens.first(where: { $0.contains(from) }) else { return p }
        // Past the edge of every screen, macOS stops at the edge.
        var x = min(max(p.x, s.minX), s.maxX - 1), y = min(max(p.y, s.minY), s.maxY - 1)
        let margin: CGFloat = 10
        if min(x - s.minX, s.maxX - x) < margin, min(y - s.minY, s.maxY - y) < margin {
            x = min(max(x, s.minX + margin), s.maxX - margin)
            y = min(max(y, s.minY + margin), s.maxY - margin)
        }
        return CGPoint(x: x, y: y)
    }

    /// Move the way a hand would.
    private static func humanMove(to target: CGPoint, targetSize: Double) {
        let from = CGEvent(source: nil)?.location ?? target
        let dx = target.x - from.x, dy = target.y - from.y
        let distance = (dx * dx + dy * dy).squareRoot()
        if distance < 2 { CGWarpMouseCursorPosition(target); return }

        // Fitts's law: time ∝ log2(distance / width + 1). The constants put
        // a short hop near 180ms and a full-screen traverse near 700ms,
        // which is roughly what a person does — fast enough not to feel
        // like waiting, slow enough to follow.
        let width = max(targetSize, 12)
        let difficulty = log2(distance / width + 1)
        let duration = min(0.95, max(0.18, 0.09 + 0.13 * difficulty))

        // Bow the path perpendicular to the direction of travel, scaled to
        // distance and with a stable sign so it does not wobble.
        let bow = min(distance * 0.08, 55.0) * (dx * dy >= 0 ? 1.0 : -1.0)
        let nx = -dy / distance, ny = dx / distance
        let control = CGPoint(x: from.x + dx * 0.5 + nx * bow,
                              y: from.y + dy * 0.5 + ny * bow)

        // Paced by the clock, not a step count: each warp costs ~20 ms on
        // its own, so a fixed ~100 steps stretched a 0.95 s move to ~3 s.
        let start = Date()
        while true {
            let t = min(1, Date().timeIntervalSince(start) / duration)
            // Minimum-jerk: 10t³ − 15t⁴ + 6t⁵. Starts and ends at zero
            // velocity AND zero acceleration, which is why it looks settled
            // rather than braked.
            let e = 10 * pow(t, 3) - 15 * pow(t, 4) + 6 * pow(t, 5)
            let p = quadratic(from, control, target, e)

            // A trace of tremor, fading to nothing as it arrives. Without
            // it the path is mathematically perfect and reads as drawn.
            let tremor = (1 - e) * 0.7
            let jitter = CGPoint(x: Double.random(in: -tremor...tremor),
                                 y: Double.random(in: -tremor...tremor))
            CGWarpMouseCursorPosition(CGPoint(x: p.x + jitter.x, y: p.y + jitter.y))
            if t >= 1 { break }
            Thread.sleep(forTimeInterval: 1.0 / 110)
        }

        // Long moves overshoot slightly and correct — the correction is
        // what makes an arrival look human rather than magnetic.
        if distance > 320 {
            let over = CGPoint(x: target.x + dx / distance * 4,
                               y: target.y + dy / distance * 4)
            CGWarpMouseCursorPosition(over)
            Thread.sleep(forTimeInterval: 0.045)
        }
        CGWarpMouseCursorPosition(target)
    }

    private static func quadratic(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ t: Double) -> CGPoint {
        let u = 1 - t
        return CGPoint(x: u * u * a.x + 2 * u * t * b.x + t * t * c.x,
                       y: u * u * a.y + 2 * u * t * b.y + t * t * c.y)
    }

    /// A click, made visible.
    ///
    /// A synthetic click is otherwise invisible — the UI reacts, but
    /// nothing shows that the press came from here rather than from the
    /// person watching. In a lesson that ambiguity is the whole problem:
    /// you cannot learn a gesture you did not see performed.
    ///
    /// So the cursor position gets a small halo that presses in and
    /// releases, which is how a fingertip reads — compression then
    /// release, not a flash. Runs before the event so the visual leads the reaction by a
    /// frame or two, the way a real press does.
    /// `wait: false` is the resident helper (#3626): the halo plays on the
    /// main thread while the click goes ahead, hidden from screen capture
    /// so the effect check does not see it.
    static func clickFlourish(durationSeconds: Double = 0.42, wait: Bool = true) {
        guard let p = CGEvent(source: nil)?.location,
              let screen = NSScreen.screens.first(where: {
                  $0.frame.contains(CGPoint(x: p.x, y: $0.frame.maxY - p.y))
              }) ?? NSScreen.main else { return }

        let r: CGFloat = 46
        let flipped = CGPoint(x: p.x, y: screen.frame.maxY - p.y)
        let panel = NSPanel(contentRect: NSRect(x: flipped.x - r, y: flipped.y - r,
                                                width: r * 2, height: r * 2),
                            styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.level = .screenSaver
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.hasShadow = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]

        let host = NSView(frame: panel.contentView!.bounds)
        host.wantsLayer = true
        panel.contentView = host

        let box = CGRect(x: r - 15, y: r - 15, width: 30, height: 30)
        let ring = CAShapeLayer()
        ring.anchorPoint = CGPoint(x: 0.5, y: 0.5)
        ring.frame = host.bounds
        ring.path = CGPath(ellipseIn: box, transform: nil)
        ring.fillColor = Brand.accent.withAlphaComponent(0.16).cgColor
        ring.strokeColor = Brand.accent.cgColor
        ring.lineWidth = 1.5
        host.layer?.addSublayer(ring)

        // Press then release, a little past rest — the shape of a
        // fingertip. Kept small: a press, not a bounce. Under Reduce
        // Motion only the fade is left.
        var parts: [CAAnimation] = []
        if !Brand.reduceMotion {
            let press = CAKeyframeAnimation(keyPath: "transform.scale")
            press.values = [1.0, 0.86, 1.06, 1.0]
            press.keyTimes = [0, 0.3, 0.65, 1.0]
            press.timingFunctions = [Brand.easeIn, Brand.easeOut, Brand.easeOut]
            press.duration = durationSeconds
            parts.append(press)
        }

        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.values = [0.0, 1.0, 0.9, 0.0]
        fade.keyTimes = [0, 0.18, 0.55, 1.0]
        fade.duration = durationSeconds
        parts.append(fade)

        let group = CAAnimationGroup()
        group.animations = parts
        group.duration = durationSeconds
        group.isRemovedOnCompletion = false
        group.fillMode = .forwards
        ring.add(group, forKey: "click")

        guard wait else {
            panel.sharingType = .none
            panel.orderFrontRegardless()
            DispatchQueue.main.asyncAfter(deadline: .now() + durationSeconds) { panel.orderOut(nil) }
            return
        }
        panel.orderFrontRegardless()
        let deadline = Date().addingTimeInterval(durationSeconds)
        while Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.012))
        }
        panel.orderOut(nil)
    }

    // MARK: Act mode

    /// The typing, key or scroll chip, up while the action runs.
    struct Chip {
        let panel: NSPanel
        /// The process is a one-shot CLI: it must be gone before a caller
        /// looks at the screen again.
        func close(after seconds: Double = 0) {
            Pointer.pump(seconds)
            panel.orderOut(nil)
        }
    }

    /// Just below and right of the pointer, inside its screen. Click-through
    /// and non-activating, so focus stays where the typing goes.
    /// `hidden`: the resident helper's chip (#3626), left out of screen
    /// captures and not pumped, since its run loop is already turning.
    static func chip(_ text: String, hidden: Bool = false) -> Chip? {
        let m = NSEvent.mouseLocation
        guard let v = (NSScreen.screens.first(where: { $0.frame.contains(m) }) ?? NSScreen.main)?.visibleFrame
        else { return nil }
        let card = Brand.chip(text)
        let pad: CGFloat = 24  // room for the shadow
        let size = card.frame.size
        let x = min(m.x + 16, v.maxX - size.width), y = max(m.y - 20 - size.height, v.minY)
        let panel = overlay(NSRect(x: x - pad, y: y - pad, width: size.width + 2 * pad, height: size.height + 2 * pad))
        card.setFrameOrigin(NSPoint(x: pad, y: pad))
        panel.contentView?.addSubview(card)
        if let layer = card.layer { Brand.enter(layer) }
        if hidden { panel.sharingType = .none }
        panel.orderFrontRegardless()
        if !hidden { pump(0.05) }
        return Chip(panel: panel)
    }

    private static func overlay(_ frame: NSRect) -> NSPanel {
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.level = .screenSaver
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.hasShadow = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        let host = NSView(frame: NSRect(origin: .zero, size: frame.size))
        host.wantsLayer = true
        panel.contentView = host
        return panel
    }

    /// Without a running app the window never renders unless the run loop turns.
    private static func pump(_ seconds: Double) {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.012))
        }
    }

    // MARK: Annotation

    /// The Hub's focus ring on the target and a small card naming it. The
    /// ring eases in from 95% and then holds still; under Reduce Motion it
    /// only fades.
    private static func annotate(_ rect: CGRect, label: String, holdSeconds: Double, wait: Bool = true) {
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(
            CGPoint(x: rect.midX, y: $0.frame.maxY - rect.midY)) }) ?? NSScreen.main else { return }

        // Accessibility gives top-left origin; NSWindow wants bottom-left.
        let flipped = CGRect(x: rect.origin.x,
                             y: screen.frame.maxY - rect.origin.y - rect.height,
                             width: rect.width, height: rect.height)
        let pad: CGFloat = 64  // room for the label and its shadow
        let width = max(rect.width + 2 * pad, Brand.textWidth + 2 * pad)
        let panel = overlay(NSRect(x: flipped.midX - width / 2, y: flipped.minY - pad,
                                   width: width, height: flipped.height + 2 * pad))
        guard let host = panel.contentView else { return }

        let box = CGRect(x: (width - rect.width) / 2, y: pad, width: rect.width, height: rect.height)
        let ring = Brand.focusRing(around: box, in: host.bounds)
        host.layer?.addSublayer(ring)
        Brand.enter(ring)

        if !label.isEmpty {
            // Above the target, or below it when the screen has no room there.
            let card = Brand.chip(label)
            let h = card.frame.height
            let above = screen.visibleFrame.maxY - flipped.maxY >= h + 8
            card.setFrameOrigin(NSPoint(x: box.midX - card.frame.width / 2,
                                        y: above ? box.maxY + 8 : box.minY - h - 8))
            host.addSubview(card)
            if let layer = card.layer { Brand.enter(layer) }
        }

        let leave = {
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = Brand.durExit
                ctx.timingFunction = Brand.easeIn
                panel.animator().alphaValue = 0
            }, completionHandler: wait ? nil : { panel.orderOut(nil) })
        }
        guard wait else {
            panel.sharingType = .none
            panel.orderFrontRegardless()
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0.3, holdSeconds), execute: leave)
            return
        }
        panel.orderFrontRegardless()
        pump(holdSeconds)
        leave()
        pump(Brand.durExit + 0.04)
        panel.orderOut(nil)
    }
}
