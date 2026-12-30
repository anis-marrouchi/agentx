import AppKit

/// The answer window next door (Lumen, an app of its own). While it runs and
/// is switched on, answers open there and this app is only its button.
///
/// The voice stays on the daemon's speaking queue: Lumen is told the words
/// and when they start and end, so an answer is heard once. An answer Lumen
/// has already played with its own sound is not said again.
@MainActor
final class Lumen {
    private(set) var state = LumenState() {
        didSet { if state != oldValue { onChange?(state, oldValue) } }
    }
    /// Told when Lumen comes, goes, or starts or stops playing.
    var onChange: ((LumenState, LumenState) -> Void)?
    /// Every stop counts, so a line waiting for its turn knows it was dropped.
    private var stops = 0
    private var following: Task<Void, Never>?

    /// Lumen is on this Mac at all: its menu items show.
    var installed: Bool { appURL != nil }
    /// The name people see is the app's own, so it is changed in one place.
    var name: String {
        appURL.flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: "CFBundleName") as? String } ?? "Lumen"
    }
    private var appURL: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: Config.lumenBundleID) }

    // MARK: Following it

    /// Stay connected to it. Not running is the usual case on most Macs:
    /// one refused connection on this Mac every few seconds.
    func follow() {
        following = Task { [weak self] in
            while !Task.isCancelled {
                do { try await self?.read() } catch { /* not running, or it went: off until it answers */ }
                self?.state = LumenState()
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
    }

    private func read() async throws {
        guard let url = URL(string: "\(Config.lumenURL)/button") else { return }
        var req = URLRequest(url: url)
        // The stream is quiet for hours.
        req.timeoutInterval = 86_400
        let (bytes, response) = try await URLSession.shared.bytes(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
        for try await line in bytes.lines {
            if let now = LumenState.read(line) {
                if now.on != state.on { Log.info("lumen: answers \(now.on ? "open there" : "stay here")") }
                let came = now.on && !state.on
                state = now
                if came && muted { mute(true) }
            }
        }
    }

    // MARK: Saying an answer

    /// Say `text` with `speak`, with its words in Lumen's window; or not at
    /// all when Lumen has just said the same answer itself.
    func say(_ text: String, speak: @escaping () async -> Void) async {
        guard state.on else { await speak(); return }
        let stop = stops
        // Its own answer is playing: this one waits for it, as every line
        // waits for the one before.
        while state.playing && stops == stop && !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        guard stops == stop else { return }
        // In a task of its own: the talk key cancels the wait, not the line,
        // which stays in the queue and plays after the listener's turn.
        let line = Task { @MainActor in
            if await self.heard(text) { Log.info("lumen: it has said this answer already"); return }
            guard self.stops == stop else { return }
            Task { await self.show(text, stop: stop) }
            await speak()
        }
        await Self.wait(for: line)
    }

    /// Until `line` is over, or the one waiting is cancelled.
    private static func wait(for line: Task<Void, Never>) async {
        let over = Flag()
        Task { await line.value; over.set = true }
        while !over.set && !Task.isCancelled { try? await Task.sleep(nanoseconds: 50_000_000) }
    }
    @MainActor private final class Flag { var set = false }

    /// The words in Lumen's window, in step with the queue.
    private func show(_ text: String, stop: Int) async {
        var line = LumenLine(text: text), talk = ""
        while !line.over {
            let queue = await AgentClient.queueState()
            let mine: (AgentClient.QueueState.Item) -> Bool = { LumenLine.same($0.text ?? "", text) }
            let seen: LumenLine.Seen = queue?.playing.map(mine) == true ? .playing : queue?.waiting.contains(where: mine) == true ? .waiting : .gone
            let now = Date().timeIntervalSince1970
            if let step = line.look(seen, stopped: stops != stop, now: now) {
                switch step {
                case .start:
                    talk = UUID().uuidString
                    await tell("/line", ["talk": talk, "line": 0, "state": "start", "text": text, "startsAt": Int(now * 1000)])
                case .end(let ms): await tell("/line", ["talk": talk, "line": 0, "state": "end", "ms": ms])
                case .cut: await tell("/line", ["talk": talk, "line": 0, "state": "cut"])
                }
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    private func heard(_ text: String) async -> Bool {
        struct Reply: Decodable { let heard: Bool }
        guard let data = await tell("/heard", ["text": text]) else { return false }
        return (try? JSONDecoder().decode(Reply.self, from: data))?.heard ?? false
    }

    // MARK: Telling it

    /// Quiet: the talk key, or Stop. `drop` also lets go of the answers
    /// still waiting to be said.
    func hush(drop: Bool) {
        if drop { stops += 1 }
        if state.playing { Task { await tell("/do", ["do": "pause"]) } }
    }

    /// The speaker is off or on: the answers it plays itself follow. It is
    /// told again each time it comes, as it starts with its sound on.
    func mute(_ off: Bool) {
        muted = off
        Task { await tell("/do", ["do": off ? "mute" : "unmute"]) }
    }
    private var muted = false

    /// Show its window, starting the app when it is not running.
    func open() {
        Task {
            struct Reply: Decodable { let windows: Int }
            // Its server may answer with no window left to show.
            if let data = await tell("/do", ["do": "window"]),
               let reply = try? JSONDecoder().decode(Reply.self, from: data), reply.windows > 0 { return }
            guard let appURL else { return }
            do { _ = try await NSWorkspace.shared.openApplication(at: appURL, configuration: .init()) }
            catch { Log.warn("lumen: did not open (\(error.localizedDescription))") }
        }
    }

    /// Answers open there, or here as before.
    func setOn(_ on: Bool) { Task { await tell("/settings", ["on": on]) } }

    /// Its window opens by itself when an agent speaks, or stays put away.
    func setOpens(_ opens: Bool) { Task { await tell("/settings", ["opens": opens]) } }

    /// One request; nil when it is not running or refused.
    @discardableResult
    private func tell(_ path: String, _ body: [String: Any]) async -> Data? {
        guard let url = URL(string: Config.lumenURL + path) else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 2
        do {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, response) = try await URLSession.shared.data(for: req)
            return (response as? HTTPURLResponse)?.statusCode == 200 ? data : nil
        } catch {
            Log.info("lumen: \(path) not taken (\(error.localizedDescription))")
            return nil
        }
    }
}
