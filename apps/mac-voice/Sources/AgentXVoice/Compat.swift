import AppKit
import SwiftUI

// macOS 12 support (#3673). An Intel Mac on macOS 12 builds this app with
// at most Xcode 14.2 (Swift 5.7, the macOS 13 SDK), so an API from a newer
// SDK sits behind `#if compiler(...)` as well as `#available`: the guard
// alone still names a symbol that SDK does not have.

#if !compiler(>=5.9)
extension MainActor {
    /// Swift 5.9's MainActor.assumeIsolated for older compilers: run a
    /// main-actor closure from code already on the main thread.
    static func assumeIsolated<T>(_ operation: @MainActor () throws -> T) rethrows -> T {
        precondition(Thread.isMainThread, "assumeIsolated off the main thread")
        return try withoutActuallyEscaping(operation) { op in
            try unsafeBitCast(op, to: (() throws -> T).self)()
        }
    }
}
#endif

extension NSMenuItem {
    /// A menu section title: the system's header from macOS 14, a disabled
    /// item before it.
    static func sectionTitle(_ title: String) -> NSMenuItem {
        #if compiler(>=5.9)
        if #available(macOS 14, *) { return .sectionHeader(title: title) }
        #endif
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }
}

/// A settings row: a title and its value or control. LabeledContent from
/// macOS 13, a plain row before it.
struct Labeled<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        if #available(macOS 13, *) {
            LabeledContent(title) { content }
        } else {
            HStack {
                Text(title)
                Spacer(minLength: 8)
                content
            }
        }
    }
}

extension Labeled where Content == Text {
    init(_ title: String, value: String) {
        self.init(title) { Text(value).foregroundColor(.secondary) }
    }
}

extension View {
    /// System Settings' grouped form from macOS 13; the default form before it.
    @ViewBuilder func groupedForm() -> some View {
        if #available(macOS 13, *) { formStyle(.grouped) } else { self }
    }
}
