/// Whether `click --expect` may press: is the named control what a click at
/// the cursor would land on?
///
/// The hit test names the topmost element. Web controls often answer with
/// a child (match on ancestors) or with a page-sized container: an unnamed
/// layer, or Chrome's AXWebArea named after the page title. Neither says
/// which control is under the point, only which window is in front, so
/// then the window is searched for the named control at the point.
/// A hit on another named control, or in another app's window, still fails.
enum ClickGuard {
    /// Roles that stand for the whole page rather than one control.
    static let pageRoles: Set<String> = ["AXWebArea"]

    static func allows(expected: String, role: String, label: String,
                       ancestors: [String], windowShows: () -> Bool) -> Bool {
        let want = expected.lowercased()
        let seen = (["\(role) \(label)"] + ancestors).map { $0.lowercased() }
        if seen.contains(where: { $0.contains(want) }) { return true }
        guard label.isEmpty || pageRoles.contains(role) else { return false }
        return windowShows()
    }
}
