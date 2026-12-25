import AppKit

/// The `icons` verb (#3806): the front window's icons, named by the small
/// network in Resources/icons.bin. For a button that has no name in the
/// accessibility tree and no words on it. The picture is of that one window,
/// is kept in memory only and never leaves this process.
enum Icons {
    static func look(_ a: Argv) throws -> [String: Any] {
        guard let t = Target.resolve() else { throw Refusal(message: "no app in front") }
        let app = t.app.localizedName ?? ""
        // Before any picture is taken.
        if PrivateApps.refused(app, by: PrivateApps.parse(a.flag("refuse"))) {
            throw Refusal(message: "refusing to look: \(app) is private")
        }
        guard let net = IconNet.shared else { throw Refusal(message: "this helper has no icon model") }
        guard let frame = t.window.flatMap({ Target.frame($0) }),
              let id = Target.number(pid: t.app.processIdentifier, frame: frame) else { throw Refusal(message: "no window to look at") }
        // The window by itself: what floats over it is not in the picture.
        guard let image = CGWindowListCreateImage(.null, .optionIncludingWindow, id, [.boundsIgnoreFraming, .bestResolution]),
              let finder = IconFinder(image, scale: Int((Double(image.width) / Double(frame.width)).rounded())) else {
            throw Refusal(message: "the window could not be captured")
        }
        let icons = finder.named(by: net).map { f -> [String: Any] in
            ["name": f.name, "confidence": (f.confidence * 100).rounded() / 100,
             "x": frame.minX + f.box.minX, "y": frame.minY + f.box.minY, "width": f.box.width, "height": f.box.height]
        }
        return ["ok": true, "app": app, "icons": icons]
    }
}
