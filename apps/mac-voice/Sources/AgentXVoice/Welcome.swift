import AppKit
import AVFoundation
import SwiftUI

/// First open (#3428): the talk key up front, the three macOS switches one
/// at a time with their live state, a dry run that points and clicks
/// nothing, and what is sent where. Opened at launch until Done, so a
/// Quit & Reopen comes back to it. The words and order are WelcomeMath's.
@MainActor
final class WelcomeModel: ObservableObject {
    typealias Grant = WelcomeMath.Grant
    @Published var allowed: [Grant: Bool] = [:]
    @Published var talk = HotkeySpec.display("opt+space")
    @Published var touring = false
    /// Where the "See it work" button sits in the content view
    /// (top-left origin). The tour's last stop lands on its centre.
    var tourButton: CGRect = .zero
    var onTour: (() -> Void)?
    var onDone: (() -> Void)?
    private var timer: Timer?

    static let doneKey = "welcomeDone"
    static var done: Bool {
        get { UserDefaults.standard.bool(forKey: doneKey) }
        set { UserDefaults.standard.set(newValue, forKey: doneKey) }
    }

    /// Checked every second while the window is open: the person flips the
    /// switch in System Settings and the row turns green here.
    func watch() {
        refresh()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
    }

    func stop() { timer?.invalidate(); timer = nil }

    func refresh() {
        var now: [Grant: Bool] = [.microphone: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized]
        if let h = Self.helper(["trusted"]) {
            now[.accessibility] = h["trusted"] as? Bool ?? false
            now[.screen] = h["screen"] as? Bool ?? false
        }
        if now != allowed { allowed = now }
    }

    /// macOS's own prompt first (it also puts the app in the list), then
    /// the pane, where the switch is.
    func ask(_ step: WelcomeMath.Step) {
        switch step.grant {
        case .microphone:
            if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
                AVCaptureDevice.requestAccess(for: .audio) { _ in Task { @MainActor in self.refresh() } }
                return
            }
        case .accessibility: _ = Self.helper(["ask-access", "accessibility"])
        case .screen: _ = Self.helper(["ask-access", "screen"])
        }
        if let url = URL(string: step.pane) { NSWorkspace.shared.open(url) }
    }

    /// Quits and opens AgentX Voice again; the window comes back at the
    /// next step because Done was not pressed.
    func reopen() {
        let app = Bundle.main.bundleURL.path
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", "sleep 1; /usr/bin/open \"$0\"", app]
        try? p.run()
        NSApp.terminate(nil)
    }

    /// AgentX Helper, where `agentx desktop install` puts it, or the
    /// AGENTX_MAC_HELPER / AGENTX_DESKTOP_HELPER override.
    static var helperPath: String? {
        let env = ProcessInfo.processInfo.environment
        let path = [env["AGENTX_DESKTOP_HELPER"], env["AGENTX_MAC_HELPER"]]
            .compactMap { $0?.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty }
            ?? NSHomeDirectory() + "/Applications/AgentX Helper.app/Contents/MacOS/agentx-mac-helper"
        return FileManager.default.isExecutableFile(atPath: path) ? path : nil
    }

    /// One helper call's JSON; nil when the helper is missing or fails.
    static func helper(_ args: [String]) -> [String: Any]? {
        guard let path = helperPath else { return nil }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        p.waitUntilExit()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}

struct WelcomeView: View {
    @ObservedObject var model: WelcomeModel

    var body: some View {
        let next = WelcomeMath.next(model.allowed)
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Talk to your Mac").font(.system(size: 22, weight: .semibold))
                Text(WelcomeMath.talkLine(model.talk)).font(.system(size: 15))
                    .foregroundStyle(Color(nsColor: Brand.inkSoft))
            }
            group("Allow three switches") {
                ForEach(WelcomeMath.steps, id: \.grant) { step in
                    row(step, allowed: model.allowed[step.grant] == true, current: step.grant == next)
                    if step.grant != WelcomeMath.steps.last?.grant { Divider() }
                }
            }
            group("See it work") {
                HStack {
                    Text("The pointer shows what it would do. No key needed; it clicks nothing.")
                        .font(.system(size: 13)).foregroundStyle(Color(nsColor: Brand.inkSoft))
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(model.touring ? "Showing…" : "See it work") { model.onTour?() }
                        .disabled(model.touring)
                        .background(GeometryReader { g in
                            Color.clear.onAppear { model.tourButton = g.frame(in: .named(Self.space)) }
                                .onChange(of: g.frame(in: .named(Self.space))) { model.tourButton = $0 }
                        })
                }.padding(.vertical, 10)
            }
            group("What is sent, and to whom") {
                ForEach(WelcomeMath.privacy, id: \.what) { item in
                    HStack(alignment: .firstTextBaseline) {
                        Text(item.what).font(.system(size: 13, weight: .medium)).frame(width: 96, alignment: .leading)
                        Text(item.where).font(.system(size: 13)).foregroundStyle(Color(nsColor: Brand.inkSoft))
                            .fixedSize(horizontal: false, vertical: true)
                    }.padding(.vertical, 5)
                }
            }
            HStack {
                if next != nil {
                    Text("You can come back here from the menu bar: Welcome…")
                        .font(.system(size: 12)).foregroundStyle(Color(nsColor: Brand.inkSoft))
                }
                Spacer()
                // One primary action: Allow while a switch is off, Done after.
                if next == nil {
                    Button("Done") { model.onDone?() }.keyboardShortcut(.defaultAction)
                } else {
                    Button("Done") { model.onDone?() }
                }
            }
        }
        .padding(24)
        .frame(width: 560)
        .coordinateSpace(name: Self.space)
    }

    /// The whole window's content, top-left origin. `.global` is not used:
    /// it counts from the top of the title bar, a title bar's height off.
    static let space = "welcome"

    private func group<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title.uppercased()).font(.system(size: 11, weight: .medium))
                .foregroundStyle(Color(nsColor: Brand.inkSoft))
            VStack(alignment: .leading, spacing: 0) { content() }
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: Brand.Radius.md).stroke(Color(nsColor: .separatorColor)))
        }
    }

    private func row(_ step: WelcomeMath.Step, allowed: Bool, current: Bool) -> some View {
        HStack(spacing: 10) {
            Image(systemName: allowed ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(allowed ? Color(nsColor: Brand.ok) : Color(nsColor: Brand.inkSoft))
                .accessibilityLabel(allowed ? "Allowed" : "Not allowed yet")
            VStack(alignment: .leading, spacing: 2) {
                Text(step.title).font(.system(size: 13, weight: .medium))
                Text(step.why).font(.system(size: 12)).foregroundStyle(Color(nsColor: Brand.inkSoft))
            }
            Spacer()
            if allowed {
                Text("Allowed").font(.system(size: 12)).foregroundStyle(Color(nsColor: Brand.okInk))
            } else if WelcomeModel.helperPath == nil && step.grant != .microphone {
                Text("Run agentx desktop install").font(.system(size: 12)).foregroundStyle(Color(nsColor: Brand.warnInk))
            } else {
                if step.reopen {
                    Button("Quit & Reopen") { model.reopen() }.help("macOS applies this switch after a fresh start")
                }
                if current {
                    Button("Allow…") { model.ask(step) }.buttonStyle(.borderedProminent)
                } else {
                    Button("Allow…") { model.ask(step) }
                }
            }
        }.padding(.vertical, 10)
    }
}

@MainActor
final class WelcomeWindow: NSObject, NSWindowDelegate {
    let model = WelcomeModel()
    private var window: NSWindow?
    private let tour = WelcomeTour()

    override init() {
        super.init()
        model.onDone = { [weak self] in
            WelcomeModel.done = true
            self?.window?.close()
        }
        model.onTour = { [weak self] in self?.runTour() }
    }

    func show() {
        if window == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 600),
                             styleMask: [.titled, .closable], backing: .buffered, defer: false)
            w.title = "Welcome to AgentX Voice"
            w.isReleasedWhenClosed = false
            w.contentView = NSHostingView(rootView: WelcomeView(model: model).font(.axBody).tint(Color(nsColor: Brand.accent)))
            w.delegate = self
            w.center()
            window = w
        }
        model.watch()
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) { model.stop() }

    private func runTour() {
        guard let window, let screen = window.screen ?? NSScreen.main else { return }
        // The pointer ends on the window's own "See it work" button.
        let r = model.tourButton
        let at: NSPoint
        if let content = window.contentView, r != .zero {
            // SwiftUI measures from the top left; AppKit screens from the bottom left.
            let local = content.isFlipped ? NSPoint(x: r.midX, y: r.midY)
                                          : NSPoint(x: r.midX, y: content.bounds.height - r.midY)
            at = window.convertPoint(toScreen: content.convert(local, to: nil))
        } else {
            at = NSPoint(x: window.frame.maxX - 80, y: window.frame.midY)
        }
        let button = (x: Double(at.x), y: Double(at.y))
        Log.info("welcome tour: dry run, ending on the button at \(Int(at.x)),\(Int(at.y))")
        model.touring = true
        tour.play(on: screen, button: button, talk: WelcomeMath.talkLine(model.talk)) { [weak self] in
            self?.model.touring = false
        }
    }
}
