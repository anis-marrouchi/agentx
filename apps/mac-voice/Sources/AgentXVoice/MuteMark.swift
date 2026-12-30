import AppKit

/// One switch on the icon's rim. It shows while the pointer is on the icon,
/// and stays, crossed out, for as long as the thing it stands for is off.
final class MuteMark: NSButton {
    static let side: CGFloat = 18
    private let names: (on: String, off: String)
    private let tip: (Bool) -> String
    private let press: () -> Void
    private(set) var off = false

    init(on: String, off: String, tip: @escaping (Bool) -> String, press: @escaping () -> Void) {
        names = (on, off)
        self.tip = tip
        self.press = press
        super.init(frame: NSRect(x: 0, y: 0, width: Self.side, height: Self.side))
        isBordered = false
        bezelStyle = .regularSquare
        imagePosition = .imageOnly
        wantsLayer = true
        layer?.cornerRadius = Self.side / 2
        layer?.borderWidth = 1
        target = self
        action = #selector(pressed)
        isHidden = true
        set(off: false)
    }
    required init?(coder: NSCoder) { fatalError("not from a nib") }

    @objc private func pressed() { press() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    func set(off: Bool) {
        self.off = off
        let size = NSImage.SymbolConfiguration(pointSize: 9, weight: .semibold)
        image = NSImage(systemSymbolName: off ? names.off : names.on, accessibilityDescription: nil)?.withSymbolConfiguration(size)
        toolTip = tip(off)
        setAccessibilityLabel(tip(off))
        needsDisplay = true
    }

    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() {
        layer?.backgroundColor = (off ? Brand.alert : Brand.surface).cgColor
        layer?.borderColor = (off ? Brand.surface : Brand.ink.withAlphaComponent(0.2)).cgColor
        contentTintColor = off ? Brand.surface : Brand.ink
    }
}
