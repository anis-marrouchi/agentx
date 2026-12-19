// Tests for OpenRequests: the open-requests list (#1455), from sent to
// heard, and the words its rows and the pill show. Run with ../../test.sh.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) {
    print("\(ok ? "ok  " : "FAIL") \(what)")
    if !ok { failures += 1 }
}

let t0 = Date(timeIntervalSinceReferenceDate: 800_000_000)
func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }

// --- Send and move on ---

var list = OpenRequests()
let w1 = list.add(agentID: "writer", question: "draft the note for the June release", at: t0)
let r1 = list.add(agentID: "researcher", question: "compare the two plans", at: at(5))
check(list.request(w1)?.phase == .thinking && list.request(r1)?.phase == .thinking,
      "two agents asked back to back: both think at once")
let w2 = list.add(agentID: "writer", question: "and a shorter one", at: at(8))
check(list.request(w2)?.phase == .waiting, "a second request for a busy agent waits its turn")
check(list.waiting == ["writer": 1], "the pill counts it as waiting for Writer")
check(list.startNext(for: "writer", at: at(9)) == nil, "nothing starts while Writer still thinks")

list.answered(w1, at: at(70))
check(list.request(w1)?.phase == .answered && list.request(w1)?.heard == false, "an answer back is not heard yet")
check(list.newCount == 1 && list.readyAgents == ["writer"], "one new, Writer's")
check(list.startNext(for: "writer", at: at(70)) == w2, "Writer's next request goes when the first answers")
check(list.request(w2)?.phase == .thinking && list.request(w2)?.since == at(70), "it thinks from then")
check(list.waiting.isEmpty, "nothing waits any more")

list.failed(r1, reason: "The calendar didn’t answer in time.", at: at(80))
check(list.newCount == 2 && list.failedAgents == ["researcher"], "a failure is new too, and named for the pill")

// --- Heard ---

list.heard(w1)
check(list.request(w1)?.heard == true && list.newCount == 1 && list.readyAgents.isEmpty, "heard: no longer new")
check(list.request(w1) != nil, "a heard row stays in the list")

var many = OpenRequests()
var ids: [Int] = []
for i in 0..<(OpenRequests.keptHeard + 3) {
    let id = many.add(agentID: "a\(i)", question: "q\(i)", at: at(Double(i)))
    many.answered(id, at: at(Double(i) + 1))
    ids.append(id)
}
let open = many.add(agentID: "a0", question: "still thinking", at: at(100))
for id in ids { many.heard(id) }
check(many.requests.filter(\.heard).count == OpenRequests.keptHeard, "only the newest heard rows are kept")
check(many.request(ids[0]) == nil && many.request(ids.last!) != nil, "the oldest heard leave first")
check(many.request(open)?.phase == .thinking, "a request still thinking never leaves by itself")

var dropped = OpenRequests()
let d = dropped.add(agentID: "writer", question: "hmm", at: t0)
dropped.remove(d)
check(dropped.requests.isEmpty, "words the daemon took for something else leave no row")

// --- Rows, in order ---

let rowsUp = list.rows(newestLast: true).map(\.id)
check(rowsUp == [w1, r1, w2], "above the pill: oldest at the top, newest next to the pill")
check(list.rows(newestLast: false).map(\.id) == [w2, r1, w1], "below the pill: newest at the top, next to it")
check(list.firstSelection == r1, "the keyboard lands on the oldest new answer")
var none = OpenRequests()
check(none.firstSelection == nil, "an empty list selects nothing")
let only = none.add(agentID: "ops", question: "x", at: t0)
check(none.firstSelection == only, "nothing new: the newest row")

// --- Keyboard ---

check(OpenRequests.move(nil, by: 1, in: [4, 5, 6]) == 4, "↓ with nothing selected: the top row")
check(OpenRequests.move(nil, by: -1, in: [4, 5, 6]) == 6, "↑ with nothing selected: the bottom row")
check(OpenRequests.move(5, by: 1, in: [4, 5, 6]) == 6, "↓ moves down")
check(OpenRequests.move(6, by: 1, in: [4, 5, 6]) == 6, "↓ stops at the bottom")
check(OpenRequests.move(4, by: -1, in: [4, 5, 6]) == 4, "↑ stops at the top")
check(OpenRequests.move(9, by: 1, in: [4, 5, 6]) == 4, "a row that left: start again from the top")
check(OpenRequests.move(nil, by: 1, in: []) == nil, "no rows: nothing to select")

// --- Picking a row ---

check(OpenRequests.pick(list.request(w2)!) == .nothing, "a thinking row has nothing to hear yet")
check(OpenRequests.pick(list.request(w1)!) == .show, "a heard row shows its text again")
var fresh = OpenRequests()
let f = fresh.add(agentID: "ops", question: "backups?", at: t0)
fresh.answered(f, at: at(3))
check(OpenRequests.pick(fresh.request(f)!) == .listen, "an unheard answer plays")
check(OpenRequests.pick(list.request(r1)!) == .reason("The calendar didn’t answer in time."), "a failure says why")

// --- Words ---

check(OpenRequests.firstWords("check   last night’s\nbackups finished") == "Check last night’s backups finished",
      "first words: one line, capitalised")
let long = OpenRequests.firstWords("compare the two plans for the spring trip and tell me which one is cheaper overall", max: 30)
check(long == "Compare the two plans for the…", "cut at a word, with an ellipsis (\(long))")
check(OpenRequests.firstWords("") == "", "nothing heard: nothing shown")
check(OpenRequests.clock(20) == "0:20" && OpenRequests.clock(72) == "1:12" && OpenRequests.clock(725) == "12:05", "the thinking clock")
check(OpenRequests.ago(10) == "now" && OpenRequests.ago(130) == "2 min" && OpenRequests.ago(7300) == "2 h", "how long ago")

// The Hub side menu's words (StateWords.swift, #2101 R11).
check(OpenRequests.stateWords(list.request(w2)!, now: at(142)) == "Working 1:12", "working counts from when it started")
check(OpenRequests.stateWords(fresh.request(f)!, now: at(10)) == "Waiting on you", "an answer not heard waits on the owner")
check(OpenRequests.stateWords(list.request(w1)!, now: at(200)) == "Done", "an answer heard is done")
check(OpenRequests.stateWords(list.request(r1)!, now: at(200)) == "Failed", "a failure")
check(OpenRequests.hubState(list.request(w2)!) == .working && OpenRequests.hubState(fresh.request(f)!) == .needs
      && OpenRequests.hubState(list.request(w1)!) == .done && OpenRequests.hubState(list.request(r1)!) == .failed,
      "each row maps to the side menu's state")
check(HubState.working.word == "Working" && HubState.needs.word == "Waiting on you" && HubState.working.symbol == nil,
      "the side menu's words, and a drawn spinner for Working")
var waits = OpenRequests()
waits.add(agentID: "ops", question: "a", at: t0)
let second = waits.add(agentID: "ops", question: "b", at: t0)
check(OpenRequests.stateWords(waits.request(second)!, now: t0) == "Working · waits its turn", "waiting behind another")

var vo = OpenRequests()
let v = vo.add(agentID: "ops", question: "Check last night’s backups finished?", at: t0)
vo.answered(v, at: at(30))
let said = OpenRequests.voiceOver(name: "Ops", vo.request(v)!, now: at(125))
check(said == "Ops. Waiting on you, answer not heard. You asked: check last night’s backups finished. 2 minutes ago.",
      "VoiceOver reads a row as drawn (\(said))")
let thinkingSaid = OpenRequests.voiceOver(name: "Writer", list.request(w2)!, now: at(140))
check(thinkingSaid == "Writer. Working, 1 minute. You asked: and a shorter one. 2 minutes ago.",
      "VoiceOver for a thinking row (\(thinkingSaid))")

check(OpenRequests.newBadge(1) == "1 new", "the pill's badge")
check(OpenRequests.readyNote(name: "Ops") == "Ops answered · hover or ⌘⌥O to hear it", "the pill's line when an answer waits")

// --- Close, Undo and Close heard ---

var closing = OpenRequests()
let c1 = closing.add(agentID: "writer", question: "first", at: t0)
let c2 = closing.add(agentID: "ops", question: "second", at: at(1))
let c3 = closing.add(agentID: "researcher", question: "third", at: at(2))
closing.answered(c1, at: at(10)); closing.heard(c1)
closing.failed(c2, reason: "timed out", at: at(11))
check(OpenRequests.closeNeedsConfirm(closing.request(c3)!), "closing a thinking row asks first")
check(!OpenRequests.closeNeedsConfirm(closing.request(c1)!), "a heard row closes at once")
let gone = closing.close(c1)
check(gone?.id == c1 && closing.request(c1) == nil, "a closed row leaves the list")
closing.restore(gone!)
check(closing.requests.map(\.id) == [c1, c2, c3], "Undo puts it back in its place")
let swept = closing.closeHeard()
check(Set(swept.map(\.id)) == [c1, c2] && closing.requests.map(\.id) == [c3],
      "Close heard takes every heard answer and every failure, not a thinking row")
check(OpenRequests.closedNote(name: "Ops") == "Closed Ops’s request", "the line after a close")
check(OpenRequests.stillThinking(name: "Writer") == "Writer is still thinking"
      && OpenRequests.stopAgent(name: "Writer") == "Stop Writer", "the confirm's words")
check(OpenRequests.continueNote(name: "Ops") == "Ops · Hold ⌥Space to continue it", "a picked row says how to continue it")

// --- The daemon's list ---

func remote(_ key: String, _ agent: String, _ state: String, heard: Bool = false, sent: TimeInterval = 0) -> OpenRequests.Remote {
    OpenRequests.Remote(key: key, agentID: agent, question: "asked \(key)", sentAt: at(sent), since: at(sent + 1),
                        state: state, heard: heard, error: state == "failed" ? "AgentX restarted" : nil)
}

var synced = OpenRequests()
let mine = synced.add(agentID: "writer", question: "mine", at: at(5))
synced.setKey(mine, "rmine0001")
let pending = synced.add(agentID: "ops", question: "not on the daemon yet", at: at(6))
let joined = synced.sync([
    remote("rold00001", "ops", "answered", sent: 1),
    remote("rmine0001", "writer", "answered", heard: true, sent: 5),
    remote("rlost0001", "researcher", "failed", sent: 3),
])
check(joined.count == 2, "rows only the daemon has join the list (after the app restarted)")
check(synced.requests.map(\.question) == ["asked rold00001", "asked rlost0001", "mine", "not on the daemon yet"],
      "joined rows take their place by when they were sent")
check(synced.request(mine)?.heard == true, "heard on another client is heard here")
check(synced.request(mine)?.phase == .thinking, "a row this app runs keeps its own state until its answer is back")
check(synced.request(key: "rlost0001")?.phase == .failed("AgentX restarted"), "a joined row takes the daemon's state")
check(synced.request(pending) != nil, "a row the daemon doesn't have yet is left alone")
synced.sync([remote("rold00001", "ops", "answered", sent: 1)])
check(synced.request(mine) == nil && synced.request(key: "rlost0001") == nil,
      "a row the daemon no longer lists was closed elsewhere and leaves")
check(synced.request(key: "rold00001")?.local == false, "a joined row is not run by this app")
var found = OpenRequests()
found.sync([remote("rwait0001", "ops", "waiting")])
let next = found.startNext(for: "ops", at: at(9))
check(next != nil && found.request(next!)?.local == true, "a joined row waiting its turn is run by this app")

// A follow-up spoken with a row picked continues that row: no new row.
var follow = OpenRequests()
let f1 = follow.add(agentID: "writer", question: "draft the summary", at: at(0))
follow.answered(f1, at: at(30))
follow.heard(f1)
check(follow.follow(f1, with: "make it shorter", at: at(60)) == .ask, "a done row asks again at once")
check(follow.requests.count == 1, "the follow-up adds no row")
check(follow.request(f1)?.question == "make it shorter" && follow.request(f1)?.phase == .thinking
      && follow.request(f1)?.heard == false && follow.request(f1)?.since == at(60),
      "it thinks again with the new words, its new answer not heard")
check(follow.follow(f1, with: "and add a title", at: at(70)) == .after, "a thinking row keeps the words for after")
check(follow.follow(f1, with: "in French", at: at(71)) == .after && follow.request(f1)?.pending == "and add a title in French",
      "a second follow-up while thinking joins the first")
check(follow.takePending(f1, at: at(90)) && follow.request(f1)?.question == "and add a title in French"
      && follow.request(f1)?.phase == .thinking && follow.request(f1)?.pending == nil,
      "once the answer is back the kept words are asked")
check(!follow.takePending(f1, at: at(91)), "nothing kept: the answer is the row's")
follow.failed(f1, reason: "busy", at: at(100))
let f2 = follow.add(agentID: "writer", question: "another thing", at: at(110))
check(follow.follow(f1, with: "try again", at: at(120)) == .waits && follow.request(f1)?.phase == .waiting,
      "a done row waits when its agent has another request out")
check(follow.follow(f1, with: "please", at: at(121)) == .waits && follow.request(f1)?.question == "try again please",
      "a waiting row takes the words into its question")
check(follow.follow(999, with: "x", at: at(122)) == nil, "a row gone continues nothing")
check(follow.request(f2)?.phase == .thinking, "the other request is untouched")

// The daemon drops the words of a row that kept a follow-up: the follow-up
// is asked in the same row, not lost. With none kept, the row leaves.
var drop = OpenRequests()
let d1 = drop.add(agentID: "ops", question: "uh", at: at(0))
check(drop.follow(d1, with: "check the backups", at: at(5)) == .after, "a thinking row keeps the follow-up")
check(drop.dropped(d1, at: at(9)) && drop.request(d1)?.question == "check the backups"
      && drop.request(d1)?.phase == .thinking && drop.request(d1)?.pending == nil,
      "dropped words: the kept follow-up is asked in the same row")
check(!drop.dropped(d1, at: at(20)) && drop.request(d1) == nil, "dropped words with nothing kept: the row leaves")

// A row continued on another client: its new words, thinking, not heard.
var elsewhere = OpenRequests()
elsewhere.sync([remote("rcont0001", "ops", "answered", heard: true)])
let theirs = OpenRequests.Remote(key: "rcont0001", agentID: "ops", question: "and the night before?", sentAt: at(0),
                                 since: at(50), state: "thinking", heard: false, error: nil)
elsewhere.sync([theirs])
let cont = elsewhere.request(key: "rcont0001")
check(cont?.question == "and the night before?" && cont?.phase == .thinking && cont?.heard == false,
      "a row continued elsewhere shows its follow-up, thinking, not heard")

// More than five rows: one row per agent.
var grouping = OpenRequests()
for i in 0..<OpenRequests.flatUpTo { grouping.add(agentID: i < 3 ? "writer" : "ops", question: "q\(i)", at: at(Double(i))) }
check(!grouping.grouped, "five rows or fewer stay flat")
let g6 = grouping.add(agentID: "writer", question: "q5", at: at(5))
check(grouping.grouped, "a sixth row groups the list")
let groups = grouping.groups(newestLast: true)
check(groups.map(\.agentID) == ["ops", "writer"], "one group per agent, the newest activity last")
check(groups[1].requests.count == 4 && groups[0].requests.count == 2, "each group holds its agent's rows")
check(groups.allSatisfy { $0.id < 0 } && Set(groups.map(\.id)).count == 2, "group ids never clash with request ids")
check(grouping.groups(newestLast: false).map(\.agentID) == ["writer", "ops"], "newest first when the list is below")
check(grouping.rows(newestLast: true, agentID: "ops").map(\.agentID) == ["ops", "ops"], "opening an agent shows its rows")
check(OpenRequests.groupState(groups[1]) == "Working", "a group says what it is doing, in the side menu's word")
check(OpenRequests.groupHubState(groups[1]) == .working, "and draws its state")
grouping.answered(g6, at: at(9))
check(OpenRequests.groupState(grouping.groups(newestLast: true)[1]) == "1 new", "new answers come first")
check(OpenRequests.groupHubState(grouping.groups(newestLast: true)[1]) == .needs, "a group with an answer not heard waits on you")
grouping.heard(g6)
for r in grouping.requests where r.isOpen { grouping.answered(r.id, at: at(10)); grouping.heard(r.id) }
check(OpenRequests.groupState(grouping.groups(newestLast: true)[0]) == "2 requests", "all heard: how many")
check(OpenRequests.requestsCount(1) == "1 request", "one request, singular")

// --- Heard on the phone (#1455) ---

var phone = OpenRequests()
phone.sync([remote("rphone001", "ops", "answered", sent: 1)])
let fromPhone = phone.request(key: "rphone001")!.id
check(phone.request(fromPhone)?.isNew == true, "an answer not opened anywhere is new")
phone.sync([remote("rphone001", "ops", "answered", heard: true, sent: 1)])
check(phone.request(fromPhone)?.heard == true && phone.newCount == 0,
      "opened on the phone, the daemon says heard: heard here at the next read")

// --- A failed row, picked: why, and Ask again ---

var failing = OpenRequests()
let failed1 = failing.add(agentID: "planner", question: "what's on thursday", at: t0)
failing.failed(failed1, reason: "The calendar didn’t answer in time.", at: at(3))
check(OpenRequests.pick(failing.request(failed1)!) == .reason("The calendar didn’t answer in time."), "a failed row says why")
check(failing.follow(failed1, with: "what's on thursday", at: at(4)) == .ask, "Ask again: the same words, asked at once")
check(failing.requests.count == 1 && failing.request(failed1)?.phase == .thinking
      && failing.request(failed1)?.question == "what's on thursday", "in the same row, thinking")
check(OpenRequests.askAgain == "Ask again" && OpenRequests.loadingAfter == 0.5, "the words and the half second of screen 7")

// --- Waiting for room: the turn has not started on the daemon ---

var roomy = OpenRequests()
let heldID = roomy.add(agentID: "writer", question: "draft it", at: at(0))
roomy.setKey(heldID, "rheld0001")
var heldRow = remote("rheld0001", "writer", "thinking")
heldRow.held = "Not started yet: the machine that runs me is short of free memory."
let beforeHeld = roomy.requests
roomy.sync([heldRow])
check(roomy.request(heldID)?.isHeld == true, "a row this app runs is held when the daemon says so")
check(OpenRequests.stateWords(roomy.request(heldID)!, now: at(125)).hasSuffix(" · waits for room"), "a held row says it waits for room")
check(OpenRequests.voiceOver(name: "Writer", roomy.request(heldID)!, now: at(125)).contains("waiting for room on this computer"), "VoiceOver says so too")
check(OpenRequests.newlyHeld(before: beforeHeld, now: roomy.requests).map(\.id) == [heldID], "it is said once, when it becomes held")
check(OpenRequests.newlyHeld(before: roomy.requests, now: roomy.requests).isEmpty, "and not again while it stays held")
check(roomy.request(heldID)?.phase == .thinking && roomy.request(heldID)?.isNew == false, "held is not a failure and not an answer")
roomy.sync([remote("rheld0001", "writer", "thinking")])
check(roomy.request(heldID)?.isHeld == false, "the turn started: it thinks")
roomy.sync([heldRow])
roomy.answered(heldID, at: at(200))
check(roomy.request(heldID)?.held == nil, "an answer clears it")
check(OpenRequests.askTimeout >= 3600 + 600, "the app waits longer than the daemon's longest queue wait")
check(OpenRequests.heldNote(name: "Writer") == "Writer is waiting for room on this Mac · the answer will come", "the pill's line for a held turn")

// --- The list stays open while picking (#2093) ---

check(OpenRequests.opening(nil, as: .hover) == .hover, "hovering opens a hover list")
check(OpenRequests.opening(.pinned, as: .hover) == .pinned, "hovering never unpins a pinned list")
check(OpenRequests.opening(.hover, as: .pinned) == .pinned, "a click or ⌘⌥O pins a hover list")
check(OpenRequests.clicked(.hover) == .pinned, "a click inside a hover list pins it, so picking an agent never closes it")
check(OpenRequests.clicked(.pinned) == .pinned, "a pinned list stays pinned")
check(OpenRequests.clicked(nil) == nil, "a click on a hidden list opens nothing")
let pillBox = CGRect(x: 1000, y: 100, width: 284, height: 54)
let listBox = CGRect(x: 924, y: 162, width: 360, height: 300)
check(OpenRequests.keepsHover(pointer: CGPoint(x: 1100, y: 158), list: listBox, pill: pillBox),
      "in the 8 pt gap between pill and list: the hover list stays")
check(OpenRequests.keepsHover(pointer: CGPoint(x: 1100, y: 120), list: listBox, pill: pillBox)
        && OpenRequests.keepsHover(pointer: CGPoint(x: 1000, y: 400), list: listBox, pill: pillBox),
      "on the pill or on the list: it stays")
check(!OpenRequests.keepsHover(pointer: CGPoint(x: 600, y: 300), list: listBox, pill: pillBox)
        && !OpenRequests.keepsHover(pointer: CGPoint(x: 1100, y: 500), list: listBox, pill: pillBox),
      "away from both: it goes")

// --- AgentX upgrading or down (#2502) ---

var up = OpenRequests()
let kept = up.add(agentID: "pm", question: "are we on 300?", at: t0)
up.keptForUpgrade(kept, line: "AgentX is upgrading, back in about 5 minutes. Your message is kept.", at: at(1))
check(up.request(kept)?.phase == .thinking && up.request(kept)?.local == false && up.request(kept)?.isHeld == true,
      "kept by an upgrading daemon: still thinking, the daemon's to answer, shown as held")
check(up.request(kept)?.held?.contains("upgrading") == true, "the list says why it waits")

var down = OpenRequests()
let a = down.add(agentID: "pm", question: "first", at: t0)
let b = down.add(agentID: "coder", question: "second", at: at(2))
down.awaitDaemon(a, at: at(3))
down.awaitDaemon(b, at: at(4))
let c = down.add(agentID: "pm", question: "third", at: at(5))
check(down.request(c)?.phase == .waiting, "said while the first waits for AgentX: it waits too")
check(down.startNext(for: "pm", at: at(6)) == nil && down.startNext(for: "coder", at: at(6)) == nil,
      "nothing goes while AgentX is down")
check(down.request(a)?.clientKey != down.request(b)?.clientKey && (down.request(a)?.clientKey.count ?? 0) >= 8,
      "each message has its own client key")
let keyA = down.request(a)?.clientKey
check(down.daemonBack() == [a, b], "AgentX back: the waiting rows, oldest first")
check(down.daemonBack().isEmpty, "only once")
check(down.startNext(for: "pm", at: at(7)) == a && down.startNext(for: "coder", at: at(7)) == b,
      "the first said goes first for each agent")
check(down.request(a)?.clientKey == keyA, "the same key when sent again")
check(down.startNext(for: "pm", at: at(8)) == nil, "the third waits for the first's answer")
down.answered(a, at: at(9))
check(down.startNext(for: "pm", at: at(9)) == c, "then the third goes")

// #3562: a row's turn works on an AgentX request; the daemon sends its
// state and plan step. The row shows the step in the Hub Tasks words, and
// once the answer is heard its state word follows the request.
var plan = OpenRequests()
let p1 = plan.add(agentID: "pm", question: "ship the release", at: at(0))
plan.setKey(p1, "rplan0001")
plan.answered(p1, at: at(5))
func work(_ state: String, _ n: Int, _ stepState: String = "working") -> OpenRequests.Work {
    OpenRequests.Work(state: state, step: OpenRequests.Step(n: n, of: 4, name: "Release", state: stepState))
}
func remoteFor(_ w: OpenRequests.Work?, heard: Bool = false) -> OpenRequests.Remote {
    OpenRequests.Remote(key: "rplan0001", agentID: "pm", question: "ship the release", sentAt: at(0), since: at(5),
                        state: "answered", heard: heard, error: nil, work: w)
}
plan.sync([remoteFor(work("in_progress", 2))])
var row = plan.request(p1)!
check(OpenRequests.stage(row) == "Step 2 of 4 · Release", "the row shows its request's step, as Tasks words it")
check(!OpenRequests.stageBlocked(row), "a working step is not red")
check(OpenRequests.hubState(row) == .needs && OpenRequests.stateWords(row, now: at(9)) == "Waiting on you",
      "an answer not heard still waits on the owner")
check(OpenRequests.voiceOver(name: "PM", row, now: at(9)).contains("Step 2 of 4 · Release."), "VoiceOver reads the step")
plan.heard(p1)
row = plan.request(p1)!
check(OpenRequests.hubState(row) == .working && OpenRequests.stateWords(row, now: at(9)) == "Working",
      "heard, with the request still worked on: Working, not Done")
plan.sync([remoteFor(work("in_progress", 3, "blocked"), heard: true)])
row = plan.request(p1)!
check(OpenRequests.stage(row) == "Step 3 of 4 blocked · Release" && OpenRequests.stageBlocked(row),
      "the step moves with the plan; blocked is red")
plan.sync([remoteFor(work("waiting_other", 3), heard: true)])
check(OpenRequests.stateWords(plan.request(p1)!, now: at(9)) == "Waiting", "waiting on an agent: the Feed's word")
plan.sync([remoteFor(work("waiting_owner", 3), heard: true)])
check(OpenRequests.hubState(plan.request(p1)!) == .needs, "the request waits on the owner: Waiting on you")
plan.sync([remoteFor(OpenRequests.Work(state: "done"), heard: true)])
row = plan.request(p1)!
check(OpenRequests.stage(row) == nil && OpenRequests.hubState(row) == .done && OpenRequests.stateWords(row, now: at(9)) == "Done",
      "the request done: Done, no step")
plan.sync([remoteFor(nil, heard: true)])
check(OpenRequests.stage(plan.request(p1)!) == nil && OpenRequests.hubState(plan.request(p1)!) == .done,
      "no request behind the turn: as before")
plan.sync([remoteFor(OpenRequests.Work(state: "in_progress", step: OpenRequests.Step(n: 5, of: 4, name: "", state: "done")), heard: true)])
check(OpenRequests.stage(plan.request(p1)!) == "All 4 steps done", "every step done: said as Tasks says it")

if failures > 0 {
    print("\(failures) failed")
    exit(1)
}
print("all passed")
