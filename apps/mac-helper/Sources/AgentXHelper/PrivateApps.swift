/// Apps the daemon never lets an agent see (#3458): Notes, Messages, Mail and
/// `voice.excludedApps`. The same rule as `isExcludedApp` in
/// src/voice/safety.ts: the whole name, or the name then a space ("1Password"
/// also covers "1Password 7"), case-insensitive, with any ".app" dropped.
enum PrivateApps {
    static func refused(_ app: String, by list: [String]) -> Bool {
        var a = app.trimmingCharacters(in: .whitespaces).lowercased()
        if a.hasSuffix(".app") { a = String(a.dropLast(4)) }
        if a.isEmpty { return false }
        return list.contains { item in
            let e = item.trimmingCharacters(in: .whitespaces).lowercased()
            return !e.isEmpty && (a == e || a.hasPrefix(e + " "))
        }
    }

    /// A comma-separated `--refuse` flag as a list.
    static func parse(_ flag: String?) -> [String] {
        (flag ?? "").split(separator: ",").map { String($0) }.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    }
}
