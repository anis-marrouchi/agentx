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
