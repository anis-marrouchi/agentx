import AppKit

// agentx-mac-helper — the native half of computer use.
//
// Swift owns only what Node cannot reach: the Accessibility API and the
// window server. Everything else — which element to choose, whether the
// operation is allowed, what to do next — stays in agentx, so the
// capability belongs to every agent rather than to one app.
//
// Two verbs in this cut, and deliberately no third:
//
//   read   dump the focused window's accessibility tree as JSON
//   point  move the cursor to an element and highlight it
//
// There is no `click`. The point tier makes a model's choice visible and
// reviewable before anything irreversible happens, which is worth having
// on its own and is the only tier that is safe while the guard is still
// soaking.

func fail(_ message: String, code: Int32 = 1) -> Never {
    let payload = ["ok": false, "error": message] as [String: Any]
    if let d = try? JSONSerialization.data(withJSONObject: payload) {
        FileHandle.standardOutput.write(d)
    }
    exit(code)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let verb = args.first else {
    fail("usage: agentx-mac-helper read | point --x N --y N --w N --h N [--label TEXT] [--hold SECONDS] [--instant] | trusted")
}

func flag(_ name: String) -> String? {
    guard let i = args.firstIndex(of: "--\(name)"), i + 1 < args.count else { return nil }
    return args[i + 1]
}

/// The region a capture or buffer covers: an explicit rect, a named part
/// of a screen, or the focused window.
func captureRegion() -> CGRect {
    let screen = Screens.list().first(where: { $0.index == Int(flag("screen") ?? "") })
        ?? Screens.active()
    if let x = Double(flag("x") ?? ""), let y = Double(flag("y") ?? ""),
       let w = Double(flag("w") ?? ""), let h = Double(flag("h") ?? "") {
        return CGRect(x: x, y: y, width: w, height: h)
    }
    if args.contains("--notifications") {
        // Banners always appear on the primary screen.
        guard let s = Screens.list().first(where: { $0.primary }) else { fail("no screen found") }
        return Screens.notifications(s)
    }
    if args.contains("--menubar") {
        guard let s = screen else { fail("no screen found") }
        return Screens.menuBar(s)
    }
    if args.contains("--screen-full") {
        guard let s = screen else { fail("no screen found") }
        return Screens.rect(s)
    }
    guard let win = OCR.focusedWindowFrame() else {
        fail("no focused window — pass --x/--y/--w/--h, --notifications, --menubar or --screen-full")
    }
    return win
}

switch verb {
case "read":
    guard AXTree.trusted() else {
        fail("accessibility permission not granted — System Settings › Privacy & Security › Accessibility, then add this binary")
    }
    // --find: the words to box inside longer texts (#3475).
    let snap = AXTree.snapshot(maxElements: Int(flag("max") ?? "400") ?? 400, find: flag("find"))
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    guard let data = try? encoder.encode(snap) else { fail("failed to encode tree") }
    FileHandle.standardOutput.write(data)

case "point":
    // --dx/--dy move the pointer from where it is, in screen points.
    if flag("dx") != nil || flag("dy") != nil {
        Pointer.nudge(dx: Double(flag("dx") ?? "") ?? 0, dy: Double(flag("dy") ?? "") ?? 0)
        FileHandle.standardOutput.write(#"{"ok":true,"pointed":true}"#.data(using: .utf8)!)
        break
    }
    guard let x = Double(flag("x") ?? ""), let y = Double(flag("y") ?? ""),
          let w = Double(flag("w") ?? ""), let h = Double(flag("h") ?? "") else {
        fail("point needs --x --y --w --h")
    }
    Pointer.point(x: x, y: y, width: w, height: h,
                  label: flag("label") ?? "",
                  // Hold long enough to be seen, short enough not to be an
                  // obstruction. 0 is useful for scripted sequences where
                  // the next point follows immediately.
                  holdSeconds: Double(flag("hold") ?? "") ?? 2.5,
                  // Skip the human-speed move when something is stepping
                  // through many targets and the motion would just be slow.
                  instant: args.contains("--instant"))
    // --hover: tell the app under the pointer that it arrived.
    if args.contains("--hover") { Pointer.nudge(dx: 0, dy: 0) }
    FileHandle.standardOutput.write(#"{"ok":true,"pointed":true}"#.data(using: .utf8)!)

case "hittest":
    // What is actually on top at this point. The occlusion check.
    guard let x = Double(flag("x") ?? ""), let y = Double(flag("y") ?? "") else {
        fail("hittest needs --x --y")
    }
    var expect: CGRect?
    if let ex = Double(flag("ex") ?? ""), let ey = Double(flag("ey") ?? ""),
       let ew = Double(flag("ew") ?? ""), let eh = Double(flag("eh") ?? "") {
        expect = CGRect(x: ex, y: ey, width: ew, height: eh)
    }
    guard let hit = Vision.hitTest(x: x, y: y, expect: expect) else {
        fail("nothing at (\(Int(x)), \(Int(y)))")
    }
    guard let hd = try? JSONEncoder().encode(hit) else { fail("failed to encode hit") }
    FileHandle.standardOutput.write(hd)

case "ocr":
    // Reads the focused window unless a rect is given. Coordinates come
    // back in the SAME convention as `read`, so a caller can point at an
    // OCR hit without converting anything.
    let region: CGRect
    if let x = Double(flag("x") ?? ""), let y = Double(flag("y") ?? ""),
       let w = Double(flag("w") ?? ""), let h = Double(flag("h") ?? "") {
        region = CGRect(x: x, y: y, width: w, height: h)
    } else if let win = OCR.focusedWindowFrame() {
        region = win
    } else {
        fail("no focused window and no --x/--y/--w/--h given")
    }
    let langs = (flag("lang") ?? "fr-FR,en-US").split(separator: ",").map(String.init)
    let hits = OCR.read(rect: region, languages: langs)
    let payload: [String: Any] = [
        "ok": true,
        "region": ["x": region.minX, "y": region.minY, "w": region.width, "h": region.height],
        "count": hits.count,
        "hits": hits.map { h -> [String: Any] in
            var o: [String: Any] = ["text": h.text, "x": h.x, "y": h.y,
                                    "width": h.width, "height": h.height,
                                    "confidence": h.confidence]
            if let ws = h.words {
                o["words"] = ws.map { ["text": $0.text, "x": $0.x, "y": $0.y,
                                       "width": $0.width, "height": $0.height] }
            }
            return o
        },
    ]
    FileHandle.standardOutput.write(
        (try? JSONSerialization.data(withJSONObject: payload)) ?? Data())

case "capture":
    // Region precedence: an explicit rect, else a named region of a
    // screen, else the focused window. "Whole screen" has to be reachable
    // without the caller knowing the display's size, because the state
    // worth checking — a recording indicator, a capture pill — lives in
    // the menu bar, which belongs to no window at all.
    //
    // --until-changed / --until-stable wait for the right moment instead
    // of taking whatever is there now. With --armed, a line goes to stderr
    // once the baseline is taken, so a caller can start its action only
    // then and never race the thing it wants to see.
    guard let out = flag("out") else { fail("capture needs --out") }
    let region = captureRegion()
    var outcome: Watch.Outcome?
    let untilChanged = args.contains("--until-changed"), untilStable = args.contains("--until-stable")
    if untilChanged || untilStable {
        let sample = { Vision.snapshot(region).flatMap { Vision.grid($0) } }
        let baseline = untilChanged ? sample() : nil
        if untilChanged && baseline == nil { fail("capture failed — check Screen Recording permission") }
        if args.contains("--armed") { FileHandle.standardError.write("armed\n".data(using: .utf8)!) }
        var o = Watch.Options()
        if let v = Double(flag("threshold") ?? "") { o.threshold = v }
        if let v = Double(flag("interval") ?? "") { o.interval = v / 1000 }
        if let v = Double(flag("timeout") ?? "") { o.timeout = v / 1000 }
        if let v = Double(flag("stable-ms") ?? "") { o.stableFor = v / 1000 }
        outcome = Watch.wait(baseline: baseline, untilStable: untilStable, options: o, sample: sample,
                             now: { ProcessInfo.processInfo.systemUptime },
                             sleep: { Thread.sleep(forTimeInterval: $0) })
    }
    guard Vision.capture(region, to: out,
                         maxWidth: Int(flag("max-width") ?? ""),
                         maxPixels: Int(flag("max-pixels") ?? "")) else {
        fail("capture failed — check Screen Recording permission")
    }
    var shot: [String: Any] = [
        "ok": true, "captured": true, "path": out,
        "region": ["x": region.minX, "y": region.minY,
                   "w": region.width, "h": region.height],
    ]
    if let o = outcome {
        shot["changed"] = o.changed
        shot["stable"] = o.stable
        shot["timedOut"] = o.timedOut
        shot["waitedMs"] = Int(o.waited * 1000)
    }
    FileHandle.standardOutput.write(
        (try? JSONSerialization.data(withJSONObject: shot)) ?? Data())

case "grid":
    // The region as --cols x --rows cells of one average colour each: one
    // capture and a downscale, no text reading. Fast enough to run between
    // moves of a game whose board has no readable text (#3476).
    let cols = max(1, min(32, Int(flag("cols") ?? "") ?? 4))
    let rows = max(1, min(32, Int(flag("rows") ?? "") ?? 4))
    let region = captureRegion()
    guard let image = Vision.snapshot(region) else { fail("capture failed — check Screen Recording permission") }
    guard let cells = Vision.colors(image, cols: cols, rows: rows) else { fail("grid failed") }
    let lines = (0..<rows).map { r in
        (0..<cols).map { c -> String in
            let i = (r * cols + c) * 4
            return String(format: "%02x%02x%02x", cells[i], cells[i + 1], cells[i + 2])
        }
    }
    let payload: [String: Any] = [
        "ok": true, "cols": cols, "rows": rows, "cells": lines,
        "region": ["x": region.minX, "y": region.minY, "w": region.width, "h": region.height],
    ]
    FileHandle.standardOutput.write(
        (try? JSONSerialization.data(withJSONObject: payload)) ?? Data())

case "buffer":
    // Long-lived: keeps the last --seconds of a region in memory, sampled
    // --fps times a second, and writes frames out only when asked on
    // stdin ("dump SECONDS DIR"). Ends at EOF, so it never outlives the
    // daemon that started it.
    Buffer.run(region: captureRegion(),
               fps: Double(flag("fps") ?? "") ?? 2,
               seconds: Double(flag("seconds") ?? "") ?? 10,
               maxPixels: Int(flag("max-pixels") ?? "") ?? 300_000,
               threshold: Double(flag("threshold") ?? "") ?? 0.015)

case "stream":
    // Long-lived like buffer, but one ScreenCaptureKit stream of one app's
    // windows (#3458): first line on stdout says it started (or the error),
    // then it answers "dump SECONDS DIR" like buffer. Ends at EOF.
    // --refuse "Notes,Messages,…": apps it never streams, checked on the
    // app the name resolves to, before capture.
    guard let app = flag("app") else { fail("stream needs --app NAME") }
    Stream.run(app: app,
               refuse: PrivateApps.parse(flag("refuse")),
               fps: Double(flag("fps") ?? "") ?? 4,
               seconds: Double(flag("seconds") ?? "") ?? 10,
               maxPixels: Int(flag("max-pixels") ?? "") ?? 300_000,
               threshold: Double(flag("threshold") ?? "") ?? 0.015)

case "camera-hands":
    // Long-lived: opens the Mac camera, keeps ~--seconds of small frames in
    // memory and answers "hands AGO_MS" with the move Apple Vision reads
    // from the frame closest to then (#3458). No picture leaves the process.
    // Ends at EOF.
    Camera.run(fps: Double(flag("fps") ?? "") ?? 10,
               seconds: Double(flag("seconds") ?? "") ?? 1.5,
               maxWidth: Int(flag("max-width") ?? "") ?? 480)

case "screens":
    // Display geometry in top-left coordinates, so a caller can aim at a
    // second monitor without redoing AppKit's origin flip.
    guard let d = try? JSONEncoder().encode(Screens.list()) else { fail("failed to encode screens") }
    FileHandle.standardOutput.write(d)

case "focused":
    // What has keyboard focus right now. The safety check before typing.
    guard let f = Focus.current() else { fail("nothing focused") }
    let enc = JSONEncoder()
    guard let d = try? enc.encode(f) else { fail("failed to encode focus") }
    FileHandle.standardOutput.write(d)

case "type":
    // Typing goes wherever focus is, and cannot tell a search box from a
    // post composer. Refuses by default when focus looks publishable —
    // this exists because a lesson once got one keystroke from posting a
    // search query to a public timeline.
    guard let text = flag("text") else { fail("type needs --text") }
    if !args.contains("--force") {
        guard let f = Focus.current() else {
            fail("refusing to type: nothing has keyboard focus")
        }
        if !f.editable {
            fail("refusing to type: focus is \(f.role) \"\(f.label)\", which does not accept text")
        }
        if f.publishRisk {
            fail("refusing to type: focus looks like a compose or send field (\(f.role) \"\(f.label)\") — pass --force only if publishing is intended")
        }
    }
    let typing = args.contains("--quiet") ? nil : Pointer.chip("Typing \(Focus.shown(text))")
    Typer.type(text, wpm: Double(flag("wpm") ?? "") ?? 260)
    typing?.close()
    FileHandle.standardOutput.write(#"{"ok":true,"typed":true}"#.data(using: .utf8)!)

case "key":
    guard let name = flag("name") else { fail("key needs --name (return, tab, escape, a…z, 0…9)") }
    // Return is the commit key. Pressing it into a composer publishes.
    if !args.contains("--force"), ["return", "enter"].contains(name.lowercased()),
       let f = Focus.current(), f.publishRisk {
        fail("refusing to press \(name): focus looks like a compose or send field (\(f.role) \"\(f.label)\")")
    }
    let mods = (flag("mod") ?? "").split(separator: "+").map(String.init)
    // A lone letter or digit is typing, so it is dotted like typing.
    let key = name.count == 1 && mods.isEmpty ? Focus.shown(name) : name.prefix(1).uppercased() + name.dropFirst()
    let pressing = args.contains("--quiet")
        ? nil : Pointer.chip((mods.map { $0.prefix(1).uppercased() + $0.dropFirst() } + [key]).joined(separator: " + "))
    // --step down|up (#3457): the key goes down and stays, or comes up.
    if let step = flag("step") {
        guard step == "down" || step == "up" else { fail("key --step is down or up") }
        pressing?.close(after: 0.35)
        guard Typer.step(name, modifiers: mods, down: step == "down", pid: Target.forKeys().pid) else {
            fail("key \"\(name)\" cannot be held down")
        }
        FileHandle.standardOutput.write(#"{"ok":true,"pressed":true}"#.data(using: .utf8)!)
        break
    }
    // --check (#3612): the window is compared before and after, as a burst
    // does, so a key that moved nothing says so instead of "pressed".
    guard args.contains("--check") else {
        guard Typer.press(name, modifiers: mods) else { fail("unknown key \"\(name)\"") }
        pressing?.close(after: 0.35)
        FileHandle.standardOutput.write(#"{"ok":true,"pressed":true}"#.data(using: .utf8)!)
        break
    }
    guard Typer.known(name) else { fail("unknown key \"\(name)\"") }
    let (keyPid, keyWindow) = Target.forKeys()
    let keySample = { keyWindow.flatMap { Vision.quickGrid($0) } }
    let keyFirst = keySample()
    _ = Typer.press(name, modifiers: mods, hold: 0.025, pid: keyPid)
    pressing?.close(after: 0.35)
    Burst.wait(Double(flag("settle") ?? "") ?? 0.15)
    var keyChanged: Bool?
    if let a = keyFirst, let b = keySample() { keyChanged = Burst.moved(a, b) }
    let keyOut: [String: Any] = ["ok": true, "pressed": true, "changed": keyChanged as Any]
    FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: keyOut)) ?? Data())

case "keys":
    // A burst of keys in one process (Skydive 2048 run, 12-17): a new
    // helper per key cost ~200 ms each. --names "up,left,cmd+z" in order,
    // --delay ms between presses, --for seconds repeats the list until
    // then. The front window is compared before and after, and a timed
    // burst stops early when the window stayed the same for a second (or
    // one pass of the list, if longer): a dialog swallowing the keys (it
    // once ate 315 of them). See Burst.swift.
    guard let list = flag("names"), !list.isEmpty else { fail("keys needs --names, like up,left,down") }
    let steps = list.split(separator: ",").map { s -> (name: String, mods: [String]) in
        var parts = s.split(separator: "+").map(String.init)
        let name = parts.popLast() ?? ""
        return (name, parts)
    }
    if let bad = steps.first(where: { !Typer.known($0.name) }) { fail("unknown key \"\(bad.name)\"") }
    if !args.contains("--force"), steps.contains(where: { ["return", "enter"].contains($0.name.lowercased()) }),
       let f = Focus.current(), f.publishRisk {
        fail("refusing to press return: focus looks like a compose or send field (\(f.role) \"\(f.label)\")")
    }
    let delay = max(0.02, min(1.0, (Double(flag("delay") ?? "") ?? 60) / 1000))
    let clock = { ProcessInfo.processInfo.systemUptime }
    let until = Double(flag("for") ?? "").map { clock() + min($0, 30) }
    // 30 s at the shortest delay (20 ms).
    let cap = min(Int(flag("max") ?? "") ?? 1500, 1500)
    // Past the orb, if it holds focus: see Target.forKeys.
    let (pid, window) = Target.forKeys()
    let sample = { window.flatMap { Vision.quickGrid($0) } }
    let first = sample()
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
    Burst.wait(Double(flag("settle") ?? "") ?? 0.15)
    var changed: Bool?
    if let a = first, let b = sample() { changed = Burst.moved(a, b) }
    let burstOut: [String: Any] = ["ok": true, "pressed": pressed, "stopped": stalled, "changed": changed as Any]
    FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: burstOut)) ?? Data())

case "click":
    // Clicks where the cursor already is, so a caller must point first.
    // Deliberately not folded into `point`: locating something should
    // never be the same act as pressing it.
    //
    // Before pressing, LOOK. The accessibility tree reports what exists,
    // not what is visible, so a control can be reported exactly where an
    // overlay is covering it — this tool's own HUD did precisely that.
    // The hit test resolves through the window server and sees what a
    // click would really land on.
    if !args.contains("--force"), let p = CGEvent(source: nil)?.location {
        if let hit = Vision.hitTest(x: p.x, y: p.y),
           let expected = flag("expect"), !expected.isEmpty {
            let role = hit.subrole.isEmpty ? hit.role : "\(hit.role) \(hit.subrole)"
            if !ClickGuard.allows(expected: expected, role: role, label: hit.label,
                                  ancestors: hit.ancestors,
                                  windowShows: { Vision.windowShows(expected, at: p) }) {
                fail("refusing to click: \(hit.app) shows \(role) \"\(hit.label)\" at the cursor, not \"\(expected)\" — something is covering it")
            }
        }
    }
    // Visual first: a press people can see leads the reaction slightly,
    // the way a real one does.
    if !args.contains("--quiet") { Pointer.clickFlourish() }

    // Snapshot a patch around the cursor so the caller can be told whether
    // anything actually happened, rather than inferring it from a
    // successful call.
    var beforeShot: CGImage?
    var patch = CGRect.zero
    if let p = CGEvent(source: nil)?.location {
        patch = CGRect(x: p.x - 90, y: p.y - 60, width: 180, height: 120)
        beforeShot = Vision.snapshot(patch)
    }
    // And the whole front window: a "Play Again" that restarts nothing
    // leaves both the same (Skydive 2048 run, 12-17).
    let clickWindow = OCR.focusedWindowFrame()
    let windowBefore = clickWindow.flatMap { Vision.snapshot($0) }

    let clickButton = flag("button") ?? "left"
    guard Typer.button(clickButton) != nil else { fail("click --button is \(Typer.buttonNames.joined(separator: ", "))") }
    Typer.click(button: clickButton,
                clicks: Int(flag("clicks") ?? "1") ?? 1,
                modifiers: (flag("mod") ?? "").split(separator: "+").map(String.init))

    // A UI needs a frame or two to react.
    Thread.sleep(forTimeInterval: Double(flag("settle") ?? "") ?? 0.45)
    var changed: Bool?
    if beforeShot != nil, let diff = Vision.difference(patch, beforeShot) {
        // 1.5% mean absolute difference over a 16x16 grid: enough to catch
        // a button state or a menu opening, high enough to ignore a
        // blinking caret.
        changed = diff > 0.015
    }
    if changed != true, let w = clickWindow, let d = Vision.difference(w, windowBefore) {
        changed = d > 0.004
    }
    let payload: [String: Any] = [
        "ok": true, "clicked": true,
        "changed": changed as Any,
    ]
    FileHandle.standardOutput.write(
        (try? JSONSerialization.data(withJSONObject: payload)) ?? Data())

case "scroll":
    let dx = Int32(flag("dx") ?? "0") ?? 0, dy = Int32(flag("dy") ?? "0") ?? 0
    // Negative is down and right, as the wheel reports it.
    let way = abs(dy) >= abs(dx) ? (dy < 0 ? "down" : "up") : (dx < 0 ? "right" : "left")
    let scrolling = args.contains("--quiet") ? nil : Pointer.chip("Scrolling \(way)")
    Typer.scroll(dx: dx, dy: dy, steps: Int(flag("steps") ?? "10") ?? 10)
    scrolling?.close(after: 0.35)
    FileHandle.standardOutput.write(#"{"ok":true,"scrolled":true}"#.data(using: .utf8)!)

case "drag":
    // --path "x,y;x,y;…": down where the cursor is, through each point, up
    // at the last, so a canvas tool draws the whole stroke (#3603).
    let dragButton = flag("button") ?? "left"
    guard Typer.button(dragButton) != nil else { fail("drag --button is \(Typer.buttonNames.joined(separator: ", "))") }
    if let path = flag("path") {
        let points = path.split(separator: ";").compactMap { pair -> CGPoint? in
            let xy = pair.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            return xy.count == 2 ? CGPoint(x: xy[0], y: xy[1]) : nil
        }
        guard points.count >= 2 else { fail("drag --path needs at least two x,y points, joined with ;") }
        Typer.drag(through: points, modifiers: (flag("mod") ?? "").split(separator: "+").map(String.init), button: dragButton)
        FileHandle.standardOutput.write(#"{"ok":true,"dragged":true}"#.data(using: .utf8)!)
        break
    }
    guard let tx = Double(flag("to-x") ?? ""), let ty = Double(flag("to-y") ?? "") else {
        fail("drag needs --to-x --to-y (press starts wherever the cursor is)")
    }
    Typer.drag(to: CGPoint(x: tx, y: ty),
               durationSeconds: Double(flag("duration") ?? "") ?? 0.6,
               modifiers: (flag("mod") ?? "").split(separator: "+").map(String.init),
               button: dragButton)
    FileHandle.standardOutput.write(#"{"ok":true,"dragged":true}"#.data(using: .utf8)!)

case "mouse":
    // A press in parts (#3457): --do down|move|up at --x --y, with
    // --button left|right|middle|back|forward and --mod. Chili3D's rectangle is
    // click, click; a drag the app paces itself is down, move, up.
    guard let step = flag("do"), ["down", "move", "up"].contains(step),
          let x = Double(flag("x") ?? ""), let y = Double(flag("y") ?? "") else {
        fail("mouse needs --do down|move|up --x --y")
    }
    let button = flag("button") ?? "left"
    guard Typer.button(button) != nil else { fail("mouse --button is \(Typer.buttonNames.joined(separator: ", "))") }
    Typer.mouse(step, at: CGPoint(x: x, y: y), button: button,
                modifiers: (flag("mod") ?? "").split(separator: "+").map(String.init))
    FileHandle.standardOutput.write(#"{"ok":true}"#.data(using: .utf8)!)

case "hold":
    // Press and hold (#3457): --name a key (with --mod), or --button a
    // mouse button where the cursor is, down for --seconds (at most 10).
    let seconds = max(0.05, min(10, Double(flag("seconds") ?? "") ?? 1))
    let mods = (flag("mod") ?? "").split(separator: "+").map(String.init)
    if let name = flag("name") {
        if !args.contains("--force"), ["return", "enter"].contains(name.lowercased()),
           let f = Focus.current(), f.publishRisk {
            fail("refusing to hold \(name): focus looks like a compose or send field (\(f.role) \"\(f.label)\")")
        }
        guard Typer.known(name) else { fail("unknown key \"\(name)\"") }
        // As a key burst (#3410, 2026-12-18): past the orb, and the window
        // compared before and after, so a hold that moved nothing says so.
        let (pid, window) = Target.forKeys()
        let sample = { window.flatMap { Vision.quickGrid($0) } }
        let first = sample()
        let holding = args.contains("--quiet") ? nil : Pointer.chip("Holding " + (mods + [name]).joined(separator: " + "))
        _ = Typer.press(name, modifiers: mods, hold: seconds, pid: pid)
        holding?.close(after: 0.2)
        Burst.wait(Double(flag("settle") ?? "") ?? 0.15)
        var changed: Bool?
        if let a = first, let b = sample() { changed = Burst.moved(a, b) }
        let holdOut: [String: Any] = ["ok": true, "held": true, "changed": changed as Any]
        FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: holdOut)) ?? Data())
    } else {
        let button = flag("button") ?? "left"
        guard Typer.button(button) != nil else { fail("hold needs --name (a key) or --button \(Typer.buttonNames.joined(separator: "|"))") }
        if !args.contains("--quiet") { Pointer.clickFlourish() }
        Typer.hold(button: button, seconds: seconds, modifiers: mods)
        FileHandle.standardOutput.write(#"{"ok":true,"held":true}"#.data(using: .utf8)!)
    }

case "hud":
    // Long-lived: reads update lines on stdin until EOF.
    HUD.run()

case "presence":
    // Long-lived: the agent's own drawn cursor. Never moves the real mouse.
    let name = flag("name") ?? "Agent"
    // `--color` is still sent (the orb uses the agent's colour); the pointer
    // is AgentX blue for every agent.
    Presence.run(name: name, initial: flag("initial") ?? String(name.prefix(1)).uppercased(),
                 parent: flag("parent").flatMap { pid_t($0) },
                 idle: flag("idle").flatMap { TimeInterval($0) } ?? 60,
                 posFile: flag("pos-file"), tagOnly: args.contains("--tag-only"),
                 rest: flag("rest").flatMap { TimeInterval($0) } ?? 0)

case "annotate":
    // Long-lived: marks drawn over the live screen (#3414). Click-through;
    // never moves the mouse or touches the app underneath.
    Annotate.run(parent: flag("parent").flatMap { pid_t($0) },
                 idle: flag("idle").flatMap { TimeInterval($0) } ?? 600)

case "notify":
    // A banner under AgentX Helper's name and icon. Exit 2 means macOS has
    // not allowed it (yet), so the caller can fall back to osascript.
    guard let title = flag("title"), let message = flag("message") else {
        fail("notify needs --title and --message")
    }
    let outcome = Notify.post(title: title, message: message)
    guard outcome == .posted else {
        fail(outcome == .notAllowed
             ? "notifications not allowed — System Settings › Notifications › AgentX Helper"
             : "macOS refused the notification", code: outcome.rawValue)
    }
    FileHandle.standardOutput.write(#"{"ok":true,"notified":true}"#.data(using: .utf8)!)

case "notify-status":
    // Whether macOS lets the helper post banners. Never prompts or posts.
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: Notify.status()))

case "trusted":
    // Accessibility (clicks, typing) and Screen Recording (pictures of the
    // screen). Never prompts; the orb's welcome reads it (#3428, #3512).
    let payload = ["ok": true, "trusted": AXTree.trusted(), "screen": CGPreflightScreenCaptureAccess()] as [String: Any]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: payload))

case "ask-access":
    // Puts AgentX Helper in the System Settings list, with macOS's own
    // prompt, so the person turns a switch on instead of adding it with +.
    // macOS asks once per grant; after that the calls only answer.
    let what = args.dropFirst().first ?? ""
    switch what {
    case "accessibility":
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    case "screen":
        _ = CGRequestScreenCaptureAccess()
    default:
        fail("ask-access needs accessibility or screen")
    }
    let payload = ["ok": true, "trusted": AXTree.trusted(), "screen": CGPreflightScreenCaptureAccess()] as [String: Any]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: payload))

default:
    fail("unknown verb \"\(verb)\" — expected read, screens, point, click, type, key, scroll, drag, ocr, capture, hittest, focused, hud, presence, annotate, buffer, notify, notify-status, trusted or ask-access")
}
