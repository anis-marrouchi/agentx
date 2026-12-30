import Foundation

/// One answer on its way through the daemon's speaking queue, as Lumen has
/// to be told about it: when its voice starts, and when it is over or cut.
/// Fed with what the queue shows, a few times a second. Free of AppKit and
/// the network, so the tests can drive it.
struct LumenLine {
    enum Step: Equatable { case start, end(ms: Int), cut }

    /// What the queue shows of this line at one look.
    enum Seen { case playing, waiting, gone }

    let text: String
    private var began: Double?
    private var looksGone = 0
    private(set) var over = false

    init(text: String) { self.text = text }

    /// What to tell Lumen now, if anything. A line sent back to wait (the
    /// talk key) is cut, and starts again when its turn comes back.
    mutating func look(_ seen: Seen, stopped: Bool, now: Double) -> Step? {
        guard !over else { return nil }
        switch seen {
        case .playing:
            looksGone = 0
            guard began == nil else { return nil }
            began = now
            return .start
        case .waiting:
            looksGone = 0
            guard began != nil else { return nil }
            began = nil
            return .cut
        case .gone:
            if let since = began {
                over = true
                return stopped ? .cut : .end(ms: max(1, Int((now - since) * 1000)))
            }
            // Not in the queue yet, or never taken: a few looks, then let go.
            looksGone += 1
            over = stopped || looksGone >= Self.patience
            return nil
        }
    }

    /// Looks at a queue without the line before it is given up.
    static let patience = 20

    /// The queue's text and ours are the same line: the daemon may tidy
    /// spaces and marks, so only letters and digits count.
    static func same(_ a: String, _ b: String) -> Bool {
        let x = plain(a), y = plain(b)
        return !x.isEmpty && x == y
    }

    private static func plain(_ s: String) -> String {
        String(String.UnicodeScalarView(s.lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains)))
    }
}

/// What Lumen says about itself on /button.
struct LumenState: Decodable, Equatable {
    /// Answers open there: switched on, with its window there to show them.
    var on = false
    /// It plays an answer with a sound of its own.
    var playing = false
    /// Its window opens by itself when an agent speaks. Nil when it is not
    /// running, or is from before this choice.
    var opens: Bool?

    /// One line of its event stream, or nil when the line is not a state.
    static func read(_ line: String) -> LumenState? {
        guard line.hasPrefix("data: ") else { return nil }
        return try? JSONDecoder().decode(LumenState.self, from: Data(line.dropFirst(6).utf8))
    }
}
