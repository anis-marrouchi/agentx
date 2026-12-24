/// When typing at the focus is refused, kept apart from the screen so it
/// can be tested.
enum TypeRule {
    /// Why `text` may not be typed, else nil. `draft`: the person said yes
    /// to writing in a compose field (#3819). It lifts that one check, and
    /// never for a new line, which sends in many message boxes.
    static func refusal(role: String, label: String, editable: Bool, publishRisk: Bool, text: String, draft: Bool) -> String? {
        if !editable {
            return "refusing to type: focus is \(role) \"\(label)\", which does not accept text"
        }
        guard publishRisk else { return nil }
        let field = "refusing to type: focus looks like a compose or send field (\(role) \"\(label)\")"
        if !draft {
            return "\(field). Ask the person if you may write the draft there, and call again with confirmed: true once they said yes (helper: --draft). That yes is for writing, not for sending"
        }
        if text.contains(where: \.isNewline) {
            return "\(field), and a new line there may send it. A yes to write the draft does not cover that: type the text without new lines"
        }
        return nil
    }
}
