import Foundation

/// A burst of keys (the `keys` verb): its pacing and when it gives up.
///
/// Pacing: in this helper `Thread.sleep(0.025)` measured ~70-95 ms (timer
/// coalescing on a background process), so a burst asked for 25 ms between
/// keys sent ~3.4 a second (2048 run, 2026-12-18: 104 keys in 30 s). A
/// strict, zero-leeway timer keeps the asked spacing.
///
/// Giving up: a burst stops only when the window has not changed for the
/// longer of `minQuiet` and one pass of the sequence. A few keys that move
/// nothing (2048: "up" when nothing can go up) never stop it; a dialog
/// that swallows every key still does.
enum Burst {

    /// Wait `seconds`, to within about a millisecond.
    static func wait(_ seconds: TimeInterval) {
        guard seconds > 0 else { return }
        let done = DispatchSemaphore(value: 0)
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        timer.schedule(deadline: .now() + seconds, leeway: .nanoseconds(0))
        timer.setEventHandler { done.signal() }
        timer.resume()
        done.wait()
        timer.cancel()
    }
    private static let queue = DispatchQueue(label: "agentx.burst", qos: .userInteractive)

    /// How long the window may stay unchanged before the burst stops.
    static let minQuiet: TimeInterval = 1.0
    static func quiet(keys: Int, delay: TimeInterval) -> TimeInterval {
        max(minQuiet, Double(keys) * delay)
    }

    /// A cell must change by more than this (of 255) to count: past
    /// capture noise, under a tile or a line of text changing colour.
    static let cellChange = 16

    /// Did anything visible change between two grids? One cell is
    /// enough: a merged tile on a big browser window moves the mean of a
    /// whole-window grid too little to see (the old 0.004 mean bar).
    static func moved(_ a: [UInt8], _ b: [UInt8]) -> Bool {
        guard a.count == b.count else { return true }
        for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > cellChange { return true }
        return false
    }

    /// Tracks when the window last changed.
    struct Stall {
        let quiet: TimeInterval
        private(set) var lastChange: TimeInterval
        init(quiet: TimeInterval, start: TimeInterval) { self.quiet = quiet; lastChange = start }
        /// One sample; true when the burst should stop.
        mutating func sample(moved: Bool, at t: TimeInterval) -> Bool {
            if moved { lastChange = t; return false }
            return t - lastChange >= quiet
        }
    }
}

/// How fast the `type` verb goes, and what each key press carries.
enum TypePace {
    /// Doing a task: about 12 ms a character. A caller whose typing is
    /// there to be read, such as a recorded lesson, passes `--wpm 260`.
    static let task = 1200.0
    static let limits = 60.0...2400.0
    /// Uneven spacing, and a little more after a space.
    static let jitter = 0.65...1.45

    /// The `--wpm` flag, kept within `limits`; `task` without a number.
    static func wpm(_ flag: String?) -> Double {
        guard let n = flag.flatMap(Double.init), n.isFinite else { return task }
        return min(max(n, limits.lowerBound), limits.upperBound)
    }

    static func delay(after ch: Character, wpm: Double, jitter: Double) -> TimeInterval {
        let base = 60.0 / (wpm * 5.0)
        return base * (jitter + (ch == " " ? 0.9 : 0))
    }

    /// One press carries one whole visible character: an accent or an
    /// Arabic vowel sign never travels apart from its letter.
    static func units(_ ch: Character) -> [UInt16] { Array(String(ch).utf16) }
}
