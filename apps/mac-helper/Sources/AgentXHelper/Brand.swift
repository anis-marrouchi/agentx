import AppKit

/// Acme design tokens, transcribed for AppKit.
///
/// Copied from the design system's `tokens/` rather than eyeballed, so the
/// widget belongs to the same product as example.com instead of merely
/// looking tidy. Two rules from that system shape most of what follows:
///
///   - Mono is UPPERCASE with 0.06–0.08em tracking, and is reserved for
///     eyebrows, status and meta. Body stays sentence case.
///   - No emoji, ever. Texture comes from Unicode punctuation — · → ● ✓ —
///     and from a single accent colour, not from decoration.
///
/// System colours were the obvious default and the wrong one: .systemRed
/// and .systemGreen are macOS's voice, not Acme's, and they shift under
/// the user's accent-colour setting.
enum Brand {

    // Teal accent and deep blue primary — the two colours the whole
    // identity rests on.
    static let accent = NSColor(srgbRed: 0.078, green: 0.722, blue: 0.651, alpha: 1)      // #14b8a6
    static let accentDeep = NSColor(srgbRed: 0.059, green: 0.463, blue: 0.431, alpha: 1)  // #0f766e
    static let primary = NSColor(srgbRed: 0.118, green: 0.227, blue: 0.541, alpha: 1)     // #1e3a8a
    static let primaryBright = NSColor(srgbRed: 0.114, green: 0.306, blue: 0.847, alpha: 1) // #1d4ed8

    static let ink = NSColor(srgbRed: 0.043, green: 0.078, blue: 0.075, alpha: 1)         // #0b1413
    static let paper = NSColor(srgbRed: 0.980, green: 0.980, blue: 0.976, alpha: 1)       // #fafaf9

    /// Amber and rose for states the palette has no token for. Muted to
    /// sit beside the teal rather than fight it.
    static let warn = NSColor(srgbRed: 0.851, green: 0.596, blue: 0.180, alpha: 1)
    static let alert = NSColor(srgbRed: 0.804, green: 0.400, blue: 0.376, alpha: 1)

    enum Radius {
        static let sm: CGFloat = 6
        static let base: CGFloat = 10
        static let md: CGFloat = 12
        static let lg: CGFloat = 18
        static let pill: CGFloat = 999
    }

    /// `--nq-ease` — the single easing curve the system uses everywhere.
    static let ease = CAMediaTimingFunction(controlPoints: 0.65, 0, 0.35, 1)
    static let durFast: CFTimeInterval = 0.15

    // MARK: Overlay look (orca-design motion.md, tokens.md)

    /// Enter: ease-out, quick to arrive and soft to settle. Exit: ease-in,
    /// about a fifth shorter, so the thing leaves without a tail.
    static let easeOut = CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)
    static let easeIn = CAMediaTimingFunction(controlPoints: 0.7, 0, 0.84, 0)
    static let durEnter: CFTimeInterval = 0.2
    static let durExit: CFTimeInterval = 0.16

    /// macOS Reduce Motion: no scale, rise or pulse; short fades only.
    static var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    /// The quiet surface overlay chrome sits on: Orca's dark popover
    /// (#171717), with a white hairline. Reads on light and dark wallpaper.
    static let surface = NSColor(srgbRed: 0.090, green: 0.090, blue: 0.090, alpha: 0.94)
    static let hairline = NSColor.white.withAlphaComponent(0.12)

    /// Lift a layer off the screen: Orca's floating shadow.
    static func float(_ layer: CALayer?) {
        layer?.shadowColor = NSColor.black.cgColor
        layer?.shadowOpacity = 0.22
        layer?.shadowRadius = 10
        layer?.shadowOffset = CGSize(width: 0, height: -4)
    }

    /// A target highlight: a 1px accent hairline, a faint fill and a soft
    /// glow of the same accent. No dashes, no second outline.
    static func halo(_ path: CGPath, color: NSColor, in bounds: CGRect) -> CAShapeLayer {
        let l = CAShapeLayer()
        // Scale about the target, not the layer's corner.
        l.anchorPoint = CGPoint(x: 0.5, y: 0.5)
        l.frame = bounds
        l.path = path
        l.fillColor = color.withAlphaComponent(0.07).cgColor
        l.strokeColor = color.withAlphaComponent(0.95).cgColor
        l.lineWidth = 1
        l.shadowColor = color.cgColor
        l.shadowOpacity = 0.6
        l.shadowRadius = 8
        l.shadowOffset = .zero
        return l
    }

    /// Ease a layer in from 95% (Emil Kowalski: never from 0), or only
    /// fade it under Reduce Motion. `delay` is from now.
    static func enter(_ layer: CALayer, delay: CFTimeInterval = 0, rise: CGFloat = 0) {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0; fade.toValue = 1
        var parts: [CAAnimation] = [fade]
        if !reduceMotion {
            let scale = CABasicAnimation(keyPath: "transform.scale")
            scale.fromValue = 0.95; scale.toValue = 1
            parts.append(scale)
            if rise != 0 {
                let move = CABasicAnimation(keyPath: "position.y")
                move.fromValue = layer.position.y - rise; move.toValue = layer.position.y
                parts.append(move)
            }
        }
        let group = CAAnimationGroup()
        group.animations = parts
        group.duration = reduceMotion ? durFast : durEnter
        group.timingFunction = easeOut
        group.beginTime = CACurrentMediaTime() + delay
        group.fillMode = .backwards
        layer.add(group, forKey: "enter")
    }

    /// Meta type: mono, uppercase, tracked. Eyebrows and status only.
    static func meta(size: CGFloat = 10.5) -> [NSAttributedString.Key: Any] {
        [
            .font: NSFont.monospacedSystemFont(ofSize: size, weight: .semibold),
            .kern: size * 0.07,
        ]
    }

    static func metaString(_ text: String, size: CGFloat = 10.5, color: NSColor) -> NSAttributedString {
        var attrs = meta(size: size)
        attrs[.foregroundColor] = color
        return NSAttributedString(string: text.uppercased(), attributes: attrs)
    }

    static func body(size: CGFloat = 13, weight: NSFont.Weight = .medium) -> NSFont {
        NSFont.systemFont(ofSize: size, weight: weight)
    }
}
