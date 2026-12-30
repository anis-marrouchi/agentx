import Foundation

/// Everything the widget needs to find, resolved once at launch.
///
/// Keys are read from files first and the environment second, because a
/// GUI app launched from Finder inherits almost nothing from a login
/// shell — an app that only reads the environment works when you run it
/// from a terminal and mysteriously fails when you double-click it.
enum Config {
    static let daemonURL = env("AGENTX_DAEMON_URL") ?? "http://127.0.0.1:18800"
    /// The dashboard, for the menu's Settings… and History….
    static let dashboardURL = env("AGENTX_DASHBOARD_URL") ?? "http://127.0.0.1:4202"
    /// Lumen, the answer window: its server on this Mac, and its app.
    static let lumenURL = env("AGENTX_LUMEN_URL") ?? "http://127.0.0.1:18882"
    static let lumenBundleID = env("AGENTX_LUMEN_ID") ?? "tn.noqta.lumen"
    /// An agent pinned by the environment. Wins over the menu's choice.
    static let agentID = env("AGENTX_VOICE_AGENT")

    /// The agent picked in the menu, remembered across launches. A UI
    /// choice, so UserDefaults rather than agentx.json.
    static var chosenAgentID: String? {
        get { UserDefaults.standard.string(forKey: "targetAgent") }
        set { UserDefaults.standard.set(newValue, forKey: "targetAgent") }
    }

    /// The floating pill stays on screen when idle. Off by default: the
    /// menu-bar icon shows the state, and the pill appears only while
    /// listening or answering.
    static var showPill: Bool {
        get { UserDefaults.standard.bool(forKey: "showPill") }
        set { UserDefaults.standard.set(newValue, forKey: "showPill") }
    }

    /// The pill's orb moves with the voice. On by default; off keeps it
    /// still in every state, as Reduce Motion does.
    static var animatedOrb: Bool {
        get { UserDefaults.standard.object(forKey: "animatedOrb") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "animatedOrb") }
    }

    /// "Play mode" in the menu (#505): the character may play on a frozen
    /// picture of the screen when asked, and plays with the pointer while
    /// idle. Off by default.
    static var playMode: Bool {
        get { UserDefaults.standard.bool(forKey: "playMode") }
        set { UserDefaults.standard.set(newValue, forKey: "playMode") }
    }

    /// Where the pill was last dragged to (its bottom-left corner, in
    /// screen points). Nil: the default corner.
    static var pillOrigin: CGPoint? {
        get { point("pillOrigin") }
        set { setPoint(newValue, "pillOrigin") }
    }

    /// Where the pill reduced to its orb was last dragged to. Nil: the
    /// middle of the bottom edge. Kept apart from the pill's own place.
    static var orbOrigin: CGPoint? {
        get { point("orbOrigin") }
        set { setPoint(newValue, "orbOrigin") }
    }

    private static func point(_ key: String) -> CGPoint? {
        guard let xy = UserDefaults.standard.array(forKey: key) as? [Double], xy.count == 2 else { return nil }
        return CGPoint(x: xy[0], y: xy[1])
    }

    private static func setPoint(_ p: CGPoint?, _ key: String) {
        if let p { UserDefaults.standard.set([Double(p.x), Double(p.y)], forKey: key) }
        else { UserDefaults.standard.removeObject(forKey: key) }
    }

    /// Where the character was last dragged to (the point under it, in
    /// screen points). Its own key, so the pill's place is kept for the
    /// orb look. Nil: under its bubble's default corner.
    static var characterPlace: CGPoint? {
        get {
            guard let xy = UserDefaults.standard.array(forKey: "characterPlace") as? [Double], xy.count == 2
            else { return nil }
            return CGPoint(x: xy[0], y: xy[1])
        }
        set {
            if let p = newValue { UserDefaults.standard.set([Double(p.x), Double(p.y)], forKey: "characterPlace") }
            else { UserDefaults.standard.removeObject(forKey: "characterPlace") }
        }
    }

    /// The agent actually answering: `agentID`, else `chosenAgentID`, else
    /// the daemon's default (AgentClient.resolveAgent). Progress follows it.
    @MainActor static var effectiveAgentID: String = ""

    /// Who speaks before the daemon has said which voice an agent uses:
    /// "system" (free macOS voices, the default) or "elevenlabs".
    static let voiceProvider = env("AGENTX_VOICE_PROVIDER") ?? "system"

    /// ElevenLabs default voice, used when the answering agent has none
    /// configured. Override with AGENTX_VOICE_ID.
    static let voiceID = env("AGENTX_VOICE_ID") ?? "21m00Tcm4TlvDq8ikWAM"

    /// One voice session per launch. The daemon uses it to decide whether
    /// an agent still needs to introduce itself.
    static let voiceSession = UUID().uuidString
    static let sttModel = env("AGENTX_STT_MODEL") ?? "scribe_v1"

    /// How to invoke smart paste. Run through a login shell, so this is a
    /// command line rather than a path.
    ///
    /// Environment, then a file, then a guess — the same order as the keys
    /// below and for the same reason, with one extra: `agentx` on PATH is
    /// very often the WRONG agentx. It is commonly a globally installed
    /// copy of the published package rather than the local build, so it
    /// silently lacks anything unreleased, and a login shell may resolve
    /// `node` to a version old enough that the CLI will not start at all.
    /// Both were true on the machine this was written on. The file is how
    /// a machine says which build it actually means.
    /// How to invoke `agentx notify`. Derived from pasteCommand so a
    /// machine only has to say once where its agentx lives.
    static var notifyCommand: String {
        pasteCommand.replacingOccurrences(of: " paste", with: " notify")
    }

    static let pasteCommand: String = {
        if let c = env("AGENTX_PASTE_COMMAND"), !c.isEmpty { return c }
        if let s = try? String(contentsOfFile: "\(NSHomeDirectory())/.agentx/paste-command.txt",
                               encoding: .utf8) {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { return t }
        }
        return "agentx paste"
    }()
    static let ttsModel = env("AGENTX_TTS_MODEL") ?? "eleven_turbo_v2_5"


    /// nil when no key is available anywhere — the app still runs, falling
    /// back to local STT and `say`, which is the whole point of having a
    /// fallback rather than refusing to start.
    static let elevenLabsKey: String? = {
        if let k = env("ELEVENLABS_API_KEY"), !k.isEmpty { return k }
        for path in ["\(NSHomeDirectory())/.elevenlabs/key",
                     "\(NSHomeDirectory())/.agentx/elevenlabs-key.txt"] {
            if let s = try? String(contentsOfFile: path, encoding: .utf8) {
                let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { return t }
            }
        }
        return nil
    }()

    /// Keys for the cloud speech-to-text engines (#3536), from the
    /// environment the app was started with. nil: that engine is skipped.
    static let openAIKey = env("OPENAI_API_KEY")
    static let geminiKey = env("GEMINI_API_KEY")
    static let googleCloudKey = env("GOOGLE_CLOUD_API_KEY")

    private static func env(_ k: String) -> String? {
        guard let v = ProcessInfo.processInfo.environment[k], !v.isEmpty else { return nil }
        return v
    }
}
