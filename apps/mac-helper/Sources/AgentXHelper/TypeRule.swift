import Foundation

/// When typing at the focus is refused, kept apart from the screen so it
/// can be tested.
enum TypeRule {
    /// Why `text` may not be typed, else nil. `draft`: the person said yes
    /// to writing in a compose field (#3819). It lifts that one check, and
    /// for a new line only in an email's body (#3880): in a chat box a new
    /// line often sends.
    static func refusal(role: String, label: String, editable: Bool, publishRisk: Bool, text: String, draft: Bool) -> String? {
        if !editable {
            return "refusing to type: focus is \(role) \"\(label)\", which does not accept text"
        }
        guard publishRisk else { return nil }
        let field = "refusing to type: focus looks like a compose or send field (\(role) \"\(label)\")"
        if !draft {
            return "\(field). Ask the person if you may write the draft there, and call again with confirmed: true once they said yes (helper: --draft). That yes is for writing, not for sending"
        }
        if text.contains(where: \.isNewline), !emailBody(role: role, label: label) {
            return "\(field), and a new line there may send it. A yes to write the draft does not cover that: type the text without new lines"
        }
        return nil
    }

    /// What mail apps call the body of an email. The label has to start
    /// with one: "Message" alone is what chat boxes are called.
    private static let bodyNames = [
        "message body", "corps du message", "nachrichtentext", "cuerpo del mensaje",
        "corpo da mensagem", "corpo del messaggio", "نص الرسالة",
    ]

    /// The body of an email, where a line break never sends (#3880).
    static func emailBody(role: String, label: String) -> Bool {
        role == "AXTextArea" && bodyNames.contains { fold(label).hasPrefix(fold($0)) }
    }

    /// Why the focused field is not the one meant, else nil (#3880): a
    /// subject was typed into an email's To, where the cursor still was.
    /// `at`: the point clicked for it. `field`: its name. Either is enough.
    /// Neither given, or a focus with no real frame (web editors keep it in
    /// a hidden one-pixel box): it cannot be told, so it is not refused.
    static func elsewhere(role: String, label: String, frame: CGRect?, at: CGPoint?, field: String?) -> String? {
        guard at != nil || field != nil else { return nil }
        if let field, names(label, field) { return nil }
        guard let frame, frame.width >= 4, frame.height >= 4 else { return nil }
        if let at, frame.insetBy(dx: -2, dy: -2).contains(at) { return nil }
        let meant = field.map { "\"\($0)\"" } ?? "the field that was clicked"
        return "refusing to type: the cursor is in \(role) \"\(label.prefix(80))\", not in \(meant), so nothing was typed. Look, click the field, then type again"
    }

    /// Every word of `field` is in `label`.
    private static func names(_ label: String, _ field: String) -> Bool {
        let want = words(field), have = Set(words(label))
        return !want.isEmpty && want.allSatisfy { have.contains($0) }
    }

    private static func words(_ s: String) -> [String] {
        fold(s).split { !$0.isLetter && !$0.isNumber }.map(String.init)
    }

    private static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
}
