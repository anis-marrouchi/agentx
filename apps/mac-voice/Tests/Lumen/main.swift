import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) {
    print("\(ok ? "ok" : "FAIL")  \(what)")
    if !ok { failures += 1 }
}

// --- One answer on its way through the queue ---

var line = LumenLine(text: "Two orders are late.")
check(line.look(.waiting, stopped: false, now: 1) == nil, "behind another voice: nothing to tell yet")
check(line.look(.playing, stopped: false, now: 2) == .start, "its voice starts: so do the words")
check(line.look(.playing, stopped: false, now: 3) == nil, "told once")
check(line.look(.gone, stopped: false, now: 4.5) == .end(ms: 2500) && line.over, "it is over: how long it took")
check(line.look(.playing, stopped: false, now: 5) == nil, "and nothing after that")

line = LumenLine(text: "a")
_ = line.look(.playing, stopped: false, now: 1)
check(line.look(.waiting, stopped: false, now: 2) == .cut && !line.over, "the talk key sends it back to wait: cut")
check(line.look(.playing, stopped: false, now: 8) == .start, "its turn again: from the start")
check(line.look(.gone, stopped: true, now: 9) == .cut && line.over, "Stop: cut, not finished")

line = LumenLine(text: "a")
for i in 1..<LumenLine.patience { check(line.look(.gone, stopped: false, now: Double(i)) == nil && !line.over, "not in the queue yet (\(i))") }
_ = line.look(.gone, stopped: false, now: 99)
check(line.over, "never taken: given up")

line = LumenLine(text: "a")
_ = line.look(.gone, stopped: true, now: 1)
check(line.over, "dropped before it was taken: given up at once")

check(LumenLine.same("Two orders, late!", "two  orders late"), "the same line, with other spaces and marks")
check(!LumenLine.same("one", "two") && !LumenLine.same("", "…"), "not the same, and no words is no line")

// --- What Lumen says of itself ---

check(LumenState.read(#"data: {"on":true,"playing":false}"#) == LumenState(on: true, playing: false), "a state is read")
check(LumenState.read(#"data: {"on":true,"playing":false,"opens":false}"#)?.opens == false, "its window stays put away")
check(LumenState.read(#"data: {"on":true,"playing":false}"#)?.opens == nil, "one from before the choice does not say")
check(LumenState.read("") == nil && LumenState.read("data: nonsense") == nil, "anything else is not")

// --- The two switches ---

check(Mutes().mic == false && Mutes().speaker == nil, "the microphone starts on; the speaker is as the daemon says")
check(Mutes.micTip(false) == "Turn the microphone off" && Mutes.micTip(true) == "Turn the microphone on", "the microphone's words")
check(Mutes.speakerTip(false) == "Turn the speaker off" && Mutes.speakerTip(true) == "Turn the speaker on", "the speaker's words")
check(Mutes.again(shown: true, daemon: false), "the daemon restarted with its sound on: off again")
check(!Mutes.again(shown: false, daemon: true) && !Mutes.again(shown: nil, daemon: false) && !Mutes.again(shown: true, daemon: nil), "otherwise what it says is shown")
check(!Mutes.closes(muted: true, open: 60, patience: 8), "the microphone is off: the window waits")
check(Mutes.closes(muted: false, open: 8, patience: 8) && !Mutes.closes(muted: false, open: 7, patience: 8), "on: it closes after its patience")

if failures > 0 { print("\(failures) failed"); exit(1) }
print("all passed")
