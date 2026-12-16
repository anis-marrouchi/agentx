import CoreGraphics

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

    /// Whether the tree under `root` has a node named `expected` whose frame
    /// covers `p`. Subtrees whose frame misses the point are searched last,
    /// not skipped: Chromium nests whole pages under a container with a
    /// bogus frame (the Hub's Settings links sit under a 1-px-tall group,
    /// #3403). A match must still cover the point itself.
    static func treeShows<Node>(_ expected: String, at p: CGPoint, root: Node, budget: Int = 3000,
                                describe: (Node) -> String, frame: (Node) -> CGRect?,
                                children: (Node) -> [Node]) -> Bool {
        let want = expected.lowercased()
        var near = [root], far: [Node] = []
        var left = budget
        while left > 0, let node = near.popLast() ?? far.popLast() {
            left -= 1
            let covers = frame(node).map { $0.contains(p) || $0.width < 1 } ?? true
            if covers, describe(node).lowercased().contains(want) { return true }
            if covers { near.append(contentsOf: children(node)) } else { far.append(contentsOf: children(node)) }
        }
        return false
    }
}
