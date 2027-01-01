import Carbon
import CoreGraphics
import Foundation

// Wait-for-change, wait-for-stable and the in-memory ring, on a fake clock:
// no screen, no sleeping.

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
    if !ok { failures += 1; print("FAIL line \(line): \(what)") }
}

/// A region whose sample is `frames[t]` for the current fake time.
final class Scene {
    var t: TimeInterval = 0
    let frame: (TimeInterval) -> [UInt8]
    init(_ frame: @escaping (TimeInterval) -> [UInt8]) { self.frame = frame }
    func wait(baseline: [UInt8]?, stable: Bool, _ o: Watch.Options = Watch.Options()) -> Watch.Outcome {
        Watch.wait(baseline: baseline, untilStable: stable, options: o,
                   sample: { self.frame(self.t) }, now: { self.t }, sleep: { self.t += $0 })
    }
}

let dark = [UInt8](repeating: 0, count: 256)
let light = [UInt8](repeating: 255, count: 256)
let grey = [UInt8](repeating: 128, count: 256)

// Change: a banner appears at 0.3 s.
do {
    let s = Scene { $0 >= 0.3 ? light : dark }
    let r = s.wait(baseline: dark, stable: false)
    check(r.changed && !r.timedOut, "sees the change")
    check(r.waited >= 0.3 && r.waited < 0.45, "returns at the first changed sample, waited \(r.waited)")
}

// Change that never comes: times out, reports it.
do {
    let s = Scene { _ in dark }
    var o = Watch.Options(); o.timeout = 1
    let r = s.wait(baseline: dark, stable: false, o)
    check(!r.changed && r.timedOut, "times out without a change")
    check(r.waited >= 1 && r.waited < 1.2, "stops at the timeout, waited \(r.waited)")
}

// A tiny difference (antialiasing) is not a change.
do {
    var near = dark; near[0] = 200
    let s = Scene { _ in near }
    var o = Watch.Options(); o.timeout = 0.5
    check(s.wait(baseline: dark, stable: false, o).timedOut, "ignores a sub-threshold difference")
}

// Stable: an animation runs until 1.0 s, then holds.
do {
    let s = Scene { t in t < 1.0 ? (Int(t * 10) % 2 == 0 ? dark : light) : grey }
    let r = s.wait(baseline: nil, stable: true)
    check(r.stable && !r.timedOut, "settles")
    check(r.waited >= 1.4 && r.waited < 1.7, "waits for stableFor after the last movement, waited \(r.waited)")
}

// Stable never reached: keeps flickering.
do {
    let s = Scene { t in Int(t * 10) % 2 == 0 ? dark : light }
    var o = Watch.Options(); o.timeout = 2
    let r = s.wait(baseline: nil, stable: true, o)
    check(!r.stable && r.timedOut, "times out while still moving")
}

// Change, then stable: a banner slides in over 0.3 s and holds.
do {
    let s = Scene { t in t < 0.2 ? dark : t < 0.5 ? (Int(t * 10) % 2 == 0 ? grey : light) : light }
    let r = s.wait(baseline: dark, stable: true)
    check(r.changed && r.stable, "change then settle")
    check(r.waited >= 0.9, "captures after the slide-in, not during it, waited \(r.waited)")
}

// Ring: keeps only changes, drops old frames but never the newest.
do {
    var ring = Ring<String>(seconds: 2, capacity: 10, threshold: 0.015)
    check(ring.wants(dark), "wants the first frame")
    ring.add("a", grid: dark, at: 0)
    check(!ring.wants(dark), "skips an unchanged frame")
    check(ring.wants(light), "wants a changed frame")
    ring.add("b", grid: light, at: 1)
    ring.add("c", grid: dark, at: 3.5)
    check(ring.entries.map(\.frame) == ["c"], "drops frames older than the window: \(ring.entries.map(\.frame))")
    ring.prune(now: 60)
    check(ring.entries.map(\.frame) == ["c"], "keeps the newest frame on a still screen")
}

// Ring: capacity, and recent() includes the frame already showing.
do {
    var ring = Ring<Int>(seconds: 100, capacity: 3, threshold: 0.015)
    for i in 0..<5 { ring.add(i, grid: i % 2 == 0 ? dark : light, at: Double(i)) }
    check(ring.entries.map(\.frame) == [2, 3, 4], "caps at capacity: \(ring.entries.map(\.frame))")
    check(ring.recent(within: 1.5, now: 4).map(\.frame) == [2, 3, 4], "recent includes the frame showing at the window start")
    check(ring.recent(within: 10, now: 4).map(\.frame) == [2, 3, 4], "recent is everything when the window is wider")
}

// Changed area (#3458): a small change gives a small picture.
do {
    let side = 16
    let still = [UInt8](repeating: 100, count: side * side)
    var moved = still
    moved[3 * side + 5] = 200   // one cell, row 3, column 5
    moved[4 * side + 6] = 200   // and its neighbour below-right
    let r = Watch.changedArea(still, moved, side: side)
    let cell = 1.0 / Double(side)
    check(r == CGRect(x: 4 * cell, y: 2 * cell, width: 4 * cell, height: 4 * cell),
          "the two cells plus one cell of padding: \(String(describing: r))")
    check(Watch.changedArea(still, still, side: side) == nil, "no change, no area")
    var faint = still
    faint[0] = 110
    check(Watch.changedArea(still, faint, side: side) == nil, "a faint flicker is not a change")
    var corner = still
    corner[side * side - 1] = 0
    check(Watch.changedArea(still, corner, side: side) == CGRect(x: 14 * cell, y: 14 * cell, width: 2 * cell, height: 2 * cell),
          "padding stops at the picture's edge")
    check(Watch.changedArea(still, [1, 2], side: side) == nil, "grids of different sizes are not compared")
}

// Cells moved (#3457): a selected word is a few cells moved a lot, a caret
// a faint one; the mean of either stays under the click threshold.
do {
    let white = [UInt8](repeating: 255, count: 32 * 32)
    var word = white
    for i in 0..<15 { word[500 + i] = 208 }   // selection highlight, 47 levels
    check(Watch.cellsMoved(white, word) == 15, "a selected word moves its cells")
    check(Watch.difference(white, word)! < 0.015, "and hardly moves the mean")
    var caret = white
    caret[500] = 239; caret[532] = 239        // caret blink, 16 levels
    check(Watch.cellsMoved(white, caret) == 0, "a caret blink moves none")
    check(Watch.cellsMoved(white, [1]) == nil, "grids of different sizes are not compared")
}

// Click guard: the hit Chrome gives for a web control (#2984 repro).
do {
    let found = { true }, missing = { false }
    check(ClickGuard.allows(expected: "Show as chart", role: "AXWebArea", label: "AgentX · Hub",
                            ancestors: ["AXGroup ", "AXWindow AgentX · Hub"], windowShows: found),
          "a page-area hit passes when the window has the control at the point")
    check(!ClickGuard.allows(expected: "Show as chart", role: "AXWebArea", label: "AgentX · Hub",
                             ancestors: [], windowShows: missing),
          "a page-area hit fails when no control by that name is at the point")
    check(!ClickGuard.allows(expected: "Show as chart", role: "AXButton", label: "Close",
                             ancestors: ["AXWindow Panel"], windowShows: found),
          "another named control on top is refused without looking in the window")
    check(ClickGuard.allows(expected: "send", role: "AXStaticText", label: "",
                            ancestors: ["AXButton Send"], windowShows: missing),
          "a named ancestor passes")
    check(ClickGuard.allows(expected: "Show as chart", role: "AXGroup", label: "",
                            ancestors: [], windowShows: found),
          "an unnamed layer still checks the window")
    check(ClickGuard.allows(expected: "minimize", role: "AXButton AXMinimizeButton", label: "",
                            ancestors: ["AXWindow AgentX · Hub"], windowShows: missing),
          "an untitled window button passes by its subrole (#3476)")
}

// #3403: the Hub's Settings links sit under a 1-px-tall group in the
// Electron tree (shape read from the live Hub window, 0.437.0).
do {
    final class N {
        let d: String, f: CGRect?, kids: [N]
        init(_ d: String, _ f: CGRect?, _ kids: [N] = []) { self.d = d; self.f = f; self.kids = kids }
    }
    func shows(_ want: String, _ p: CGPoint, _ root: N, budget: Int = 3000) -> Bool {
        ClickGuard.treeShows(want, at: p, root: root, budget: budget,
                             describe: { $0.d }, frame: { $0.f }, children: { $0.kids })
    }
    let link = N("AXLink Actions", CGRect(x: 11, y: 377, width: 258, height: 34),
                 [N("AXStaticText Actions", CGRect(x: 40, y: 385, width: 45, height: 17))])
    let other = N("AXLink Agent", CGRect(x: 11, y: 192, width: 258, height: 34))
    let hub = N("AXWindow Run · Hub", CGRect(x: 0, y: 25, width: 1440, height: 804), [
        N("AXWebArea Run · Hub", CGRect(x: 0, y: 25, width: 1440, height: 804), [
            N("AXGroup ", CGRect(x: 307, y: 25, width: 1132, height: 1), [
                N("AXGroup Settings sections", CGRect(x: 11, y: 131, width: 258, height: 668), [other, link]),
            ]),
        ]),
    ])
    let onActions = CGPoint(x: 140, y: 394)
    check(shows("Actions", onActions, hub), "a link under a container with a bogus frame is found")
    check(ClickGuard.allows(expected: "Actions", role: "AXWebArea", label: "Run · Hub", ancestors: [],
                            windowShows: { shows("Actions", onActions, hub) }),
          "a Hub web-area hit on a listed link is allowed")
    check(!shows("Agent", onActions, hub), "a link elsewhere in the window does not count at this point")
    check(!shows("Actions", CGPoint(x: 700, y: 500), hub), "the link must cover the point")
    // Another app's window is in front: the search runs in its tree, which
    // has no such link, so the click is refused.
    let cover = N("AXWindow Notes", CGRect(x: 0, y: 25, width: 800, height: 700),
                  [N("AXGroup ", CGRect(x: 0, y: 25, width: 800, height: 700))])
    check(!ClickGuard.allows(expected: "Actions", role: "AXGroup", label: "", ancestors: ["AXWindow Notes"],
                             windowShows: { shows("Actions", onActions, cover) }),
          "a click covered by another app's window is refused")
    check(!ClickGuard.allows(expected: "Actions", role: "AXSheet", label: "Save changes?", ancestors: [],
                             windowShows: { true }),
          "a named sheet on top is refused")
    // Subtrees that cover the point are searched before off-point ones.
    let late = N("AXWebArea Page", CGRect(x: 0, y: 0, width: 1000, height: 1000), [
        N("AXGroup ", CGRect(x: 0, y: 0, width: 1000, height: 1000), [link]),
        N("AXGroup ", CGRect(x: 0, y: 900, width: 10, height: 10),
          (0..<50).map { _ in N("AXGroup ", nil) }),
    ])
    check(shows("Actions", onActions, late, budget: 5), "containing nodes are searched before off-point ones")
}

// #3093: with the orb in front, read the window under it.
do {
    let orbFrame = CGRect(x: 1700, y: 900, width: 120, height: 120)
    let orb = Target.Win(pid: 10, owner: "AgentX", title: "AgentX orb", layer: 3, bounds: orbFrame)
    let menuBar = Target.Win(pid: 1, owner: "Window Server", title: "Menubar", layer: 24,
                             bounds: CGRect(x: 0, y: 0, width: 1920, height: 25))
    let chrome = Target.Win(pid: 20, owner: "Google Chrome", title: "Inbox", layer: 0,
                            bounds: CGRect(x: 0, y: 25, width: 1400, height: 900))
    let agentx = Target.Win(pid: 10, owner: "AgentX", title: "AgentX", layer: 0,
                            bounds: CGRect(x: 100, y: 100, width: 1200, height: 800))
    let tooltip = Target.Win(pid: 20, owner: "Google Chrome", title: nil, layer: 0,
                             bounds: CGRect(x: 300, y: 300, width: 40, height: 20))

    check(Target.underOrb([menuBar, orb, chrome, agentx], orbFrame: orbFrame) == chrome,
          "skips the orb and the menu bar, takes the top normal window")
    check(Target.underOrb([orb, agentx, chrome], orbFrame: orbFrame) == agentx,
          "AgentX's own main window counts when it is on top")
    check(Target.underOrb([tooltip, chrome], orbFrame: orbFrame) == chrome,
          "skips windows too small to act on")
    // Without Screen Recording the window server hides other titles.
    let untitledOrb = Target.Win(pid: 10, owner: "AgentX", title: nil, layer: 0, bounds: orbFrame)
    check(Target.underOrb([untitledOrb, chrome], orbFrame: orbFrame) == chrome,
          "skips an untitled orb by its frame")
    check(Target.underOrb([orb, menuBar], orbFrame: orbFrame) == nil,
          "nothing under the orb gives nil, not the orb")
    // #3633: the app a window command acts on when AgentX is in front.
    check(Target.behind([menuBar, orb, agentx, tooltip, chrome], skip: "AgentX") == "Google Chrome",
          "the app behind AgentX is the first normal window of another app")
    check(Target.behind([orb, agentx, tooltip], skip: "AgentX") == nil, "a tooltip is no app behind")
    // #3504: the window a background click or key goes to.
    let inPage = CGPoint(x: 200, y: 200)
    let menu = Target.Win(pid: 20, owner: "Google Chrome", title: nil, layer: 101, bounds: CGRect(x: 150, y: 150, width: 200, height: 300))
    check(Target.clickable([menuBar, orb, chrome], at: inPage, app: "Google Chrome") == chrome, "a background click goes to the app's window at the point")
    check(Target.clickable([menu, chrome], at: inPage, app: "Google Chrome") == nil, "an open menu over the point is not clicked in the background")
    check(Target.clickable([chrome], at: CGPoint(x: 1500, y: 200), app: "Google Chrome") == nil, "no window at the point: no background click")
    check(Target.named([agentx, tooltip, chrome], app: "chrome") == chrome, "an app is found by a whole word of its name, past its small windows")
    check(Target.named([chrome], app: "Chro") == nil, "part of a word is not the app")
    let xcode = Target.Win(pid: 30, owner: "Xcode", title: "main", layer: 0, bounds: CGRect(x: 0, y: 25, width: 900, height: 700))
    check(Target.named([xcode], app: "Code") == nil, "Code is not Xcode")
}

// #3382: Esc twice or the person's hand on the mouse stops the agent.
do {
    var r = StopRule(esc: true, mouse: true)
    check(r.feed(.escape(repeat: false), at: 0) == nil, "one Esc does not stop")
    check(r.feed(.escape(repeat: false), at: 0.4) == "esc", "a second Esc within the window stops")
    check(r.feed(.escape(repeat: false), at: 0.5) == nil, "the pair is used up: a third Esc starts over")
    check(r.feed(.escape(repeat: false), at: 2) == nil, "a late second Esc does not stop")
    check(r.feed(.escape(repeat: true), at: 2.1) == nil, "a held Esc (auto-repeat) does not stop")
    check(r.feed(.moved(dx: 3, dy: 4), at: 3) == nil, "a small knock does not stop")
    check(r.feed(.moved(dx: 30, dy: 0), at: 3.2) == nil, "still under the distance")
    check(r.feed(.moved(dx: 10, dy: 0), at: 3.3) == "mouse", "a hand's travel within the window stops")
    check(r.feed(.moved(dx: 30, dy: 0), at: 5) == nil, "travel starts over after a stop")
    check(r.feed(.moved(dx: 30, dy: 0), at: 6) == nil, "travel spread out over time is not a touch")
    check(r.feed(.pressed, at: 7) == "mouse", "a click or scroll stops at once")
    var off = StopRule()
    check(off.feed(.escape(repeat: false), at: 0) == nil && off.feed(.escape(repeat: false), at: 0.1) == nil, "Esc off: no stop")
    check(off.feed(.pressed, at: 1) == nil, "mouse off: no stop")
}

// A key burst (2048 run, 2026-12-18).
do {
    // One merged tile on a big window: one cell changes a lot. The old
    // mean-of-window bar (0.004) missed it.
    var tile = grey
    tile[40] = 200
    check(Burst.moved(grey, tile), "one changed cell counts")
    check((Watch.difference(grey, tile) ?? 1) <= 0.004, "the old mean bar missed it")
    var noise = grey
    noise[3] = 140
    check(!Burst.moved(grey, noise), "capture noise does not count")

    check(Burst.quiet(keys: 4, delay: 0.025) == 1.0, "a short cycle waits a second")
    check(Burst.quiet(keys: 20, delay: 0.1) == 2.0, "a long cycle waits one full pass")

    // Keys that move nothing for under a second never stop the burst.
    var s = Burst.Stall(quiet: 1.0, start: 0)
    check(!s.sample(moved: false, at: 0.25), "one still sample")
    check(!s.sample(moved: false, at: 0.75), "still under a second")
    check(!s.sample(moved: true, at: 0.9), "a change resets it")
    check(!s.sample(moved: false, at: 1.8), "0.9 s still since the change")
    check(s.sample(moved: false, at: 1.95), "a full second still: stop")

    // The pacing wait keeps the asked spacing (Thread.sleep ran 3-4x long).
    let t0 = Date()
    for _ in 0..<10 { Burst.wait(0.025) }
    let took = Date().timeIntervalSince(t0)
    check(took < 0.4, "10 waits of 25 ms took \(Int(took * 1000)) ms")
}

// Typing: the pace, and whole characters whatever the script or layout.
do {
    check(TypePace.wpm(nil) == TypePace.task && TypePace.wpm("fast") == TypePace.task && TypePace.wpm("nan") == TypePace.task,
          "no number: the task pace")
    check(TypePace.wpm("260") == 260, "a lesson keeps its own pace")
    check(TypePace.wpm("0") == 60 && TypePace.wpm("-5") == 60 && TypePace.wpm("99999") == 2400, "kept within limits")

    let text = "Écris à Zoë, ça va ? \u{0645}\u{064E}\u{0631}\u{062D}\u{0628}\u{0627} ß ñ e\u{0301} 👩‍💻 €"
    check(text.flatMap(TypePace.units) == Array(text.utf16), "every unit is sent, in order")
    check(TypePace.units("e\u{0301}").count == 2, "an accent stays with its letter")
    check(TypePace.units("\u{0645}\u{064E}").count == 2, "a vowel sign stays with its letter")

    let line = String(repeating: "type this ", count: 10)
    func seconds(_ wpm: Double, _ jitter: Double) -> Double {
        line.reduce(0) { $0 + TypePace.delay(after: $1, wpm: wpm, jitter: jitter) }
    }
    check(seconds(TypePace.task, 1.05) < 1.3, "100 characters are asked for in under 1.3 s")
    check(seconds(TypePace.task, TypePace.jitter.lowerBound) > 0.6, "still key by key, not a paste")
    check(TypePace.delay(after: " ", wpm: 1200, jitter: 1) > TypePace.delay(after: "a", wpm: 1200, jitter: 1), "longer after a space")
}

// Private apps (#3458): the stream refuses them, the same rule as the daemon.
do {
    let list = PrivateApps.parse("Notes,Messages, Mail,1Password,")
    check(list.count == 4, "parses the comma list: \(list)")
    check(PrivateApps.refused("Messages", by: list), "refuses an app on the list")
    check(PrivateApps.refused("notes.app", by: list), "case and .app do not matter")
    check(PrivateApps.refused("1Password 7", by: list), "a name then a space is the same app")
    check(!PrivateApps.refused("Mailplane", by: list), "a longer name is another app")
    check(!PrivateApps.refused("Safari", by: list), "lets other apps through")
    check(!PrivateApps.refused("Safari", by: []), "an empty list refuses nothing")
}

// Hand moves from landmarks (#3458): fingers up, curled, hands turned.
do {
    typealias P = HandPose.Point
    /// A hand with the wrist at the origin and each finger `up` (tip far
    /// out) or curled (tip folded back), rotated by `angle` radians.
    func hand(index: Bool, middle: Bool, ring: Bool, little: Bool, thumb: Bool = false,
              angle: Double = 0, conf: Double = 0.9, scale: Double = 1) -> [String: P] {
        func at(_ r: Double, _ lane: Double) -> P {
            let x = lane * scale, y = r * scale
            return P(x: x * cos(angle) - y * sin(angle), y: x * sin(angle) + y * cos(angle), confidence: conf)
        }
        var p: [String: P] = ["wrist": at(0, 0), "indexMCP": at(0.5, -0.2)]
        for (name, lane, up) in [("index", -0.2, index), ("middle", 0, middle), ("ring", 0.2, ring), ("little", 0.4, little)] {
            p[name + "PIP"] = at(0.6, lane)
            p[name + "Tip"] = at(up ? 1.1 : 0.35, lane)
        }
        p["thumbIP"] = at(0.3, -0.5)
        p["thumbTip"] = thumb ? at(0.5, -0.9) : at(0.3, -0.25)
        return p
    }
    let rock = HandPose.read(hand(index: false, middle: false, ring: false, little: false))
    check(rock.move == .rock && rock.fingers == 0, "a fist is rock: \(rock)")
    let paper = HandPose.read(hand(index: true, middle: true, ring: true, little: true, thumb: true))
    check(paper.move == .paper && paper.fingers == 5, "an open hand is paper: \(paper)")
    let scissors = HandPose.read(hand(index: true, middle: true, ring: false, little: false))
    check(scissors.move == .scissors && scissors.fingers == 2, "two fingers are scissors: \(scissors)")
    check(HandPose.read(hand(index: false, middle: false, ring: false, little: false, thumb: true)).move == .rock,
          "a thumb out does not turn rock into something else")
    check(HandPose.read(hand(index: true, middle: false, ring: false, little: false)).move == .unsure,
          "one finger is none of the three")
    check(HandPose.read(hand(index: true, middle: true, ring: true, little: false)).move == .unsure,
          "three fingers is none of the three")
    for angle in [1.0, 2.5, -1.7] {
        check(HandPose.read(hand(index: true, middle: true, ring: false, little: false, angle: angle)).move == .scissors,
              "scissors at \(angle) rad")
        check(HandPose.read(hand(index: false, middle: false, ring: false, little: false, angle: angle, scale: 0.3)).move == .rock,
              "a small, turned fist is rock at \(angle) rad")
    }
    check(HandPose.read(hand(index: true, middle: true, ring: true, little: true, conf: 0.1)).move == .unsure,
          "low joint confidence is unsure, never a guess")
    var partial = hand(index: true, middle: true, ring: true, little: true)
    partial["ringTip"] = nil
    check(HandPose.read(partial).move == .unsure, "a hand with a joint missing is unsure")
    check(HandPose.read([:]).move == .unsure, "no hand is unsure")
}

// Held keys, buttons and steering (#3718). Events go to a list: nothing is
// pressed and no pointer moves.
final class Hands {
    var t: TimeInterval = 100
    var front: pid_t = 7
    var log: [String] = []
    var moved = (x: 0.0, y: 0.0)
    lazy var held = Held(
        post: { [unowned self] i, down, mods, _ in log.append("\(down ? "down" : "up") \(i.name)\(mods.isEmpty ? "" : " [\(mods.joined(separator: "+"))]")\(i.pid.map { " @\($0)" } ?? "")") },
        move: { [unowned self] _, dx, dy, button, _ in moved.x += dx; moved.y += dy; if let button { log.append("drag \(button)") } },
        front: { [unowned self] in front }, now: { [unowned self] in t })
    var said: [String] = []
    func run(_ seconds: TimeInterval) { for _ in 0..<Int((seconds / 0.008).rounded()) { t += 0.008; if let why = held.tick() { said.append(why) } } }
    func take() -> [String] { defer { log = [] }; return log }
}

do {
    let h = Hands()
    check(h.held.down([.key("w", pid: 7), .key("Option", pid: 7)], asOf: h.held.stops), "two keys go down")
    check(h.held.down([.button("right")], asOf: h.held.stops), "a mouse button beside them")
    check(h.take() == ["down w @7", "down alt [alt] @7", "down right [alt]"], "all three are down at once: \(h.log)")
    check(h.held.down([.key("w", pid: 7)], asOf: h.held.stops) && h.take() == [], "a key already down is not pressed again")
    h.held.up([.key("w")])
    check(h.take() == ["up w [alt] @7"] && h.held.names == ["alt", "right"], "one key comes up, in its own app; the rest stay")
    check(h.held.releaseAll() == ["alt", "right"] && h.take() == ["up right [alt]", "up alt @7"], "stop lets go of all, last down first")
    check(!h.held.active && h.held.releaseAll() == [] && h.take() == [], "a second stop does nothing")
}

do {
    let h = Hands()
    check(h.held.steer(dx: 300, dy: 0, asOf: h.held.stops), "steer right")
    h.run(1)
    check(abs(h.moved.x - 300) <= 3 && h.moved.y == 0, "300 points a second for one second: \(h.moved)")
    h.moved = (0, 0)
    check(h.held.steer(dx: -50, dy: 100, asOf: h.held.stops), "changed while it moves")
    h.run(1)
    check(abs(h.moved.x + 50) <= 3 && abs(h.moved.y - 100) <= 3, "the new speed and direction: \(h.moved)")
    h.held.releaseAll(); h.moved = (0, 0); h.run(1)
    check(h.moved == (0, 0), "nothing moves after a stop")
    _ = h.held.steer(dx: 90_000, dy: 0, asOf: h.held.stops); h.run(1)
    check(h.moved.x <= Held.maxSpeed + 40, "speed has a limit: \(h.moved)")
}

do {
    // A command read before the stop and run after it presses nothing.
    let h = Hands()
    let before = h.held.stops
    h.held.releaseAll()
    check(!h.held.down([.key("w")], asOf: before) && !h.held.steer(dx: 9, dy: 9, asOf: before)
          && !h.held.step(to: .zero, from: .zero, asOf: before) && h.take() == [], "a late command is refused")
    // The process is leaving.
    _ = h.held.down([.key("w")], asOf: h.held.stops); h.held.close()
    check(h.take() == ["down w", "up w"], "leaving lets go")
    check(!h.held.down([.key("w")], asOf: h.held.stops) && h.take() == [], "nothing goes down while leaving")
}

do {
    let h = Hands()
    _ = h.held.down([.key("w"), .button("left")], asOf: h.held.stops); _ = h.take()
    h.run(14); check(h.held.active, "still held within the limit")
    _ = h.held.steer(dx: 0, dy: 0, asOf: h.held.stops)
    h.run(14); check(h.held.active, "a new command starts the limit again")
    h.run(1.1); check(h.take() == ["up left", "up w"], "let go at the limit by itself")
    _ = h.held.down([.key("w")], asOf: h.held.stops); _ = h.take()
    h.front = 8; h.run(0.1)
    check(h.take() == ["up w"], "another app in front: let go")
    check(h.said == ["the time limit", "another app came to the front"], "each is told to the daemon, once: \(h.said)")
    check(h.held.releaseAll(also: [.key("d"), .button("left")]) == ["d", "left"] && h.take() == ["up left", "up d"],
          "what an earlier helper left down comes up too")
}

do {
    // Shortcuts on real layouts (#3752); every Mac has these installed.
    func layout(_ id: String) -> [KeyLayout] {
        let want = [kTISPropertyInputSourceID as String: "com.apple.keylayout.\(id)"] as CFDictionary
        let found = TISCreateInputSourceList(want, true)?.takeRetainedValue() as? [TISInputSource]
        return [KeyLayout(found?.first)].compactMap { $0 }
    }
    let us = layout("US"), french = layout("French"), arabic = layout("Arabic")
    check(us.count == 1 && french.count == 1 && arabic.count == 1, "the layouts are there")
    func hits(_ name: Character, _ mods: CGEventFlags, _ on: [KeyLayout], _ code: CGKeyCode, _ all: CGEventFlags, line: Int = #line) {
        let k = KeyLayout.press(name, mods: mods, in: on)
        check(k?.code == code && k?.mods == all, "\(name): \(String(describing: k))", line: line)
    }
    let cmd = CGEventFlags.maskCommand, shift = CGEventFlags.maskShift
    for (name, onUS, onFrench) in [("z", 6, 13), ("a", 0, 12), ("w", 13, 6), ("q", 12, 0), ("=", 24, 44), ("-", 27, 24)] as [(Character, CGKeyCode, CGKeyCode)] {
        hits(name, cmd, us, onUS, cmd)
        hits(name, cmd, french, onFrench, cmd)
        hits(name, cmd, arabic + us, onUS, cmd)
    }
    hits("+", cmd, us, 24, [cmd, shift])
    hits("+", cmd, french, 44, [cmd, shift])
    hits("1", cmd, french, 18, cmd)
    hits("1", [], french, 18, shift)
    hits("a", [], arabic + us, 0, [])
    check(KeyLayout.press("漢", mods: [], in: french) == nil, "a character no key has is refused, not guessed")
    var codes: [UInt16?] = []
    let held = Held(post: { i, _, _, _ in codes.append(i.code) }, move: { _, _, _, _, _ in }, front: { nil }, now: { 0 })
    var a = Held.Input.key("a"); a.code = 12
    _ = held.down([a], asOf: held.stops); held.up([.key("a")])
    check(codes == [12, 12], "a held key comes up on the key it went down on")
}

// Which apps keep their pages out of the tree until asked (#3756).
for id in ["com.google.Chrome", "com.google.Chrome.beta", "com.microsoft.edgemac", "com.brave.Browser"] {
    check(Target.hidesPages(id), "\(id) hides its pages")
}
for id in ["com.apple.Safari", "com.apple.TextEdit", "com.google.ChromeRemoteDesktop", nil] {
    check(!Target.hidesPages(id), "\(id ?? "no id") is left alone")
}

// Overlay board timeout and control bar placement (#3776).
do {
    // 1320x690 filled rect on 1440x900 (the reported whiteboard) is a board and gets a default fade.
    check(AnnotateRules.isBoard(kind: "rect", fill: true, width: 1320, height: 690, screenWidth: 1440, screenHeight: 900),
          "large filled rect is a board")
    check(AnnotateRules.effectiveFade(kind: "rect", fill: true, width: 1320, height: 690,
                                      screenWidth: 1440, screenHeight: 900, requestedFade: 0) == AnnotateRules.defaultBoardFade,
          "board with fade 0 gets default board fade")
    check(AnnotateRules.effectiveFade(kind: "rect", fill: true, width: 1320, height: 690,
                                      screenWidth: 1440, screenHeight: 900, requestedFade: 45) == 45,
          "explicit fade is kept")
    check(!AnnotateRules.isBoard(kind: "rect", fill: false, width: 1320, height: 690, screenWidth: 1440, screenHeight: 900),
          "unfilled outline is not a board")
    check(!AnnotateRules.isBoard(kind: "rect", fill: true, width: 200, height: 60, screenWidth: 1440, screenHeight: 900),
          "small filled badge is not a board")
    check(AnnotateRules.effectiveFade(kind: "focus", fill: false, width: 200, height: 60,
                                      screenWidth: 1440, screenHeight: 900, requestedFade: 0) == 0,
          "focus mark keeps fade 0")
    // Control bar sits top-center inside each display's visible frame and never clips off-screen.
    let bar = CGSize(width: 141, height: 30)
    let p1 = AnnotateRules.barOrigin(barSize: bar, visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 875))
    check(abs(p1.x - (720 - 70.5)) < 0.5 && p1.y == 875 - 12 - 30, "bar centered near top of main display: \(p1)")
    let p2 = AnnotateRules.barOrigin(barSize: bar, visibleFrame: CGRect(x: 1440, y: 0, width: 1920, height: 1055))
    check(abs(p2.x - (1440 + 960 - 70.5)) < 0.5 && p2.y == 1055 - 12 - 30, "bar centered on second display: \(p2)")
}

// #3778: window app lookup matches spoken lowercase, and AgentX main window wins over the orb.
do {
    let running: [(localized: String?, bundle: String?)] = [
        ("AgentX", "AgentX"),
        ("WhatsApp", "WhatsApp"),
        ("Google Chrome", "Google Chrome"),
    ]
    check(WindowRules.matchApp("AgentX", in: running) == 0, "exact AgentX matches")
    check(WindowRules.matchApp("agentx", in: running) == 0, "lowercase agentx matches AgentX")
    check(WindowRules.matchApp("whatsapp", in: running) == 1, "lowercase whatsapp matches WhatsApp")
    check(WindowRules.matchApp("NoSuchApp", in: running) == nil, "unknown app returns nil")

    let orb = WindowRules.Candidate(subrole: "AXStandardWindow", shown: true, canMinimize: false, title: "AgentX orb")
    let hub = WindowRules.Candidate(subrole: "AXStandardWindow", shown: true, canMinimize: true, title: "AgentX · Hub")
    for verb in ["minimize", "maximize", "fullscreen", "close"] {
        check(WindowRules.pickDocumentWindow([orb, hub], verb: verb) == 1, "\(verb) picks Hub main window over orb")
    }
    check(WindowRules.pickDocumentWindow([orb], verb: "minimize") == 0, "minimize with only orb hits cannot-be-minimized refusal")
    for verb in ["maximize", "fullscreen", "close"] {
        check(WindowRules.pickDocumentWindow([orb], verb: verb) == nil, "\(verb) never targets the orb when Hub is closed")
    }
}

// Typing into a compose field (#3819): a yes lifts that check alone.
do {
    func no(_ text: String = "Hello", label: String = "Message #general", role: String = "AXTextArea", editable: Bool = true, risk: Bool = true, draft: Bool) -> String? {
        TypeRule.refusal(role: role, label: label, editable: editable, publishRisk: risk, text: text, draft: draft)
    }
    check(no(draft: false)?.contains("confirmed: true") == true, "a compose field needs a yes, and says how to pass it")
    check(no(draft: true) == nil, "a yes lets the draft be written")
    check(no(editable: false, draft: true)?.contains("does not accept text") == true, "a yes does not lift the editable check")
    for nl in ["Hello\n", "a\r\nb", "a\rb", "a\u{2028}b"] {
        check(no(nl, draft: true)?.contains("new line") == true, "a yes to draft does not cover a new line")
        check(no(nl, risk: false, draft: false) == nil, "a new line outside a compose field is the caller's check")
        // An email's body (#3880): a line break there never sends.
        for body in ["Message Body", "Corps du message", "message body, press Tab to leave"] {
            check(no(nl, label: body, draft: true) == nil, "a yes to draft keeps the line breaks in \(body)")
            check(no(nl, label: body, draft: false)?.contains("confirmed: true") == true, "with no yes, \(body) takes nothing")
        }
        for chat in ["Message", "Reply to message body", ""] {
            check(no(nl, label: chat, draft: true)?.contains("new line") == true, "\"\(chat)\" is no email body")
        }
        check(no(nl, label: "Message Body", role: "AXTextField", draft: true) != nil, "a one-line field is no email body")
    }
}

// The focused field is the one meant (#3880): the mail window of the report.
do {
    let to = CGRect(x: 700, y: 300, width: 500, height: 30), subject = CGRect(x: 700, y: 340, width: 500, height: 30)
    let clicked = CGPoint(x: 740, y: 355)
    func no(_ label: String, _ frame: CGRect?, at: CGPoint? = clicked, field: String? = "Subject") -> String? {
        TypeRule.elsewhere(role: "AXTextField", label: label, frame: frame, at: at, field: field)
    }
    let refused = no("To recipients", to)
    check(refused?.hasPrefix("refusing to type") == true && refused?.contains("To recipients") == true && refused?.contains("\"Subject\"") == true,
          "focus still in To: refused, both fields named: \(refused ?? "nil")")
    check(no("To recipients", to, field: nil) != nil, "a click with no name is checked by its place")
    // The mouse moved between the click and the typing: only focus counts.
    check(no("Subject", subject) == nil, "focus in the field clicked")
    check(no("", subject) == nil, "a field with no name, by its place")
    check(no("Objet, SUBJECT", to) == nil, "the field's label was clicked: its name is enough")
    check(no("Subject", nil, at: nil) == nil, "by name alone")
    check(no("To recipients", to, at: nil, field: nil) == nil, "nothing to check against")
    check(no("", CGRect(x: 10, y: 10, width: 1, height: 18)) == nil, "a hidden text box cannot be told apart")
    check(no("Résumé", to, field: "resume") == nil, "accents and case do not matter")
}

// The icon network (#3806): the same answers as the one that was trained.
do {
    let net = (try? Data(contentsOf: URL(fileURLWithPath: "Resources/icons.bin"))).flatMap { IconNet(data: $0) }
    check(net != nil, "the network loads")
    check(IconNet(data: Data([1, 2, 3])) == nil, "a broken file is no network")
    let raw = [UInt8]((try? Data(contentsOf: URL(fileURLWithPath: "Tests/Capture/icon-sample.bin"))) ?? Data())
    let sample = raw.withUnsafeBytes { p in (0..<(raw.count / 4)).map { p.loadUnaligned(fromByteOffset: $0 * 4, as: Float.self) } }
    if let net {
        let inputs = IconNet.side * IconNet.side, each = inputs + net.names.count
        check(!sample.isEmpty && sample.count % each == 0, "the sample fits the network")
        for i in 0..<(sample.count / each) {
            let got = net.scores(Array(sample[(i * each)..<(i * each + inputs)]))
            let want = Array(sample[(i * each + inputs)..<((i + 1) * each)])
            check(zip(got, want).allSatisfy { abs($0 - $1) < 0.01 }, "picture \(i) gets the trained answer")
        }
        // A drawn window: a menu's three lines, and a lone line.
        let ctx = CGContext(data: nil, width: 400, height: 200, bitsPerComponent: 8, bytesPerRow: 1600, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: 400, height: 200))
        ctx.setFillColor(CGColor(red: 0.2, green: 0.2, blue: 0.2, alpha: 1))
        for y in [90, 102, 114] { ctx.fill(CGRect(x: 60, y: y, width: 36, height: 4)) }
        ctx.fill(CGRect(x: 250, y: 100, width: 60, height: 4))
        let found = IconFinder(ctx.makeImage()!, scale: 2)!.named(by: net)
        check(found.count == 1 && found.first?.name == "menu" && found.first!.confidence > 0.8, "three lines are one menu, a line is none: \(found)")
        check(found.first.map { $0.box.contains(CGPoint(x: 39, y: 48)) } == true, "in points, from the top left")
    }
    func at(_ c: Double, _ r: CGRect) -> IconFinder.Found { .init(name: "n", confidence: c, box: r) }
    let whole = at(0.9, CGRect(x: 0, y: 0, width: 20, height: 20)), part = at(0.6, CGRect(x: 5, y: 5, width: 8, height: 8)), far = at(0.5, CGRect(x: 90, y: 0, width: 9, height: 9))
    check(IconFinder.apart([part, far, whole]) == [whole, far], "one answer per place, the surest")
}

// Typing, from the number of key presses alone (#3941).
do {
    var rule = TypingRule()
    check(!rule.see(total: 900, now: 0), "keys pressed before it started are not typing")
    check(!rule.see(total: 901, now: 1), "one key is a shortcut")
    check(!rule.see(total: 902, now: 3), "nor are two keys far apart")
    check(rule.see(total: 903, now: 3.4), "two keys close together are typing")
    check(rule.see(total: 903, now: 4.8), "a short pause is still typing")
    check(!rule.see(total: 903, now: 4.9), "and it ends when no key has gone down for a moment")
    check(rule.see(total: 906, now: 9), "fast typing counts at once")
    var wrap = TypingRule()
    _ = wrap.see(total: .max, now: 0)
    check(wrap.see(total: 1, now: 1), "the count may start again from zero")
    check(TypingRule.line(CGRect(x: 5, y: 9, width: 0, height: 18)) != nil, "a text cursor has no width")
    check(TypingRule.line(CGRect(x: 0, y: 900, width: 0, height: 0)) == nil, "an empty box is no cursor")
    check(TypingRule.line(CGRect(x: CGFloat.infinity, y: 0, width: 0, height: 18)) == nil && TypingRule.line(.null) == nil, "nor is an endless one")
    check(TypingRule.line(CGRect(x: 0, y: 0, width: 500, height: 600)) == nil, "nor is a whole page")

    // As TextEdit's kind of field answers (measured), its first line at y 400, lines 18 high.
    func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat) -> CGRect { CGRect(x: x, y: y, width: w, height: 18) }
    check(TypingRule.caret(empty: box(242, 382, 0), before: box(233, 400, 9), after: box(242, 400, 4)) == box(242, 400, 1), "between two letters")
    check(TypingRule.caret(empty: box(205, 400, 0), before: box(283, 400, 411), after: box(205, 418, 8)) == box(205, 418, 1), "at the start of a line")
    check(TypingRule.caret(empty: box(338, 400, 0), before: box(330, 418, 8), after: nil) == box(338, 418, 1), "at the end of the text")
    for (empty, before, y) in [(box(205, 400, 0), box(283, 400, 411) as CGRect?, CGFloat(418)), (box(205, 382, 0), nil, 400)] {
        check(TypingRule.caret(empty: empty, before: before, after: nil)?.contains(box(205, y, 1)) == true, "on an empty last line")
    }
    check(TypingRule.caret(empty: box(268, 450, 2), before: box(259, 450, 11), after: box(268, 450, 12)) == box(268, 450, 2), "a web page's own cursor")
    check(TypingRule.caret(empty: nil, before: box(330, 418, 8), after: nil) == box(338, 418, 1), "after the last letter, when that is all there is")
    check(TypingRule.caret(empty: nil, before: nil, after: nil) == nil, "no answer is no cursor")
}

if failures > 0 { print("\(failures) failure(s)"); exit(1) }
print("capture tests passed")
