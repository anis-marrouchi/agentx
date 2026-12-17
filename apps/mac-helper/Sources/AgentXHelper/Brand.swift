import AppKit

/// The Hub's tokens (`src/daemon/ui/tokens.ts`), transcribed for AppKit, so
/// the cursor and its bubble look like the app they come from (#3397).
///
/// One AgentX blue for the arrow, the highlight and the badge; neutral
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
