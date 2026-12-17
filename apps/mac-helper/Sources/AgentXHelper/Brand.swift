import AppKit

/// The Hub's tokens (`src/daemon/ui/tokens.ts`), transcribed for AppKit, so
/// the cursor and its bubble look like the app they come from (#3397).
///
/// One AgentX blue for the arrow and the badge, a green square on what the
/// cursor points at (`pointSquare`); neutral
/// surfaces; light or dark as the Mac is; sentence case; no emoji.
enum Brand {

    /// Read from defaults rather than `NSApp`: the one-shot verbs run no
    /// app, and `-AppleInterfaceStyle Dark` on the command line forces it.
    static var dark: Bool { UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark" }

    private static func rgb(_ hex: UInt32, _ alpha: CGFloat = 1) -> NSColor {
        NSColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
    }

    static var accent: NSColor { dark ? rgb(0x4d94ff) : rgb(0x1f66e5) }        // --ax-blue
    static var onAccent: NSColor { dark ? rgb(0x0a0a0a) : rgb(0xffffff) }      // --ax-on-accent
    static var surface: NSColor { dark ? rgb(0x171717) : rgb(0xffffff) }       // --ax-surface
    static var hairline: NSColor { dark ? rgb(0xffffff, 0.08) : rgb(0xe5e5e5) } // --ax-border
    static var text: NSColor { dark ? rgb(0xf0f0f0) : rgb(0x0a0a0a) }          // --ax-text
    static var muted: NSColor { dark ? rgb(0xacacac) : rgb(0x696969) }         // --ax-muted
    static var ring: NSColor { dark ? rgb(0x4d94ff) : rgb(0x2979ff) }          // --ax-ring
    static var warn: NSColor { dark ? rgb(0xfbbf24) : rgb(0xf59e0b) }          // --ax-amber

    enum Radius {
        static let base: CGFloat = 10   // --ax-radius
    }

    /// The widest a line of bubble text runs; the card is this plus padding.
    static let textWidth: CGFloat = 220

    // MARK: Motion (orca-design motion.md): a 150 ms fade.

    static let easeOut = CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)
    static let easeIn = CAMediaTimingFunction(controlPoints: 0.7, 0, 0.84, 0)
    static let durEnter: CFTimeInterval = 0.15
    static let durExit: CFTimeInterval = 0.12

    /// macOS Reduce Motion: no glide, scale or rise; short fades only.
    static var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    static func body(size: CGFloat = 12, weight: NSFont.Weight = .regular) -> NSFont {
        NSFont.systemFont(ofSize: size, weight: weight)
    }

    // MARK: Shapes

    /// The Hub's focus ring around a target: 2px of the ring colour at 60%
    /// strength. No glow, no fill, no dashes.
    static func focusRing(around rect: CGRect, in bounds: CGRect) -> CAShapeLayer {
        let l = CAShapeLayer()
        // Scale about the target, not the layer's corner.
        l.anchorPoint = CGPoint(x: 0.5, y: 0.5)
        l.frame = bounds
        l.path = CGPath(roundedRect: rect.insetBy(dx: -2, dy: -2),
                        cornerWidth: Radius.base, cornerHeight: Radius.base, transform: nil)
        l.fillColor = nil
        l.strokeColor = ring.withAlphaComponent(0.6).cgColor
        l.lineWidth = 2
        return l
    }

    /// How a point square or focus mark looks (#3446): Anis, 2026-12-17,
    /// "that shall be customizable". From the JSON `style` object; what is
    /// left out is the green square below.
    struct FocusStyle {
        var shape = "square"            // square, rounded, circle
        var colors: [NSColor] = []      // empty: the greens
        var animate = "both"            // spin, pulse, both, none
        var width: CGFloat = 3
        /// nil: the caller's default; 0: until cleared.
        var seconds: TimeInterval?

        init() {}
        init(_ o: Any?) {
            guard let o = o as? [String: Any] else { return }
            if let v = o["shape"] as? String, ["square", "rounded", "circle"].contains(v) { shape = v }
            colors = (o["colors"] as? [Any] ?? []).prefix(6).map { Annotate.color($0) }
            if let v = o["animate"] as? String, ["spin", "pulse", "both", "none"].contains(v) { animate = v }
            if let v = o["width"] as? NSNumber { width = max(1, min(12, CGFloat(v.doubleValue))) }
            if let v = o["seconds"] as? NSNumber { seconds = max(0, v.doubleValue) }
        }

        /// The colours round the border, first again last so the turn is seamless.
        var ring: [NSColor] {
            switch colors.count {
            case 0: return [rgb(0x16a34a), rgb(0x86efac), rgb(0x22c55e), rgb(0x15803d), rgb(0x16a34a)]
            case 1:
                let c = colors[0]
                return [c, c.blended(withFraction: 0.55, of: .white) ?? c, c, c.blended(withFraction: 0.3, of: .black) ?? c, c]
            default: return colors + [colors[0]]
            }
        }
        var glow: NSColor { colors.first ?? Brand.green }
    }

    /// What the agent's cursor points at: by default a square with a green
    /// gradient border that turns slowly, with a soft green glow that pulses
    /// (Anis, 2026-12-17: "make it an animated square, make the color green
    /// or gradient"). It moves so the eye finds it on a busy screen, and it
    /// stays up until it is cleared. Under Reduce Motion it holds still.
    /// `style` changes its shape, colours, motion and border (#3446).
    static func pointSquare(around rect: CGRect, in bounds: CGRect, style: FocusStyle = FocusStyle()) -> CALayer {
        let r = rect.insetBy(dx: -2, dy: -2)
        let shape: CGPath
        switch style.shape {
        case "circle": shape = CGPath(ellipseIn: r, transform: nil)
        case "rounded":
            let c = min(16, min(r.width, r.height) * 0.25)
            shape = CGPath(roundedRect: r, cornerWidth: c, cornerHeight: c, transform: nil)
        default: shape = CGPath(roundedRect: r, cornerWidth: 4, cornerHeight: 4, transform: nil)
        }
        let width = style.width
        let root = CALayer()
        root.frame = bounds

        // The glow: the same outline, blurred green behind the gradient.
        let glow = CAShapeLayer()
        glow.frame = bounds
        glow.path = shape
        glow.fillColor = nil
        glow.strokeColor = style.glow.cgColor
        glow.lineWidth = width
        glow.shadowColor = style.glow.cgColor
        glow.shadowOffset = .zero
        glow.shadowOpacity = 0.9
        glow.shadowRadius = 3
        root.addSublayer(glow)

        // The border: a conic gradient seen only through the outline. The
        // gradient is a square as wide as the diagonal, so it covers the
        // outline at every angle while it turns.
        let border = CALayer()
        border.frame = bounds
        let mask = CAShapeLayer()
        mask.frame = bounds
        mask.path = shape
        mask.fillColor = nil
        mask.strokeColor = NSColor.black.cgColor
        mask.lineWidth = width
        border.mask = mask
        let side = hypot(bounds.width, bounds.height)
        let gradient = CAGradientLayer()
        gradient.type = .conic
        gradient.frame = CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2, width: side, height: side)
        gradient.startPoint = CGPoint(x: 0.5, y: 0.5)
        gradient.endPoint = CGPoint(x: 0.5, y: 0)
        gradient.colors = style.ring.map(\.cgColor)
        border.addSublayer(gradient)
        root.addSublayer(border)

        if !reduceMotion && (style.animate == "spin" || style.animate == "both") {
            let turn = CABasicAnimation(keyPath: "transform.rotation.z")
            turn.fromValue = 0
            turn.toValue = -2 * Double.pi
            turn.duration = 2.4
            turn.repeatCount = .infinity
            gradient.add(turn, forKey: "turn")
        }
        if !reduceMotion && (style.animate == "pulse" || style.animate == "both") {
            let pulse = CABasicAnimation(keyPath: "shadowRadius")
            pulse.fromValue = 2
            pulse.toValue = 8
            pulse.duration = 0.9
            pulse.autoreverses = true
            pulse.repeatCount = .infinity
            pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            glow.add(pulse, forKey: "pulse")
        }
        return root
    }

    /// The point square's green (Tailwind green-500): the one place the
    /// cursor leaves AgentX blue, on Anis's word.
    static var green: NSColor { rgb(0x22c55e) }

    /// A small popover card holding one line: the point label and the
    /// typing, key and scroll chips. Arabic aligns right by itself.
    static func chip(_ text: String) -> NSView {
        let field = NSTextField(labelWithString: text)
        field.font = body()
        field.textColor = Brand.text
        field.lineBreakMode = .byTruncatingTail
        field.alignment = .natural
        field.sizeToFit()
        let w = min(textWidth, ceil(field.frame.width)), h = ceil(field.frame.height)
        field.frame = NSRect(x: 10, y: 4, width: w, height: h)
        let card = NSView(frame: NSRect(x: 0, y: 0, width: w + 20, height: h + 8))
        card.wantsLayer = true
        card.layer?.backgroundColor = surface.cgColor
        card.layer?.cornerRadius = Radius.base
        card.layer?.borderWidth = 1
        card.layer?.borderColor = hairline.cgColor
        float(card.layer)
        card.addSubview(field)
        return card
    }

    /// Lift a layer off the screen: a light popover shadow, so the card
    /// floats without weighing on what it points at (#3407).
    static func float(_ layer: CALayer?) {
        layer?.shadowColor = NSColor.black.cgColor
        layer?.shadowOpacity = dark ? 0.45 : 0.12
        layer?.shadowRadius = 6
        layer?.shadowOffset = CGSize(width: 0, height: -2)
    }

    /// Ease a layer in from 95% (never from 0), or only fade it under
    /// Reduce Motion. `delay` is from now.
    static func enter(_ layer: CALayer, delay: CFTimeInterval = 0) {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0; fade.toValue = 1
        var parts: [CAAnimation] = [fade]
        if !reduceMotion {
            let scale = CABasicAnimation(keyPath: "transform.scale")
            scale.fromValue = 0.95; scale.toValue = 1
            parts.append(scale)
        }
        let group = CAAnimationGroup()
        group.animations = parts
        group.duration = durEnter
        group.timingFunction = easeOut
        group.beginTime = CACurrentMediaTime() + delay
        group.fillMode = .backwards
        layer.add(group, forKey: "enter")
    }
}
