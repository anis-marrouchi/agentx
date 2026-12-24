import AppKit
import ApplicationServices

/// Reads the focused application's accessibility tree.
///
/// The tree, not a screenshot, is the primary surface. It gives structured,
/// verifiable elements with real roles and real frames — so a click can be
/// confirmed to have hit the control that was chosen, and the candidate set
/// is ENUMERABLE, which is what lets a decision model pick from it rather
/// than invent coordinates.
///
/// Its honest failure mode is apps that expose nothing: icon-only toolbars,
/// custom-drawn editors, canvas games. For those the tree comes back thin
/// and the caller should say so rather than guess — screenshots are the
/// documented fallback, and are deliberately not in this first cut.
enum AXTree {

    struct Element: Codable {
        let id: Int
        let role: String
        /// Best human-readable name, from whichever attribute has one.
        let label: String
        let value: String?
        let enabled: Bool
        let x: Double, y: Double, width: Double, height: Double
        /// Index of the parent in the same flat array; -1 for the root.
        let parent: Int
        /// AXSubrole. The window's traffic lights have no label, and this
        /// is the only thing that says which one is "close".
        let subrole: String?
        /// Where the words of `--find` sit inside this element's text, one
        /// box per place (#3475): "Claude voice" inside a sentence is not
        /// the sentence's box. Nil when not asked, or not inside.
        var found: [Box]? = nil
    }

    struct Box: Codable {
        let x: Double, y: Double, width: Double, height: Double
    }

    struct Snapshot: Codable {
        let app: String
        let pid: Int32
        let window: String?
        let elements: [Element]
        let truncated: Bool
        let note: String?
    }

    /// Accessibility is TCC-gated and there is no way to ask politely from
    /// a CLI — the prompt only appears for a bundled, signed app. Report it
    /// clearly instead of returning an empty tree that looks like an app
    /// with no controls.
    static func trusted() -> Bool { AXIsProcessTrusted() }

    static func snapshot(maxElements: Int = 400, find: String? = nil) -> Snapshot {
        // The front app's focused window, or the window under AgentX's orb
        // when the orb is in front (#3093).
        guard let target = Target.resolve() else {
            return Snapshot(app: "unknown", pid: 0, window: nil, elements: [],
                            truncated: false, note: "no frontmost application")
        }
        let app = target.app, axApp = target.axApp
        // The focused window, not the whole app: an app's tree includes
        // every window it owns, and pointing at a control in a background
        // window is worse than useless.
        let root = target.window ?? axApp
        // Electron (tldraw offline, VS Code, Slack) builds its web content's
        // tree only once an assistive client asks for it; until then the
        // window is empty. Other apps reject the attribute, harmlessly.
        let asked = AXUIElementSetAttributeValue(axApp, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
        // Chrome itself refuses that attribute and answers to the one below.
        // Until it is set, the page is one empty box: no button can be found
        // in it, and a click on one is refused as covered (#3756).
        let opened = !asked && Target.hidesPages(app.bundleIdentifier) && showPages(axApp)
        var elements: [Element] = []
        var truncated = false
        // The first time, Chromium fills the tree in over a moment.
        for attempt in 0..<6 {
            (elements, truncated) = walk(root, maxElements: maxElements, find: find)
            let ready = opened ? elements.contains { $0.role == "AXWebArea" } : (!asked || elements.count >= 3)
            if ready || attempt == 5 { break }
            Thread.sleep(forTimeInterval: 0.25)
        }
        let windowTitle = string(root, kAXTitleAttribute)

        return Snapshot(
            app: app.localizedName ?? "unknown",
            pid: app.processIdentifier,
            window: windowTitle,
            elements: elements,
            truncated: truncated,
            note: elements.count < 3
                ? "this app exposes almost no accessibility information — the tree is not usable here"
                : nil)
    }

    /// Asks a browser for its pages' content. True when this call switched
    /// it on, so the page still has to fill in; false when it was on already.
    private static func showPages(_ axApp: AXUIElement) -> Bool {
        let attribute = "AXEnhancedUserInterface" as CFString
        var on: CFTypeRef?
        if AXUIElementCopyAttributeValue(axApp, attribute, &on) == .success, (on as? Bool) == true { return false }
        return AXUIElementSetAttributeValue(axApp, attribute, kCFBooleanTrue) == .success
    }

    private static func walk(_ root: AXUIElement, maxElements: Int, find: String? = nil) -> ([Element], Bool) {
        let want = find?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var elements: [Element] = []
        var truncated = false

        // Traverse everything, but only SPEND the budget on elements worth
        // choosing between.
        //
        // A modern web page is mostly containers: x.com fills 273 of 400
        // slots with unlabelled AXGroups before reaching its search field,
        // so a naive cap returns a tree with no inputs in it and the page
        // looks like it exposes nothing. Skipped nodes still have their
        // children walked; `parent` points at the nearest KEPT ancestor, so
        // the hierarchy stays usable for page-scoping.
        //
        // Nor on what is scrolled out of sight. A long article keeps its
        // whole DOM in the tree: on Wikipedia 232 of 400 slots went to
        // table cells below the fold, and controls on screen were cut.
        let view = describe(root, id: 0, parent: -1).map {
            CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height)
        }
        var queue: [(AXUIElement, Int)] = [(root, -1)]
        while !queue.isEmpty {
            if elements.count >= maxElements { truncated = true; break }
            let (node, parent) = queue.removeFirst()

            var keptIndex = parent
            if var e = describe(node, id: elements.count, parent: parent), worthKeeping(e),
               view.map({ $0.intersects(CGRect(x: e.x, y: e.y, width: e.width, height: e.height)) }) ?? true {
                if !want.isEmpty { e.found = boxes(of: want, in: node) }
                keptIndex = elements.count
                elements.append(e)
            }
            var childrenRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(node, kAXChildrenAttribute as CFString, &childrenRef) == .success,
               let children = childrenRef as? [AXUIElement] {
                for c in children { queue.append((c, keptIndex)) }
            }
        }
        return (elements, truncated)
    }

    /// Containers earn a slot only when they say something.
    ///
    /// The web area itself is always kept — page-scoping needs it as an
    /// anchor even though it carries no label of its own.
    private static func worthKeeping(_ e: Element) -> Bool {
        if e.role == "AXWebArea" { return true }
        // A web page's dialog is a group, often with no label (#3612).
        if e.subrole == "AXApplicationDialog" || e.subrole == "AXApplicationAlertDialog" { return true }
        let isContainer = e.role == "AXGroup" || e.role == "AXUnknown"
            || e.role == "AXSplitGroup" || e.role == "AXScrollArea"
        if !isContainer { return true }
        // A labelled group is usually a landmark worth naming; "0" and ""
        // are the DOM showing through.
        let label = e.label.trimmingCharacters(in: .whitespaces)
        return label.count > 1 && label != "0"
    }

    private static func describe(_ node: AXUIElement, id: Int, parent: Int) -> Element? {
        guard let role = string(node, kAXRoleAttribute) else { return nil }

        // First attribute that actually names the thing. Title is usually
        // best, but buttons frequently carry only a description, and menu
        // items only a value.
        let label = [kAXTitleAttribute, kAXDescriptionAttribute, kAXLabelValueAttribute,
                     kAXHelpAttribute, kAXPlaceholderValueAttribute]
            .compactMap { string(node, $0) }
            .first(where: { !$0.isEmpty }) ?? ""

        var frame = CGRect.zero
        var posRef: CFTypeRef?, sizeRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(node, kAXPositionAttribute as CFString, &posRef) == .success,
           AXUIElementCopyAttributeValue(node, kAXSizeAttribute as CFString, &sizeRef) == .success {
            var p = CGPoint.zero, s = CGSize.zero
            AXValueGetValue(posRef as! AXValue, .cgPoint, &p)
            AXValueGetValue(sizeRef as! AXValue, .cgSize, &s)
            frame = CGRect(origin: p, size: s)
        }

        var enabledRef: CFTypeRef?
        AXUIElementCopyAttributeValue(node, kAXEnabledAttribute as CFString, &enabledRef)
        let enabled = (enabledRef as? Bool) ?? true

        // Invisible and zero-sized nodes cannot be pointed at, and there
        // are a great many of them — dropping them keeps the candidate set
        // small enough to hand to a model.
        if frame.width < 1 || frame.height < 1 { return nil }

        return Element(id: id, role: role, label: label,
                       value: string(node, kAXValueAttribute),
                       enabled: enabled,
                       x: frame.origin.x, y: frame.origin.y,
                       width: frame.size.width, height: frame.size.height,
                       parent: parent,
                       subrole: string(node, kAXSubroleAttribute))
    }

    /// Each place `want` is written inside the element's text, from the
    /// app's own layout (AXBoundsForRange). Nil when the text is only the
    /// words themselves (its own frame is already right), or the app does
    /// not answer for ranges.
    private static func boxes(of want: String, in node: AXUIElement) -> [Box]? {
        // The value as the app holds it, untrimmed: ranges count from its
        // first character (" points scored" in Chrome starts with a space).
        // Chrome answers ranges with empty boxes; those are dropped, and
        // OCR's word boxes stand in.
        var ref0: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, kAXValueAttribute as CFString, &ref0) == .success,
              let text = ref0 as? String,
              text.trimmingCharacters(in: .whitespacesAndNewlines).count > want.count else { return nil }
        let ns = text as NSString
        var out: [Box] = []
        var from = 0
        while from < ns.length, out.count < 20 {
            let r = ns.range(of: want, options: [.caseInsensitive, .diacriticInsensitive],
                             range: NSRange(location: from, length: ns.length - from))
            if r.location == NSNotFound { break }
            from = r.location + max(r.length, 1)
            var cf = CFRange(location: r.location, length: r.length)
            guard let rv = AXValueCreate(.cfRange, &cf) else { continue }
            var ref: CFTypeRef?
            guard AXUIElementCopyParameterizedAttributeValue(
                    node, kAXBoundsForRangeParameterizedAttribute as CFString, rv, &ref) == .success,
                  let v = ref, CFGetTypeID(v) == AXValueGetTypeID() else { continue }
            var rect = CGRect.zero
            guard AXValueGetValue(v as! AXValue, .cgRect, &rect), rect.width >= 1, rect.height >= 1 else { continue }
            out.append(Box(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height))
        }
        return out.isEmpty ? nil : out
    }

    private static func string(_ node: AXUIElement, _ attr: String) -> String? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, attr as CFString, &ref) == .success else { return nil }
        if let s = ref as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let n = ref as? NSNumber { return n.stringValue }
        return nil
    }
}
