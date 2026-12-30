import AppKit
import ApplicationServices

/// What currently has keyboard focus.
///
/// This exists because of a near miss. A lesson located "the search box",
/// clicked it, and typed. The click landed on a navigation LINK rather
/// than an input, the page changed underneath, focus ended up somewhere
/// else entirely, and the next step pressed Return. On a social site the
/// thing that had focus could have been the compose box — so a search
/// query was one keystroke from being published.
///
/// Synthetic typing goes wherever focus is. It cannot tell a search field
/// from a post composer from a terminal. So the caller has to look first,
/// and that means a way to ask.
enum Focus {

    struct Focused: Codable {
        let role: String
        let label: String
        let value: String?
        /// True when this can accept typing at all.
        let editable: Bool
        /// True when typing here plausibly PUBLISHES something. Heuristic
        /// and deliberately over-inclusive: the cost of a false alarm is a
        /// refused step, and the cost of a miss is a public post.
        let publishRisk: Bool
        let app: String
        /// Where it is on screen, to check it is the field meant (#3880).
        let frame: CGRect?
    }

    /// Roles that accept text.
    private static let editableRoles: Set<String> = [
        "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField",
    ]

    /// Words that suggest the field posts, sends or publishes. Checked
    /// against the label, the placeholder and the nearest container — in
    /// several languages, because the UI under test is not always English.
    private static let publishWords = [
        "post", "tweet", "compose", "reply", "publish", "send", "message",
        "comment", "status", "quoi de neuf", "publier", "répondre", "envoyer",
        "tweeter", "message", "commentaire",
    ]

    /// Typed text as the screen may show it: itself only in a single-line
    /// field that is not secure, dots anywhere else. A terminal's password
    /// prompt cannot be told apart from its other text (it is a text area),
    /// so whatever we cannot be sure of is dotted.
    static func shown(_ text: String) -> String {
        if let app = NSWorkspace.shared.frontmostApplication {
            var ref: CFTypeRef?
            let axApp = AXUIElementCreateApplication(app.processIdentifier)
            if AXUIElementCopyAttributeValue(axApp, kAXFocusedUIElementAttribute as CFString, &ref) == .success,
               CFGetTypeID(ref) == AXUIElementGetTypeID() {
                let element = unsafeBitCast(ref, to: AXUIElement.self)
                if ["AXTextField", "AXSearchField", "AXComboBox"].contains(string(element, kAXRoleAttribute) ?? ""),
                   string(element, kAXSubroleAttribute) != kAXSecureTextFieldSubrole {
                    return text
                }
            }
        }
        return String(repeating: "•", count: min(text.count, 12))
    }

    /// `pid`: that app's focus instead of the front app's (#3504).
    static func current(pid: pid_t? = nil) -> Focused? {
        // Ask the frontmost application directly, the way AXTree does.
        //
        // Going through the system-wide element's focused-application
        // attribute returned nothing here even with a text field focused,
        // and a focus check that always fails is a gate that blocks
        // everything — safe, and useless. Force-casting a CFTypeRef that
        // came back nil also silently yields nil rather than an error,
        // which is how this hid.
        guard let app = pid.map({ NSRunningApplication(processIdentifier: $0) }) ?? NSWorkspace.shared.frontmostApplication else { return nil }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)

        var elementRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(axApp, kAXFocusedUIElementAttribute as CFString, &elementRef) == .success,
              CFGetTypeID(elementRef) == AXUIElementGetTypeID()
        else { return nil }
        let element = unsafeBitCast(elementRef, to: AXUIElement.self)

        let role = string(element, kAXRoleAttribute) ?? ""
        let label = [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute]
            .compactMap { string(element, $0) }
            .first(where: { !$0.isEmpty }) ?? ""
        let value = string(element, kAXValueAttribute)

        // Also consider the enclosing container: a composer's textbox is
        // often unlabelled while its parent says "Post".
        var context = "\(label) \(string(element, kAXRoleDescriptionAttribute) ?? "")"
        var parentRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXParentAttribute as CFString, &parentRef) == .success,
           let parent = parentRef as! AXUIElement? {
            context += " " + ([kAXTitleAttribute, kAXDescriptionAttribute]
                .compactMap { string(parent, $0) }.joined(separator: " "))
        }
        let haystack = context.lowercased()
        let risky = publishWords.contains { haystack.contains($0) }

        return Focused(
            role: role,
            label: label,
            value: value,
            editable: editableRoles.contains(role)
                || (string(element, kAXRoleDescriptionAttribute)?.lowercased().contains("text") ?? false),
            publishRisk: risky,
            app: app.localizedName ?? "unknown",
            frame: frame(element))
    }

    /// The focus, once it is on the field meant (#3880): a click may take a
    /// moment to move it. The last one seen when it does not get there.
    static func settled(at: CGPoint?, field: String?) -> Focused? {
        guard at != nil || field != nil else { return current() }
        let until = ProcessInfo.processInfo.systemUptime + 0.5
        while true {
            let f = current()
            if let f, f.editable,
               TypeRule.elsewhere(role: f.role, label: f.label, frame: f.frame, at: at, field: field) == nil { return f }
            if ProcessInfo.processInfo.systemUptime >= until { return f }
            Burst.wait(0.04)
        }
    }

    private static func frame(_ node: AXUIElement) -> CGRect? {
        var p: CFTypeRef?, s: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, kAXPositionAttribute as CFString, &p) == .success,
              AXUIElementCopyAttributeValue(node, kAXSizeAttribute as CFString, &s) == .success,
              let p, let s, CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID()
        else { return nil }
        var origin = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(unsafeBitCast(p, to: AXValue.self), .cgPoint, &origin),
              AXValueGetValue(unsafeBitCast(s, to: AXValue.self), .cgSize, &size) else { return nil }
        return CGRect(origin: origin, size: size)
    }

    private static func string(_ node: AXUIElement, _ attr: String) -> String? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, attr as CFString, &ref) == .success else { return nil }
        if let s = ref as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
        return nil
    }
}
