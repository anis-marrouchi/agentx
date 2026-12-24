import Foundation

/// The keys and mouse buttons held down, and the pointer's steady movement
/// (#3718): "hold W and right mouse, go left, stop".
///
/// One rule above the rest: nothing stays down. `releaseAll` lets go of
/// everything at once, and it runs on stop, when the front app changes, after
/// `maxSeconds` without a new command, and before the helper exits.
///
/// Every post goes through the lock, so nothing is pressed or moved after a
/// release has begun. What an event is lives in `HeldInput`; here it is
/// handed in, so the tests press nothing.
final class Held {

    struct Input: Equatable {
        enum Kind { case key, button }
        let kind: Kind
        let name: String
        /// The app a key went down in: it is let go in the same one.
        var pid: pid_t?
        /// The key it went down on, when that depends on the layout (#3752):
        /// it is let go on the same one.
        var code: UInt16?
        /// Modifiers said with a button: they mark its drag, no key goes down.
        var with: [String] = []
        static func == (a: Input, b: Input) -> Bool { a.kind == b.kind && a.name == b.name }
        static func key(_ name: String, pid: pid_t? = nil) -> Input {
            let n = name.lowercased()
            return Input(kind: .key, name: Held.modifier[n] ?? n, pid: pid)
        }
        static func button(_ name: String, with mods: [String] = []) -> Input {
            Input(kind: .button, name: name.lowercased(), pid: nil, with: mods.map { Held.modifier[$0.lowercased()] ?? $0 })
        }
    }

    /// One name for each modifier, so "option" and "alt" are the same key.
    static let modifier: [String: String] = [
        "cmd": "cmd", "command": "cmd", "shift": "shift", "alt": "alt", "opt": "alt", "option": "alt",
        "ctrl": "ctrl", "control": "ctrl", "fn": "fn",
    ]

    /// The longest anything stays down with no new held command.
    static let maxSeconds: TimeInterval = 15
    /// The fastest the pointer is steered, in points a second.
    static let maxSpeed = 4000.0
    /// How often the front app is looked at while something is held.
    static let frontEvery: TimeInterval = 0.05

    /// Presses or lets go of one input, with the modifiers held beside it.
    /// `at` is where a button goes down or up; nil is where the pointer is.
    typealias Post = (_ input: Input, _ down: Bool, _ mods: [String], _ at: CGPoint?) -> Void
    /// Moves the pointer: to a point, or by dx,dy from where it is.
    typealias Move = (_ to: CGPoint?, _ dx: Double, _ dy: Double, _ button: String?, _ mods: [String]) -> Void

    private let post: Post
    private let move: Move
    private let front: () -> pid_t?
    private let now: () -> TimeInterval
    private let lock = NSRecursiveLock()
    private var inputs: [Input] = []
    private var velocity = (dx: 0.0, dy: 0.0)
    private var rest = (dx: 0.0, dy: 0.0)
    private var ticked: TimeInterval = 0
    private var looked: TimeInterval = 0
    private var until: TimeInterval = 0
    private var home: pid_t?
    private var stopCount = 0
    private var closed = false

    init(post: @escaping Post, move: @escaping Move, front: @escaping () -> pid_t?, now: @escaping () -> TimeInterval) {
        self.post = post; self.move = move; self.front = front; self.now = now
    }

    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    private var steering: Bool { velocity.dx != 0 || velocity.dy != 0 }
    private var mods: [String] { mods(with: []) }
    /// The modifiers of an event: the held keys, the buttons' own, and `extra`.
    private func mods(with extra: [String]) -> [String] {
        var all = inputs.filter { $0.kind == .key && Held.modifier[$0.name] != nil }.map(\.name)
        for m in inputs.flatMap(\.with) + extra where !all.contains(m) { all.append(m) }
        return all
    }
    private var button: String? { inputs.last { $0.kind == .button }?.name }

    /// Whether anything is down or moving.
    var active: Bool { locked { !inputs.isEmpty || steering } }
    var names: [String] { locked { inputs.map(\.name) } }
    /// How many times everything was let go. A command read before a stop
    /// and run after it carries an old count, and is refused.
    var stops: Int { locked { stopCount } }

    /// Each accepted command starts the time limit again; the first one
    /// also remembers which app this is for.
    private func began(_ asOf: Int) -> Bool {
        guard asOf == stopCount, !closed else { return false }
        let t = now()
        if inputs.isEmpty && !steering { home = front(); looked = t }
        until = t + Held.maxSeconds
        return true
    }

    /// Put these down, beside what is already down. False: a stop came first.
    func down(_ new: [Input], at: CGPoint? = nil, asOf: Int) -> Bool {
        locked {
            guard began(asOf) else { return false }
            for i in new where !inputs.contains(i) {
                // On the list first, so a release never misses it.
                inputs.append(i)
                post(i, true, mods, at)
            }
            return true
        }
    }

    /// Let these go; the rest stay down. One that is not on the list is let
    /// go too: an earlier helper may have left it down.
    func up(_ old: [Input], at: CGPoint? = nil) {
        locked {
            for i in old.reversed() {
                let was = inputs.first { $0 == i } ?? i
                inputs.removeAll { $0 == i }
                post(was, false, mods(with: was.with), at)
            }
        }
    }

    /// Keep the pointer moving at dx,dy points a second until the next
    /// steer or stop; 0,0 stops the movement and keeps the keys down.
    func steer(dx: Double, dy: Double, asOf: Int) -> Bool {
        locked {
            guard began(asOf) else { return false }
            if !steering { ticked = now(); rest = (0, 0) }
            let speed = (dx * dx + dy * dy).squareRoot()
            let k = speed > Held.maxSpeed ? Held.maxSpeed / speed : 1
            velocity = (dx * k, dy * k)
            return true
        }
    }

    /// One step of a move to a point. False once a stop came.
    func step(to: CGPoint, from: CGPoint, with extra: [String] = [], asOf: Int) -> Bool {
        locked {
            guard asOf == stopCount else { return false }
            if !inputs.isEmpty { until = now() + Held.maxSeconds }
            move(to, Double(to.x - from.x), Double(to.y - from.y), button, mods(with: extra))
            return true
        }
    }

    /// Called every few milliseconds while something is held. When it let go
    /// of everything, why.
    @discardableResult
    func tick() -> String? {
        locked {
            guard !inputs.isEmpty || steering else { return nil }
            let t = now()
            if t >= until { releaseAll(); return "the time limit" }
            if t - looked >= Held.frontEvery {
                looked = t
                // Another app came forward, maybe a private one: what is
                // held was meant for the app it started in.
                if front() != home { releaseAll(); return "another app came to the front" }
            }
            guard steering else { return nil }
            // By the clock, so a late tick does not slow the turn.
            let dt = min(0.1, t - ticked)
            ticked = t
            let x = velocity.dx * dt + rest.dx, y = velocity.dy * dt + rest.dy
            let dx = x.rounded(.towardZero), dy = y.rounded(.towardZero)
            rest = (x - dx, y - dy)
            if dx != 0 || dy != 0 { move(nil, dx, dy, button, mods) }
            return nil
        }
    }

    /// Let go for good: the process is leaving, nothing goes down again.
    func close() { locked { closed = true; releaseAll() } }

    /// Stop: the movement ends and every key and button comes up, last down
    /// first. Safe to call at any time, any number of times. `also` is what
    /// the caller believes is down, for a helper that took over from one
    /// that died.
    @discardableResult
    func releaseAll(also: [Input] = []) -> [String] {
        locked {
            stopCount += 1
            velocity = (0, 0)
            rest = (0, 0)
            let all = also.filter { !inputs.contains($0) } + inputs
            inputs = all
            for i in all.reversed() {
                inputs.removeAll { $0 == i }
                post(i, false, mods(with: i.with), nil)
            }
            return all.map(\.name)
        }
    }
}
