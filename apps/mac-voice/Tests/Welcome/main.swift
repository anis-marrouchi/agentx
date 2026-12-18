// Tests for WelcomeMath (#3428): the order of the switches, which one is
// next, and where the dry run's pointer is. Run with ../../test.sh.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) {
    print("\(ok ? "ok  " : "FAIL") \(what)")
    if !ok { failures += 1 }
}
typealias W = WelcomeMath

// --- Switches, in order ---

check(W.steps.map(\.grant) == [.microphone, .accessibility, .screen], "microphone, then accessibility, then screen recording")
check(W.next([:]) == .microphone, "nothing allowed: microphone is next")
check(W.next([.microphone: true]) == .accessibility, "microphone allowed: accessibility is next")
check(W.next([.microphone: true, .accessibility: true]) == .screen, "two allowed: screen recording is next")
check(W.next([.microphone: true, .accessibility: true, .screen: true]) == nil, "all allowed: nothing next")
check(W.next([.microphone: true, .accessibility: false, .screen: true]) == .accessibility, "a switch turned off again is next")
check(W.steps.filter(\.reopen).map(\.grant) == [.screen], "only screen recording asks for Quit & Reopen")
check(W.steps.allSatisfy { $0.pane.hasPrefix("x-apple.systempreferences:com.apple.preference.security?Privacy_") }, "every step opens its Privacy pane")

// --- Shown at launch until Done ---

check(W.showAtLaunch(done: false), "not done: shown at launch, so a reopen resumes")
check(!W.showAtLaunch(done: true), "done: not shown again")
check(W.talkLine("⌥Space") == "Hold ⌥Space, speak, let go.", "talk key up front")

// --- Privacy ---

check(W.privacy.map(\.what) == ["Your voice", "Your words", "Your screen", "Answers", "See it work"], "privacy names each thing sent")
check(W.privacy.allSatisfy { $0.where.count <= 100 }, "each privacy line is one short line")

// --- Dry run ---

let frame = (x: 0.0, y: 80.0, w: 1440.0, h: 795.0)
let stops = W.stops(frame: frame, button: (x: 900, y: 300), talk: "Hold ⌥Space, speak, let go.")
check(stops.count == 4, "four stops")
check(stops[0].y == 885 && stops[0].x == 1220, "first stop: in the menu bar, right side")
check(stops[1].y == 104, "second stop: the Dock")
check(stops.last == W.Stop(x: 900, y: 300, caption: "I point before I click. Dry run: nothing is clicked."), "last stop: the window's button, nothing clicked")
check(stops[2].caption.hasPrefix("Hold ⌥Space"), "the middle stop says the talk key")

let start = (x: 10.0, y: 20.0)
let p0 = W.at(0, start: start, stops: stops)
check(p0.x == 10 && p0.y == 20 && p0.caption == nil, "starts where the mouse is, no caption")
let half = W.at(W.glide / 2, start: start, stops: stops)
check(half.x > 10 && half.x < 1220 && half.caption == nil, "gliding: between, no caption")
check(W.at(W.glide / 2, start: start, stops: stops).x > 10 + (1220 - 10) / 2, "ease out: past halfway at half time")
let rest = W.at(W.glide + 0.1, start: start, stops: stops)
check(rest.x == 1220 && rest.caption == stops[0].caption, "resting at the first stop with its caption")
let second = W.at(W.glide + W.rest + W.glide + 0.1, start: start, stops: stops)
check(second.y == 104 && second.caption == stops[1].caption, "then the second stop")
let end = W.at(W.duration(stops: 4) + 5, start: start, stops: stops)
check(end.x == 900 && end.y == 300, "past the end: stays on the last stop")
check(W.at(-1, start: start, stops: stops).x == 10, "before the start: the start")
check(W.at(1, start: start, stops: []).x == 10, "no stops: stays put")
check(W.ease(0) == 0 && W.ease(1) == 1 && W.ease(2) == 1, "ease is clamped 0…1")

if failures > 0 { print("\(failures) failed"); exit(1) }
print("all welcome tests passed")
