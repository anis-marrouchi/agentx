import AppKit

/// The arguments of one helper call: the command line, or one line sent to
/// the resident helper (`serve`, #3626).
struct Argv {
    let list: [String]
    func flag(_ name: String) -> String? {
        guard let i = list.firstIndex(of: "--\(name)"), i + 1 < list.count else { return nil }
        return list[i + 1]
    }
    func has(_ name: String) -> Bool { list.contains("--\(name)") }
}

/// Why a verb did not act, said back as {"ok":false,"error":…}.
struct Refusal: Error { let message: String }

/// key, click and point, shared by the one-shot CLI and the resident helper
/// (#3626). A one-shot run keeps its chip up and closes it before exiting;
/// the resident helper hands every drawing to the main thread and answers
/// at once, so a key costs what the key costs.
enum Press {

    static let clock = { ProcessInfo.processInfo.systemUptime }

    /// Wait at most `settle` for `sample` to differ from `first`; true at
    /// the first change (#3626: no fixed wait when the window answers at
    /// once), false when nothing moved in the whole time, nil when it could
    /// not be watched.
    static func watch(settle: Double, first: [UInt8]?, sample: () -> [UInt8]?) -> Bool? {
        guard let a = first else { Burst.wait(settle); return nil }
        let end = clock() + settle
        // A sample takes ~20 ms itself, so the next starts almost at once:
        // an app that reacted on key down is seen on the first one.
        while true {
            guard let b = sample() else { return nil }
            if Burst.moved(a, b) { return true }
            guard clock() < end else { return false }
            Burst.wait(min(0.004, end - clock()))
        }
    }

    /// The key or click chip. One-shot: up now, closed by the returned
    /// call. Resident: drawn on the main thread, gone by itself, and hidden
    /// from screen capture so the effect check never sees it.
    static func chip(_ text: String, resident: Bool) -> (Double) -> Void {
        guard resident else {
            let c = Pointer.chip(text)
            return { c?.close(after: $0) }
        }
        DispatchQueue.main.async {
            guard let c = Pointer.chip(text, hidden: true) else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { c.panel.orderOut(nil) }
        }
        return { _ in }
    }

    static func key(_ a: Argv, resident: Bool = false) throws -> [String: Any] {
        guard let name = a.flag("name") else { throw Refusal(message: "key needs --name (return, tab, escape, a…z, 0…9)") }
        // Return is the commit key. Pressing it into a composer publishes.
        if !a.has("force"), ["return", "enter"].contains(name.lowercased()),
           let f = Focus.current(), f.publishRisk {
            throw Refusal(message: "refusing to press \(name): focus looks like a compose or send field (\(f.role) \"\(f.label)\")")
        }
        let mods = (a.flag("mod") ?? "").split(separator: "+").map(String.init)
        // A lone letter or digit is typing, so it is dotted like typing.
        let key = name.count == 1 && mods.isEmpty ? Focus.shown(name) : name.prefix(1).uppercased() + name.dropFirst()
        let close = a.has("quiet") ? { _ in } : chip((mods.map { $0.prefix(1).uppercased() + $0.dropFirst() } + [key]).joined(separator: " + "), resident: resident)
        // --step down|up (#3457): the key goes down and stays, or comes up.
        if let step = a.flag("step") {
            guard step == "down" || step == "up" else { throw Refusal(message: "key --step is down or up") }
            close(0.35)
            guard Typer.step(name, modifiers: mods, down: step == "down", pid: Target.forKeys().pid) else {
                throw Refusal(message: "key \"\(name)\" cannot be held down")
            }
            return ["ok": true, "pressed": true]
        }
        // --check (#3612): the window is compared before and after, as a
        // burst does, so a key that moved nothing says so.
        guard a.has("check") else {
            guard Typer.press(name, modifiers: mods) else { throw Refusal(message: "unknown key \"\(name)\"") }
            close(0.35)
            return ["ok": true, "pressed": true]
        }
        guard Typer.known(name) else { throw Refusal(message: "unknown key \"\(name)\"") }
        let (pid, window) = Target.forKeys()
        let sample = { window.flatMap { Vision.quickGrid($0) } }
        let first = sample()
        _ = Typer.press(name, modifiers: mods, hold: 0.025, pid: pid)
        close(0.35)
        let changed = watch(settle: Double(a.flag("settle") ?? "") ?? 0.15, first: first, sample: sample)
        return ["ok": true, "pressed": true, "changed": changed as Any]
    }

    static func point(_ a: Argv, resident: Bool = false) throws -> [String: Any] {
        // --dx/--dy move the pointer from where it is, in screen points.
        if a.flag("dx") != nil || a.flag("dy") != nil {
            Pointer.nudge(dx: Double(a.flag("dx") ?? "") ?? 0, dy: Double(a.flag("dy") ?? "") ?? 0)
            return ["ok": true, "pointed": true]
        }
        guard let x = Double(a.flag("x") ?? ""), let y = Double(a.flag("y") ?? ""),
              let w = Double(a.flag("w") ?? ""), let h = Double(a.flag("h") ?? "") else {
            throw Refusal(message: "point needs --x --y --w --h")
        }
        let label = a.flag("label") ?? ""
        // Hold long enough to be seen, short enough not to be an
        // obstruction. 0 is useful for scripted sequences where the next
        // point follows immediately.
        let hold = Double(a.flag("hold") ?? "") ?? 2.5
        // Skip the human-speed move when something is stepping through
        // many targets and the motion would just be slow.
        let instant = a.has("instant")
        if resident {
            // The pointer moves here; its ring is drawn beside, not waited for.
            Pointer.move(x: x, y: y, width: w, height: h, instant: instant)
            DispatchQueue.main.async { Pointer.ring(CGRect(x: x, y: y, width: w, height: h), label: label, holdSeconds: hold) }
        } else {
            Pointer.point(x: x, y: y, width: w, height: h, label: label, holdSeconds: hold, instant: instant)
        }
        // --hover: tell the app under the pointer that it arrived.
        if a.has("hover") { Pointer.nudge(dx: 0, dy: 0) }
        return ["ok": true, "pointed": true]
    }

    /// Refuses when the thing at `p` is not the one meant: something covers it.
    static func guardClick(_ hit: Vision.HitResult, expected: String?, at p: CGPoint) throws {
        guard let expected, !expected.isEmpty else { return }
        let role = hit.subrole.isEmpty ? hit.role : "\(hit.role) \(hit.subrole)"
        if !ClickGuard.allows(expected: expected, role: role, label: hit.label,
                              ancestors: hit.ancestors,
                              windowShows: { Vision.windowShows(expected, at: p) }) {
            throw Refusal(message: "refusing to click: \(hit.app) shows \(role) \"\(hit.label)\" at the cursor, not \"\(expected)\" — something is covering it")
        }
    }

    /// A patch around a click and the window it is in, taken before it, so
    /// the caller can be told whether anything actually happened, rather than
    /// inferring it from a successful call. The whole window too: a "Play
    /// Again" that restarts nothing leaves both the same (Skydive 2048 run,
    /// 12-17).
    struct ClickWatch {
        private let resident: Bool
        private let window: CGRect?
        private let patch: CGRect
        private var windowBefore: CGImage?
        private var patchBefore: CGImage?

        init(at p: CGPoint?, window: CGRect?, resident: Bool) {
            self.resident = resident
            self.window = window
            patch = p.map { CGRect(x: $0.x.rounded() - 90, y: $0.y.rounded() - 60, width: 180, height: 120) } ?? .zero
            if resident {
                // Warm, one capture covers both and each is cut from it: a
                // second capture straight after the first can stall for half a
                // second (#3626 bench).
                let region = [p == nil ? nil : patch, window].compactMap { $0 }.reduce(CGRect.null) { $0.union($1) }
                if !region.isNull, let shot = Vision.snapshot(region, nominal: true) {
                    if p != nil { patchBefore = Vision.crop(shot, of: region, to: patch) }
                    if let w = window { windowBefore = Vision.crop(shot, of: region, to: w) }
                }
            } else {
                if p != nil { patchBefore = Vision.snapshot(patch) }
                windowBefore = window.flatMap { Vision.snapshot($0) }
            }
        }

        /// A UI needs a frame or two to react; the patch is watched for that
        /// long and the answer comes at its first change (#3626).
        func changed(settle: Double) -> Bool? {
            var changed: Bool?
            if patchBefore != nil {
                let end = clock() + settle
                // One frame for the app to draw, then the patch until it
                // changes. Warm, the first look goes at once: most apps answer
                // the press on mouse down, so it is often already drawn.
                if !resident { Burst.wait(min(0.016, settle)) }
                while true {
                    // A button state, a menu opening or a word selected; not a
                    // blinking caret (see clickChanged).
                    guard let now = Vision.clickChanged(patch, patchBefore, nominal: resident) else { break }
                    changed = now
                    if changed == true || clock() >= end { break }
                    Burst.wait(min(0.008, end - clock()))
                }
            } else {
                Burst.wait(settle)
            }
            if changed != true, let w = window, let d = Vision.clickChanged(w, windowBefore, nominal: resident, mean: 0.004) {
                changed = d
            }
            return changed
        }
    }

    static func click(_ a: Argv, resident: Bool = false) throws -> [String: Any] {
        // Clicks where the cursor already is, so a caller must point first.
        // Deliberately not folded into `point`: locating something should
        // never be the same act as pressing it.
        //
        // Before pressing, LOOK. The accessibility tree reports what exists,
        // not what is visible, so a control can be reported exactly where an
        // overlay is covering it — this tool's own HUD did precisely that.
        // The hit test resolves through the window server and sees what a
        // click would really land on.
        if !a.has("force"), let p = CGEvent(source: nil)?.location, let hit = Vision.hitTest(x: p.x, y: p.y) {
            try guardClick(hit, expected: a.flag("expect"), at: p)
        }
        let clickButton = a.flag("button") ?? "left"
        guard Typer.button(clickButton) != nil else { throw Refusal(message: "click --button is \(Typer.buttonNames.joined(separator: ", "))") }
        // Visual first: a press people can see leads the reaction slightly,
        // the way a real one does. The resident helper draws it beside.
        if !a.has("quiet") {
            if resident { DispatchQueue.main.async { Pointer.clickFlourish(wait: false) } } else { Pointer.clickFlourish() }
        }

        let watch = ClickWatch(at: CGEvent(source: nil)?.location, window: OCR.focusedWindowFrame(), resident: resident)

        Typer.click(button: clickButton,
                    clicks: Int(a.flag("clicks") ?? "1") ?? 1,
                    modifiers: (a.flag("mod") ?? "").split(separator: "+").map(String.init),
                    quick: resident)

        let changed = watch.changed(settle: Double(a.flag("settle") ?? "") ?? 0.45)
        return ["ok": true, "clicked": true, "changed": changed as Any]
    }

    /// A plain click through Accessibility, at --x --y (#3504): the real
    /// pointer stays where the person left it, and the control's window
    /// need not be in front. Refuses when nothing there takes a press, or it
    /// is not --expect, so the caller clicks with the pointer instead.
    static func press(_ a: Argv, resident: Bool = false) throws -> [String: Any] {
        guard let x = Double(a.flag("x") ?? ""), let y = Double(a.flag("y") ?? "") else { throw Refusal(message: "press needs --x --y") }
        let expect = a.flag("expect")
        guard let hit = Vision.pressable(x: x, y: y, expect: expect) else {
            throw Refusal(message: "no Accessibility press at \(Int(x)),\(Int(y))\(expect.map { " for \"\($0)\"" } ?? "")")
        }
        let window = hit.window ?? OCR.focusedWindowFrame()
        let before = window.flatMap { Vision.snapshot($0, nominal: resident) }
        let err = AXUIElementPerformAction(hit.element, kAXPressAction as CFString)
        guard err == .success else { throw Refusal(message: "the Accessibility press on \(hit.role) \"\(hit.label)\" failed (\(err.rawValue))") }
        // Watched as a click is: the answer comes at the first change.
        let settle = Double(a.flag("settle") ?? "") ?? 0.45
        let end = clock() + settle
        var changed: Bool?
        while let w = window, before != nil, let d = Vision.difference(w, before, nominal: resident) {
            changed = d > 0.004
            if changed == true || clock() >= end { break }
            Burst.wait(min(0.016, end - clock()))
        }
        if changed == nil { Burst.wait(settle) }
        return ["ok": true, "clicked": true, "via": "ax", "role": hit.role, "label": hit.label, "changed": changed as Any]
    }

    /// The keys of a burst, for `keys` and `bgkeys`. `pid`: the app they are
    /// posted to, nil for whatever has focus. `focusOf`: the app whose focus
    /// Return is checked against, nil for the front app.
    static func burst(_ a: Argv, pid: pid_t?, focusOf: pid_t? = nil, sample: () -> [UInt8]?) throws -> [String: Any] {
        guard let list = a.flag("names"), !list.isEmpty else { throw Refusal(message: "keys needs --names, like up,left,down") }
        let steps = list.split(separator: ",").map { s -> (name: String, mods: [String]) in
            var parts = s.split(separator: "+").map(String.init)
            let name = parts.popLast() ?? ""
            // A comma parts the list, so that key goes by name.
            return (name == "comma" ? "," : name, parts)
        }
        if let bad = steps.first(where: { !Typer.known($0.name) }) { throw Refusal(message: "unknown key \"\(bad.name)\"") }
        if !a.has("force"), steps.contains(where: { ["return", "enter"].contains($0.name.lowercased()) }),
           let f = Focus.current(pid: focusOf), f.publishRisk {
            throw Refusal(message: "refusing to press return: focus looks like a compose or send field (\(f.role) \"\(f.label)\")")
        }
        let delay = max(0.02, min(1.0, (Double(a.flag("delay") ?? "") ?? 60) / 1000))
        // 30 s at the shortest delay (20 ms).
        let cap = min(Int(a.flag("max") ?? "") ?? 1500, 1500)
        let first = sample()
        // After the picture: a slow one would use up the time, and no key be pressed.
        let until = Double(a.flag("for") ?? "").map { clock() + min($0, 30) }
        var last = first, sampled = clock()
        var stall = Burst.Stall(quiet: Burst.quiet(keys: steps.count, delay: delay), start: clock())
        var pressed = 0, stalled = false
        var next = clock()
        burst: repeat {
            for s in steps {
                if pressed >= cap { break burst }
                if let u = until, clock() >= u { break burst }
                Burst.wait(next - clock())
                // Each key starts `delay` after the one before; a slow sample
                // never makes the next keys rush to catch up.
                next = max(next + delay, clock())
                _ = Typer.press(s.name, modifiers: s.mods, hold: min(0.025, delay / 3), pid: pid)
                pressed += 1
                // A timed burst looks at the window a few times a second.
                if until != nil, clock() - sampled >= 0.25, let now = sample() {
                    let moved = last.map { Burst.moved($0, now) } ?? true
                    last = now; sampled = clock()
                    if stall.sample(moved: moved, at: sampled) { stalled = true; break burst }
                }
            }
        } while until != nil
        Burst.wait(Double(a.flag("settle") ?? "") ?? 0.15)
        var changed: Bool?
        if let before = first, let after = sample() { changed = Burst.moved(before, after) }
        return ["ok": true, "pressed": pressed, "stopped": stalled, "changed": changed as Any]
    }

    /// The accessibility tree, as `read` prints it (#3635).
    static func read(_ a: Argv) throws -> [String: Any] {
        guard AXTree.trusted() else {
            throw Refusal(message: "accessibility permission not granted — System Settings › Privacy & Security › Accessibility, then add this binary")
        }
        // --find: the words to box inside longer texts (#3475).
        let snap = AXTree.snapshot(maxElements: Int(a.flag("max") ?? "400") ?? 400, find: a.flag("find"))
        guard let data = try? JSONEncoder().encode(snap),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw Refusal(message: "failed to encode tree")
        }
        return obj
    }

    static func scroll(_ a: Argv, resident: Bool = false) throws -> [String: Any] {
        let dx = Int32(a.flag("dx") ?? "0") ?? 0, dy = Int32(a.flag("dy") ?? "0") ?? 0
        // Negative is down and right, as the wheel reports it.
        let way = abs(dy) >= abs(dx) ? (dy < 0 ? "down" : "up") : (dx < 0 ? "right" : "left")
        let close = a.has("quiet") ? { _ in } : chip("Scrolling \(way)", resident: resident)
        Typer.scroll(dx: dx, dy: dy, steps: Int(a.flag("steps") ?? "10") ?? 10)
        close(0.35)
        return ["ok": true, "scrolled": true]
    }

    /// The wheel of a `glide` still turning after its answer.
    private static let gliding = DispatchGroup()

    /// The voice's scroll of the front window (#3633), in one call: the
    /// pointer to its middle (--lower: lower in the same column), then the
    /// wheel. Answers when the window first moves, not when the glide ends,
    /// and says `changed` false when nothing moved within --settle. Only
    /// that window is watched, so the orb moving on top of it is no scroll.
    static func glide(_ a: Argv) throws -> [String: Any] {
        let dx = Int32(a.flag("dx") ?? "0") ?? 0, dy = Int32(a.flag("dy") ?? "0") ?? 0
        guard let win = Target.resolve(), let element = win.window, let frame = Target.frame(element) else {
            throw Refusal(message: "no window in front to scroll")
        }
        let id = Target.number(pid: win.app.processIdentifier, frame: frame)
        Pointer.move(x: frame.minX, y: frame.minY, width: frame.width,
                     height: a.has("lower") ? frame.height * 1.5 : frame.height, instant: true)
        let sample = { Vision.quickGrid(frame, window: id) }
        let first = sample()
        DispatchQueue.global(qos: .userInteractive).async(group: gliding) { Typer.scroll(dx: dx, dy: dy) }
        // No Screen Recording: scrolled, and not known whether it moved.
        guard first != nil else { return ["ok": true, "scrolled": true, "changed": NSNull()] }
        let changed = watch(settle: Double(a.flag("settle") ?? "") ?? 1.2, first: first, sample: sample)
        return ["ok": true, "scrolled": true, "changed": changed as Any]
    }

    /// The app in front, and with --skip the app of the first window that
    /// is not that one's (the app behind AgentX's orb, #3476), along with
    /// the front window's title for voice hand-over context (#3779).
    static func front(_ a: Argv) throws -> [String: Any] {
        guard let app = NSWorkspace.shared.frontmostApplication?.localizedName else { throw Refusal(message: "no app in front") }
        var reply: [String: Any] = ["ok": true, "app": app]
        let wins = Target.onScreen()
        if let top = wins.first(where: { $0.layer == 0 && $0.owner == app && $0.bounds.width >= 100 && $0.bounds.height >= 100 }),
           let title = top.title, !title.isEmpty {
            reply["title"] = title
        }
        if let skip = a.flag("skip") {
            let behind = wins.first { $0.layer == 0 && !$0.owner.isEmpty && $0.owner != skip && $0.bounds.width >= 100 && $0.bounds.height >= 100 }
            reply["behind"] = behind?.owner ?? ""
            if let title = behind?.title, !title.isEmpty { reply["behindTitle"] = title }
        }
        return reply
    }

    /// The resident helper (#3626): one process for every key, click and
    /// point. A line in, {"id", "argv"}; a line out, the verb's own answer
    /// with the same id. Started fresh, a helper spends ~0.8 s per checked
    /// key on its first chip and fixed waits; warm, the press is the cost.
    /// Leaves when stdin closes, its parent goes, or after `idle` seconds,
    /// and lets go of everything held first (#3718).
    static func serve(parent: pid_t?, idle: TimeInterval) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        HeldInput.leaveOnSignals()
        var last = Date()
        let out = FileHandle.standardOutput
        let write = DispatchQueue(label: "tn.acme.agentx.serve.out")
        func say(_ line: [String: Any]) {
            let d = (try? JSONSerialization.data(withJSONObject: line)) ?? Data()
            write.sync { try? out.write(contentsOf: d + Data([0x0A])) }
        }
        func answer(_ reply: [String: Any], _ id: Any) {
            var reply = reply
            reply["id"] = id
            say(reply)
        }
        HeldInput.onLetGo = { say(["event": "released", "why": $0]) }
        // Verbs run here, one at a time and in order. The reader stays free,
        // so a stop never waits behind the verb that is running.
        let verbs = DispatchQueue(label: "tn.acme.agentx.serve.verbs", qos: .userInteractive)
        DispatchQueue(label: "tn.acme.agentx.serve.stdin", qos: .userInteractive).async {
            while let line = readLine(strippingNewline: true) {
                guard let data = line.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
                let id = obj["id"] ?? NSNull()
                let argv = Argv(list: (obj["argv"] as? [String]) ?? [])
                DispatchQueue.main.async { last = Date() }
                if HeldInput.isStop(argv) { answer(HeldInput.stop(argv), id); continue }
                let asOf = HeldInput.held.stops
                verbs.async { answer(run(argv, asOf: asOf), id) }
            }
            // The daemon is gone: let go now, finish what was read, leave.
            HeldInput.held.releaseAll()
            verbs.async { HeldInput.leave() }
        }
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
            let orphaned = getppid() == 1 || (parent.map { kill($0, 0) != 0 && errno == ESRCH } ?? false)
            if orphaned || (idle > 0 && Date().timeIntervalSince(last) > idle) { HeldInput.leave() }
        }
        say(["event": "ready"])
        app.run()
    }

    /// One line of `serve`.
    private static func run(_ argv: Argv, asOf: Int) -> [String: Any] {
        // The wheel goes where the pointer is: nothing else acts
        // before the last glide is over (at most ~160 ms).
        if argv.list.first != "front" { gliding.wait() }
        do {
            switch argv.list.first ?? "" {
            case "key": return try key(argv, resident: true)
            case "click": return try click(argv, resident: true)
            case "point": return try point(argv, resident: true)
            case "window": return try Window.run(argv)
            case "read": return try read(argv)
            case "press": return try press(argv, resident: true)
            case "bgclick": return try Background.click(argv, resident: true)
            case "icons": return try Icons.look(argv)
            case "scroll": return try scroll(argv, resident: true)
            case "glide": return try glide(argv)
            case "front": return try front(argv)
            case "held": return try HeldInput.act(argv, asOf: asOf)
            case "ping": return ["ok": true]
            default: throw Refusal(message: "serve answers key, click, press, bgclick, point, window, read, icons, scroll, glide, front and held; run \"\(argv.list.first ?? "")\" on its own")
            }
        } catch {
            // Something went wrong while input is held (#3718): let go. Not
            // for a plain "nothing there" from a verb that only looks.
            if argv.list.first == "held" { HeldInput.held.releaseAll() }
            return ["ok": false, "error": (error as? Refusal)?.message ?? "\(error)"]
        }
    }
}
