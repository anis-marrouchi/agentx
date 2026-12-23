import AppKit

/// The `held` verb of the resident helper (#3718): `Held` with real keys, a
/// real mouse and a clock. Only `serve` has it. A one-shot process would be
/// gone before it could let go again.
enum HeldInput {

    static let held = Held(
        post: { input, down, mods, at in
            switch input.kind {
            case .key: Typer.heldKey(input.name, code: input.code, down: down, mods: mods, pid: input.pid)
            case .button: Typer.heldButton(input.name, down: down, at: at, mods: mods)
            }
            // A game that looks once a frame must see each press; letting go
            // never waits.
            if down { Burst.wait(0.012) }
        },
        move: { to, dx, dy, button, mods in Typer.heldMove(to: to, dx: dx, dy: dy, button: button, mods: mods) },
        front: { NSWorkspace.shared.frontmostApplication?.processIdentifier },
        now: Press.clock)

    /// Let go without being asked: `serve` tells the daemon.
    static var onLetGo: (String) -> Void = { _ in }

    private static let ticks = DispatchQueue(label: "tn.acme.agentx.held", qos: .userInteractive)
    private static var timer: DispatchSourceTimer?

    /// The clock runs only while something is held.
    private static func run() {
        ticks.async {
            guard timer == nil, held.active else { return }
            let t = DispatchSource.makeTimerSource(flags: .strict, queue: ticks)
            t.schedule(deadline: .now(), repeating: 0.008, leeway: .nanoseconds(0))
            t.setEventHandler {
                if let why = held.tick() { onLetGo(why) }
                if !held.active { timer?.cancel(); timer = nil }
            }
            timer = t
            t.resume()
        }
    }

    private static func inputs(_ a: Argv, pid: pid_t? = nil) throws -> [Held.Input] {
        let keys = (a.flag("keys") ?? "").split(separator: "+").map(String.init)
        for k in keys where Typer.code(k) == nil { throw Refusal(message: "key \"\(k)\" cannot be held down") }
        let button = a.flag("button")
        if let b = button, Typer.button(b) == nil {
            throw Refusal(message: "held --button is \(Typer.buttonNames.joined(separator: ", "))")
        }
        return keys.map { .key($0, pid: pid) } + (button.map { [.button($0, with: mods(a))] } ?? [])
    }

    /// A letter held beside cmd, ctrl or alt is a shortcut, so it goes by the
    /// layout (#3752): cmd+a must not go down as cmd+q. Found here, before
    /// the lock of `Held`: reading the layout waits for the main thread,
    /// which takes that lock when it leaves.
    private static func placed(_ new: [Held.Input]) throws -> [Held.Input] {
        let flags = Typer.flags(from: held.names + new.map(\.name))
        guard !flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]) else { return new }
        return try new.map { input in
            guard input.kind == .key else { return input }
            guard let key = Typer.key(input.name, mods: flags) else {
                throw Refusal(message: "key \"\(input.name)\" is not on this keyboard layout")
            }
            var input = input
            input.code = key.code
            return input
        }
    }

    /// --mod: modifiers that mark the mouse events, without a key down.
    private static func mods(_ a: Argv) -> [String] {
        (a.flag("mod") ?? "").split(separator: "+").map { Held.modifier[$0.lowercased()] ?? String($0) }
    }

    /// Stop is answered at once by the reader, ahead of whatever is running.
    static func isStop(_ a: Argv) -> Bool { a.list.first == "held" && a.flag("do") == "stop" }

    /// --keys and --button: what the caller believes is down.
    static func stop(_ a: Argv) -> [String: Any] {
        ["ok": true, "released": held.releaseAll(also: (try? inputs(a)) ?? [])]
    }

    /// `asOf` is `held.stops` when the command was read: one that waited
    /// behind a stop does nothing.
    static func act(_ a: Argv, asOf: Int) throws -> [String: Any] {
        let at = Double(a.flag("x") ?? "").flatMap { x in Double(a.flag("y") ?? "").map { CGPoint(x: x, y: $0) } }
        let went: Bool
        switch a.flag("do") ?? "" {
        case "down":
            let names = try inputs(a)
            guard !names.isEmpty else { throw Refusal(message: "held --do down needs --keys or --button") }
            if !a.has("force"), names.contains(where: { $0.kind == .key && ["return", "enter"].contains($0.name) }),
               let f = Focus.current(), f.publishRisk {
                throw Refusal(message: "refusing to hold return: focus looks like a compose or send field (\(f.role) \"\(f.label)\")")
            }
            let pid = names.contains { $0.kind == .key } ? Target.forKeys().pid : nil
            went = held.down(try placed(try inputs(a, pid: pid)), at: at, asOf: asOf)
        case "up":
            held.up(try inputs(a), at: at)
            went = true
        case "steer":
            guard let dx = Double(a.flag("dx") ?? ""), let dy = Double(a.flag("dy") ?? ""), dx.isFinite, dy.isFinite else {
                throw Refusal(message: "held --do steer needs --dx --dy, in points a second")
            }
            went = held.steer(dx: dx, dy: dy, asOf: asOf)
        case "move":
            guard let to = at else { throw Refusal(message: "held --do move needs --x --y") }
            went = move(to: to, with: mods(a), asOf: asOf)
        default: throw Refusal(message: "held --do is down, up, move, steer or stop")
        }
        run()
        guard went else { throw Refusal(message: "stopped: everything held was let go") }
        return ["ok": true, "held": held.names]
    }

    /// In steps, so the app sees a line rather than a jump; a stop ends it
    /// at the step it is on.
    private static func move(to: CGPoint, with mods: [String], asOf: Int) -> Bool {
        let start = CGEvent(source: nil)?.location ?? to
        let steps = max(1, min(60, Int(hypot(to.x - start.x, to.y - start.y) / 4)))
        var from = start
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            let p = CGPoint(x: start.x + (to.x - start.x) * t, y: start.y + (to.y - start.y) * t)
            guard held.step(to: p, from: from, with: mods, asOf: asOf) else { return false }
            from = p
            Burst.wait(0.008)
        }
        return true
    }

    /// Let go of everything, then leave. Every way out of `serve` ends here.
    static func leave() -> Never {
        held.close()
        exit(0)
    }

    private static var signals: [DispatchSourceSignal] = []

    /// Being told to quit lets go first. A closed pipe is an error to the
    /// writer, not the end of the process with a key down.
    static func leaveOnSignals() {
        signal(SIGPIPE, SIG_IGN)
        for s in [SIGTERM, SIGINT, SIGHUP] {
            signal(s, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: s, queue: .global(qos: .userInteractive))
            source.setEventHandler { leave() }
            source.resume()
            signals.append(source)
        }
    }
}
