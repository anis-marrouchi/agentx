import AppKit
import Foundation
import SwiftUI

// Swift 5.7 is the newest compiler macOS 12 can run (#3673), and
// `agentx desktop install` builds the app on the user's own Mac. What its
// standard library lacks is added here, for that compiler only.

#if compiler(<5.9)
extension MainActor {
    /// Runs `operation` as main-actor code. Like the Swift 5.9 original, the
    /// caller must already be on the main thread; this one does not check.
    @discardableResult
    static func assumeIsolated<T>(_ operation: @MainActor () throws -> T) rethrows -> T {
        try withoutActuallyEscaping(operation) { op in
            try unsafeBitCast(op, to: (() throws -> T).self)()
        }
    }
}
#endif

/// SwiftUI's `State` property wrapper under a name of our own. The macOS 27
/// SDK also has a `@State` macro, whose plugin ships with Xcode but not with
/// the Command Line Tools, so writing `@State` breaks `agentx desktop
/// install` there (#3888). Use `@ViewState` in this app instead.
typealias ViewState = SwiftUI.State

extension Task where Success == Never, Failure == Never {
    /// Task.sleep(for: .seconds(n)) needs macOS 13.
    static func sleep(seconds: Double) async throws {
        try await sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
    }
}

extension NSMenuItem {
    /// A menu section title: the macOS 14 header where the SDK and the Mac
    /// have it, else a greyed line.
    static func axHeader(_ title: String) -> NSMenuItem {
        #if compiler(>=5.9)
        if #available(macOS 14.0, *) { return .sectionHeader(title: title) }
        #endif
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }
}

/// LabeledContent (macOS 13) where there is one, else the title and its
/// content in a row, as a macOS 12 form shows them.
struct AXLabeled<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        if #available(macOS 13.0, *) {
            LabeledContent(title) { content }
        } else {
            HStack {
                Text(title)
                Spacer()
                content
            }
        }
    }
}

extension AXLabeled where Content == Text {
    init(_ title: String, value: String) {
        self.init(title) { Text(value).foregroundColor(.secondary) }
    }
}

extension View {
    /// The grouped form style (macOS 13); macOS 12 keeps its own.
    @ViewBuilder func axGroupedForm() -> some View {
        if #available(macOS 13.0, *) { formStyle(.grouped) } else { self }
    }
}
