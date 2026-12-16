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
        let target = CGPoint(x: x + width / 2, y: y + height / 2)
        if instant {
            CGWarpMouseCursorPosition(target)
        } else {
            humanMove(to: target, targetSize: min(width, height))
        }
        CGAssociateMouseAndMouseCursorPosition(1)
        annotate(CGRect(x: x, y: y, width: width, height: height),
                 label: label, holdSeconds: holdSeconds)
    }

    // MARK: Movement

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
    static func clickFlourish(durationSeconds: Double = 0.42) {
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
        let ring = Brand.halo(CGPath(ellipseIn: box, transform: nil), color: Brand.accent, in: host.bounds)
        ring.fillColor = Brand.accent.withAlphaComponent(0.16).cgColor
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

        panel.orderFrontRegardless()
        let deadline = Date().addingTimeInterval(durationSeconds)
        while Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.012))
        }
        panel.orderOut(nil)
    }

    // MARK: Annotation

    /// A soft halo on the target and a quiet label naming it.
    ///
    /// The first version used a marching-ants border and a double radar
    /// ping: loud, and still moving after the eye had found the target.
    /// Now the halo eases in from 95% around the target, glows once as it
    /// lands, and then holds still. It is Core Animation, so it stays
    /// smooth while the process is otherwise blocked. Under Reduce Motion
    /// it only fades.
    private static func annotate(_ rect: CGRect, label: String, holdSeconds: Double) {
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(
            CGPoint(x: rect.midX, y: $0.frame.maxY - rect.midY)) }) ?? NSScreen.main else { return }

        // Accessibility gives top-left origin; NSWindow wants bottom-left.
        let flipped = CGRect(x: rect.origin.x,
                             y: screen.frame.maxY - rect.origin.y - rect.height,
                             width: rect.width, height: rect.height)
        let pad: CGFloat = 60  // room for the glow and the label
        let panel = NSPanel(contentRect: flipped.insetBy(dx: -pad, dy: -pad),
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

        let box = CGRect(x: pad, y: pad, width: rect.width, height: rect.height)
        let accent = Brand.accent

        let halo = Brand.halo(CGPath(roundedRect: box.insetBy(dx: -4, dy: -4),
                                     cornerWidth: Brand.Radius.base, cornerHeight: Brand.Radius.base,
                                     transform: nil),
                              color: accent, in: host.bounds)
        host.layer?.addSublayer(halo)
        Brand.enter(halo)

        // One glow as it lands, then still: says "here" once, not on a loop.
        if !Brand.reduceMotion {
            let glow = CAKeyframeAnimation(keyPath: "shadowRadius")
            glow.values = [8, 16, 8]
            let bright = CAKeyframeAnimation(keyPath: "shadowOpacity")
            bright.values = [0.6, 0.9, 0.6]
            let pulse = CAAnimationGroup()
            pulse.animations = [glow, bright]
            pulse.duration = 0.9
            pulse.beginTime = CACurrentMediaTime() + Brand.durEnter
            pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            halo.add(pulse, forKey: "pulse")
        }

        if !label.isEmpty {
            addLabel(label, to: host, above: box, accent: accent,
                     headroom: screen.visibleFrame.maxY - flipped.maxY)
        }

        panel.orderFrontRegardless()

        // The process is a one-shot CLI: without pumping the run loop the
        // window would never render before it exits.
        let deadline = Date().addingTimeInterval(holdSeconds)
        while Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = Brand.durExit
            ctx.timingFunction = Brand.easeIn
            panel.animator().alphaValue = 0
        }
        if !Brand.reduceMotion {
            let shrink = CABasicAnimation(keyPath: "transform.scale")
            shrink.fromValue = 1; shrink.toValue = 0.97
            shrink.duration = Brand.durExit
            shrink.timingFunction = Brand.easeIn
            shrink.fillMode = .forwards
            shrink.isRemovedOnCompletion = false
            halo.add(shrink, forKey: "exit")
        }
        let fadeEnd = Date().addingTimeInterval(Brand.durExit + 0.04)
        while Date() < fadeEnd {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        panel.orderOut(nil)
    }

    /// A pill above the target naming what was chosen, so a wrong pick is
    /// obvious rather than merely mysterious. Quiet surface, hairline edge,
    /// and the accent only as a dot: colour says "agent", not "alarm".
    private static func addLabel(_ text: String, to host: NSView, above box: CGRect, accent: NSColor,
                                 headroom: CGFloat) {
        // Meta type — mono, uppercase, tracked — because this names a
        // thing rather than saying something about it.
        let field = NSTextField(labelWithString: "")
        field.attributedStringValue = Brand.metaString(text, size: 10.5,
                                                       color: NSColor.white.withAlphaComponent(0.92))
        field.alignment = .center
        field.sizeToFit()

        let dot: CGFloat = 6, padX: CGFloat = 10, gap: CGFloat = 7
        let w = padX + dot + gap + field.frame.width + padX, h = field.frame.height + 10
        // Below the target when there is no room above, so a control near
        // the top of the screen still gets a readable label.
        // Measured on the screen: the panel is padded, so it always has room.
        let above = headroom >= h + 10
        let y = above ? box.maxY + 10 : box.minY - h - 10
        let pill = NSView(frame: NSRect(x: box.midX - w / 2, y: y, width: w, height: h))
        pill.wantsLayer = true
        pill.layer?.backgroundColor = Brand.surface.cgColor
        pill.layer?.cornerRadius = h / 2
        pill.layer?.borderWidth = 1
        pill.layer?.borderColor = Brand.hairline.cgColor
        Brand.float(pill.layer)

        let mark = CALayer()
        mark.frame = CGRect(x: padX, y: (h - dot) / 2, width: dot, height: dot)
        mark.cornerRadius = dot / 2
        mark.backgroundColor = accent.cgColor
        mark.shadowColor = accent.cgColor
        mark.shadowOpacity = 0.8
        mark.shadowRadius = 3
        mark.shadowOffset = .zero
        pill.layer?.addSublayer(mark)

        field.frame = NSRect(x: padX + dot + gap, y: 5, width: field.frame.width, height: field.frame.height)
        pill.addSubview(field)
        host.addSubview(pill)

        // Rises 4px toward the target's side, just after the halo lands.
        // Scale about the pill's centre, not the view's corner.
        if let layer = pill.layer {
            layer.anchorPoint = CGPoint(x: 0.5, y: 0.5)
            layer.position = CGPoint(x: pill.frame.midX, y: pill.frame.midY)
            Brand.enter(layer, delay: 0.06, rise: above ? 4 : -4)
        }
    }
}
