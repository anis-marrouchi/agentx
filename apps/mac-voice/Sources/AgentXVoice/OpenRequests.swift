import CoreGraphics
import Foundation

/// The open-requests list (#1455): every question the widget has sent, from
/// the moment it goes until it has been heard.
///
/// Sending no longer holds the pill. A request runs on its own, its answer
/// waits as "not heard", and the owner picks it from the list to hear it.
/// One /ask per agent at a time stays the rule: a second request for an
/// agent that is still thinking waits behind the first and goes when it
/// answers.
///
/// The daemon keeps the list too (GET /voice/requests): each row has its
/// daemon id (`key`), so it survives a restart of the app or the daemon,
/// and heard on one client is heard on all of them. `sync` merges what the
/// daemon says into what the app holds.
///
/// Kept free of AppKit and SwiftUI so the tests can check it without a
/// window. The answers themselves live with the app; this holds what the
/// list and the pill show.
struct OpenRequests {
    /// Where a request is.
    enum Phase: Equatable {
        /// Behind another request for the same agent.
        case waiting
        /// Asked; the agent is working on it.
        case thinking
        /// The answer is back.
        case answered
        /// The agent could not answer, and why, in words.
        case failed(String)
    }

    struct Request: Equatable, Identifiable {
        let id: Int
        let agentID: String
        /// The words as heard: the last ones asked, after a follow-up.
        var question: String
        let sentAt: Date
        var phase: Phase
        /// When it started thinking, or when its answer came back.
        var since: Date
        /// Played or opened: its answer, or why it failed, has been seen.
        var heard = false
        /// Its id on the daemon; nil until the daemon has it, or when the
        /// daemon could not be reached.
        var key: String? = nil
        /// Run by this app: its /ask is ours, so the daemon's word on its
        /// state waits for that answer. A row found on the daemon is not.
        var local = true
        /// A follow-up spoken while it was thinking: asked as soon as the
        /// answer is back.
        var pending: String? = nil
        /// From the daemon while it thinks: why its turn has not started
        /// yet (the computer has no room). Nil once the turn runs.
        var held: String? = nil
        /// This app's own id for the message, sent with it to the daemon:
        /// sent again after the daemon was down, it is still one row (#2502).
        var clientKey: String = UUID().uuidString
        /// The daemon could not be reached: the words wait here and go
        /// once AgentX answers again, oldest first (#2502).
        var awaitsDaemon = false
        /// The AgentX request its turn works on, from the daemon (#3562):
        /// its state and plan step. Nil: none, or not known yet.
        var work: Work? = nil

        /// Thinking, but its turn has not started: it waits for room.
        var isHeld: Bool { phase == .thinking && held != nil }

        /// An answer or a failure the owner has not seen yet.
        var isNew: Bool {
            switch phase {
            case .answered, .failed: return !heard
            case .waiting, .thinking: return false
            }
        }

        /// Still with the agent.
        var isOpen: Bool { phase == .waiting || phase == .thinking }
    }

    /// Oldest first, which is the order they were sent in.
    private(set) var requests: [Request] = []
    private var nextID = 1

    /// Heard requests kept in the list; the oldest heard ones leave by
    /// themselves, as they do on the daemon (voice-requests-api.ts).
    static let keptHeard = 8

    func request(_ id: Int) -> Request? { requests.first { $0.id == id } }

    /// Add a request. It thinks at once, or waits when its agent already has
    /// one out. Returns its id.
    @discardableResult
    mutating func add(agentID: String, question: String, at now: Date) -> Int {
        let busy = requests.contains { $0.agentID == agentID && $0.isOpen }
        let id = nextID
        nextID += 1
        requests.append(Request(id: id, agentID: agentID, question: question, sentAt: now,
                                phase: busy ? .waiting : .thinking, since: now))
        return id
    }

    // MARK: Following up

    /// What a follow-up does to its row.
    enum Follow: Equatable {
        /// Ask again now, with the new words.
        case ask
        /// Wait behind another request for the same agent.
        case waits
        /// Go once the answer it is thinking about is back.
        case after
    }

    /// A follow-up spoken with this row picked: it continues the row; no
    /// new row is added. A row done (answered or failed) asks again with
    /// these words, not heard, or waits when its agent has another request
    /// out. A row waiting its turn takes the words into the question not
    /// asked yet. A row thinking keeps them for when its answer is back,
    /// and that answer is not played (as when the owner talks over a turn).
    /// Nil when the row is gone.
    mutating func follow(_ id: Int, with words: String, at now: Date) -> Follow? {
        guard let i = requests.firstIndex(where: { $0.id == id }) else { return nil }
        switch requests[i].phase {
        case .waiting:
            requests[i].question += " " + words
            return .waits
        case .thinking:
            requests[i].pending = requests[i].pending.map { $0 + " " + words } ?? words
            return .after
        case .answered, .failed:
            let agent = requests[i].agentID
            let busy = requests.contains { $0.id != id && $0.agentID == agent && $0.isOpen }
            requests[i].question = words
            requests[i].phase = busy ? .waiting : .thinking
            requests[i].since = now
            requests[i].heard = false
            requests[i].local = true
            requests[i].held = nil
            return busy ? .waits : .ask
        }
    }

    /// The answer is back on a row with a follow-up kept: the follow-up is
    /// its question now and it thinks again. False when none was kept.
    mutating func takePending(_ id: Int, at now: Date) -> Bool {
        guard let i = requests.firstIndex(where: { $0.id == id }), let words = requests[i].pending else { return false }
        requests[i].question = words
        requests[i].pending = nil
        requests[i].phase = .thinking
        requests[i].since = now
        requests[i].held = nil
        return true
    }

    /// The answer came back.
    mutating func answered(_ id: Int, at now: Date) {
        update(id) { $0.phase = .answered; $0.since = now; $0.held = nil }
    }

    /// The agent could not answer.
    mutating func failed(_ id: Int, reason: String, at now: Date) {
        update(id) { $0.phase = .failed(reason); $0.since = now; $0.held = nil }
    }

    /// The daemon kept the row during an upgrade (#2502): the next daemon
    /// runs it, so the answer is the daemon's to report, through `sync`.
    mutating func keptForUpgrade(_ id: Int, line: String, at now: Date) {
        update(id) { $0.phase = .thinking; $0.since = now; $0.local = false; $0.held = line }
    }

    /// The daemon could not be reached: the row waits here until it is back.
    mutating func awaitDaemon(_ id: Int, at now: Date) {
        update(id) { $0.phase = .waiting; $0.since = now; $0.held = nil; $0.awaitsDaemon = true }
    }

    /// AgentX answers again: rows that waited for it may go. Their ids,
    /// oldest first.
    mutating func daemonBack() -> [Int] {
        var ids: [Int] = []
        for i in requests.indices where requests[i].awaitsDaemon {
            requests[i].awaitsDaemon = false
            ids.append(requests[i].id)
        }
        return ids
    }

    /// The oldest request waiting for `agentID`, now thinking, if there is
    /// one and nothing else for that agent is. This app runs it. A row
    /// waiting for the daemon to come back does not go yet.
    mutating func startNext(for agentID: String, at now: Date) -> Int? {
        guard !requests.contains(where: { $0.agentID == agentID && $0.phase == .thinking }),
              !requests.contains(where: { $0.agentID == agentID && $0.awaitsDaemon }),
              let i = requests.firstIndex(where: { $0.agentID == agentID && $0.phase == .waiting }) else { return nil }
        requests[i].phase = .thinking
        requests[i].since = now
        requests[i].local = true
        return requests[i].id
    }

    /// Played, or opened. The oldest heard requests beyond `keptHeard` leave.
    mutating func heard(_ id: Int) {
        update(id) { $0.heard = true }
        let heard = requests.filter { $0.heard && !$0.isOpen }
        if heard.count > Self.keptHeard {
            let gone = Set(heard.prefix(heard.count - Self.keptHeard).map(\.id))
            requests.removeAll { gone.contains($0.id) }
        }
    }

    /// The daemon took the row's words for something else (the floor
    /// holder's sound). A follow-up kept while it thought is the owner's own
    /// words, so it is not lost: the row asks it now and stays. With none
    /// kept, the row leaves. True when the row asks again.
    mutating func dropped(_ id: Int, at now: Date) -> Bool {
        if takePending(id, at: now) { return true }
        remove(id)
        return false
    }

    /// Gone without a trace: the daemon took the words for something else.
    mutating func remove(_ id: Int) {
        requests.removeAll { $0.id == id }
    }

    /// The daemon has the request under `key`.
    mutating func setKey(_ id: Int, _ key: String) {
        update(id) { $0.key = key }
    }

    func request(key: String) -> Request? { requests.first { $0.key == key } }

    // MARK: Closing

    /// Close a row: it leaves the list. Returned so Undo can put it back.
    @discardableResult
    mutating func close(_ id: Int) -> Request? {
        guard let r = request(id) else { return nil }
        requests.removeAll { $0.id == id }
        return r
    }

    /// Undo a close: the row goes back to its place, by when it was sent.
    mutating func restore(_ r: Request) {
        guard request(r.id) == nil else { return }
        let at = requests.firstIndex { $0.sentAt > r.sentAt } ?? requests.endIndex
        requests.insert(r, at: at)
    }

    /// "Close heard": every heard answer and every failure leaves.
    @discardableResult
    mutating func closeHeard() -> [Request] {
        let gone = requests.filter { r in
            if case .failed = r.phase { return true }
            return r.phase == .answered && r.heard
        }
        let ids = Set(gone.map(\.id))
        requests.removeAll { ids.contains($0.id) }
        return gone
    }

    /// What closing a row asks first: a row still with its agent asks
    /// whether to let it finish or stop it; anything else closes at once.
    static func closeNeedsConfirm(_ r: Request) -> Bool { r.phase == .thinking }

    // MARK: The daemon's list

    /// The AgentX request a voice turn works on (GET /voice/requests
    /// `work`, #3562): what the Hub's Feed and Tasks show for it.
    struct Work: Equatable {
        /// The request's state: "in_progress", "waiting_owner",
        /// "waiting_other", "needs_attention", "done", "declined", "dropped".
        let state: String
        /// Its current plan step while open; nil without a plan.
        var step: Step? = nil

        var isOpen: Bool { ["in_progress", "waiting_owner", "waiting_other", "needs_attention"].contains(state) }
    }

    /// A plan step, as src/hub/tasks.ts TaskStep: its place (1-based)
    /// among `of` steps; `n` past `of` once every step is done.
    struct Step: Equatable {
        let n: Int
        let of: Int
        let name: String
        let state: String
    }

    /// One row of GET /voice/requests.
    struct Remote: Equatable {
        let key: String
        let agentID: String
        let question: String
        let sentAt: Date
        let since: Date
        /// "waiting", "thinking", "answered" or "failed".
        let state: String
        let heard: Bool
        let error: String?
        /// Why its turn has not started yet, while it thinks.
        var held: String? = nil
        /// The AgentX request its turn works on (#3562).
        var work: Work? = nil

        var phase: Phase {
            switch state {
            case "waiting": return .waiting
            case "answered": return .answered
            case "failed": return .failed(error ?? "Something went wrong.")
            default: return .thinking
            }
        }
    }

    /// Merge the daemon's open rows. A row heard elsewhere is heard here,
    /// and one continued elsewhere has its new words and is not heard; a
    /// row the daemon no longer lists was closed elsewhere and leaves; a
    /// row only the daemon has (after the app restarted) joins. The state
    /// of a row this app is running is the app's until its /ask answers.
    /// Rows the daemon doesn't have yet (no key) are left alone. Returns
    /// the ids that joined.
    @discardableResult
    mutating func sync(_ remote: [Remote]) -> [Int] {
        let byKey = Dictionary(remote.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        requests.removeAll { r in r.key.map { byKey[$0] == nil } ?? false }
        for i in requests.indices {
            guard let key = requests[i].key, let theirs = byKey[key] else { continue }
            if theirs.heard { requests[i].heard = true }
            // The request's own state and step are the daemon's, always.
            requests[i].work = theirs.work
            // Held or not is the daemon's to say, for a row this app runs
            // too: its /ask is still open while the turn waits for room.
            if requests[i].phase == .thinking, theirs.state == "thinking" { requests[i].held = theirs.held }
            guard !requests[i].local else { continue }
            if requests[i].phase != theirs.phase {
                requests[i].phase = theirs.phase
                requests[i].since = theirs.since
            }
            // Continued on another client: its new words, not heard.
            requests[i].question = theirs.question
            requests[i].heard = theirs.heard
        }
        var joined: [Int] = []
        for theirs in remote where request(key: theirs.key) == nil {
            let id = nextID
            nextID += 1
            restore(Request(id: id, agentID: theirs.agentID, question: theirs.question, sentAt: theirs.sentAt,
                            phase: theirs.phase, since: theirs.since, heard: theirs.heard,
                            key: theirs.key, local: false, held: theirs.state == "thinking" ? theirs.held : nil,
                            work: theirs.work))
            joined.append(id)
        }
        return joined
    }

    /// This app runs a row it found on the daemon (one waiting its turn).
    mutating func adopt(_ id: Int) {
        update(id) { $0.local = true }
    }

    private mutating func update(_ id: Int, _ change: (inout Request) -> Void) {
        guard let i = requests.firstIndex(where: { $0.id == id }) else { return }
        change(&requests[i])
    }

    // MARK: For the pill

    /// Answers and failures not seen yet: the "1 new" on the pill.
    var newCount: Int { requests.filter(\.isNew).count }

    /// Agents with an answer waiting to be heard.
    var readyAgents: [String] { agents { $0.phase == .answered && !$0.heard } }

    /// Agents whose request failed, not seen yet.
    var failedAgents: [String] {
        agents {
            if case .failed = $0.phase { return !$0.heard }
            return false
        }
    }

    /// Requests waiting behind another, per agent.
    var waiting: [String: Int] {
        requests.filter { $0.phase == .waiting }.reduce(into: [:]) { $0[$1.agentID, default: 0] += 1 }
    }

    private func agents(_ test: (Request) -> Bool) -> [String] {
        var seen = Set<String>()
        return requests.filter(test).map(\.agentID).filter { seen.insert($0).inserted }
    }

    /// The rows in the order drawn: by when each was sent, the newest next
    /// to the pill. Rows never move when a state changes. With `agentID`,
    /// that agent's rows only.
    func rows(newestLast: Bool, agentID: String? = nil) -> [Request] {
        let mine = agentID.map { a in requests.filter { $0.agentID == a } } ?? requests
        return newestLast ? mine : mine.reversed()
    }

    // MARK: Grouped by agent

    /// Up to this many rows the list is flat; past it, one row per agent.
    static let flatUpTo = 5

    var grouped: Bool { requests.count > Self.flatUpTo }

    /// One agent's rows, as one row of the grouped list.
    struct Group: Equatable {
        let agentID: String
        /// Oldest first.
        let requests: [Request]

        /// Stable while any of its rows stays, and never a request's id:
        /// the negative of its oldest row's.
        var id: Int { -(requests.map(\.id).min() ?? 0) }
        var newCount: Int { requests.filter(\.isNew).count }
        var latest: Request { requests.max { $0.sentAt < $1.sentAt }! }
    }

    /// One group per agent, ordered by its newest row, the newest next to
    /// the pill.
    func groups(newestLast: Bool) -> [Group] {
        var order: [String] = []
        var byAgent: [String: [Request]] = [:]
        for r in requests {
            if byAgent[r.agentID] == nil { order.append(r.agentID) }
            byAgent[r.agentID, default: []].append(r)
        }
        let groups = order.map { Group(agentID: $0, requests: byAgent[$0]!) }
            .sorted { $0.latest.sentAt < $1.latest.sentAt }
        return newestLast ? groups : groups.reversed()
    }

    /// A group's state, after the agent's name: what most needs the owner
    /// first. "2 new", "Working", else how many. The words are the Hub
    /// side menu's (StateWords.swift, #2101 R11).
    static func groupState(_ g: Group) -> String {
        if g.newCount > 0 { return newBadge(g.newCount) }
        if g.requests.contains(where: { $0.phase == .thinking || $0.phase == .waiting }) { return HubState.working.word }
        return requestsCount(g.requests.count)
    }

    /// A group's state as the side menu draws it: the state that most needs
    /// the owner, in haGroups order.
    static func groupHubState(_ g: Group) -> HubState {
        let states = Set(g.requests.map(hubState))
        return HubState.allCases.first(where: states.contains) ?? .idle
    }

    /// "1 request", "4 requests".
    static func requestsCount(_ n: Int) -> String { "\(n) request\(n == 1 ? "" : "s")" }

    /// What VoiceOver reads for a group row.
    static func groupVoiceOver(name: String, _ g: Group) -> String {
        "\(name). \(requestsCount(g.requests.count)). \(groupState(g)). Last asked: \(flatLower(g.latest.question))."
    }

    // MARK: Words

    /// The first words of a request, for its row: one line, capitalised,
    /// cut at a word with "…" when longer than `max` characters.
    static func firstWords(_ text: String, max: Int = 48) -> String {
        let flat = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        var words = flat.prefix(1).uppercased() + flat.dropFirst()
        guard words.count > max else { return words }
        let cut = words.prefix(max)
        let end = cut.lastIndex(of: " ").map { cut[..<$0] } ?? cut
        words = String(end).trimmingCharacters(in: CharacterSet(charactersIn: " ,.;:")) + "…"
        return words
    }

    /// "0:20", "1:12", "12:05".
    static func clock(_ seconds: Int) -> String {
        let s = max(0, seconds)
        return "\(s / 60):" + String(format: "%02d", s % 60)
    }

    /// How long ago, for the row's corner: "now", "2 min", "3 h".
    static func ago(_ seconds: Int) -> String {
        let s = max(0, seconds)
        if s < 60 { return "now" }
        if s < 3600 { return "\(s / 60) min" }
        return "\(s / 3600) h"
    }

    /// A request's state in the Hub side menu's terms (#2101 R11): an
    /// answer not heard waits on the owner. A heard one follows the AgentX
    /// request its turn works on (#3562), and is done when there is none.
    static func hubState(_ r: Request) -> HubState {
        switch r.phase {
        case .waiting, .thinking: return .working
        case .answered: return r.heard ? (r.work.map { workState($0.state).hub } ?? .done) : .needs
        case .failed: return .failed
        }
    }

    /// An AgentX request's state, drawn and worded as the Hub Feed does
    /// (wall-feed-model.ts fdStates): Working, Waiting on you, Waiting,
    /// Failed, Done, Cancelled. "Waiting" (on an agent) and "Cancelled"
    /// have no side menu state: they take the quiet one's icon.
    static func workState(_ state: String) -> (hub: HubState, word: String) {
        switch state {
        case "in_progress": return (.working, HubState.working.word)
        case "waiting_owner": return (.needs, HubState.needs.word)
        case "waiting_other": return (.idle, "Waiting")
        case "needs_attention": return (.failed, HubState.failed.word)
        case "declined", "dropped": return (.idle, "Cancelled")
        default: return (.done, HubState.done.word)
        }
    }

    /// The stage of the request a row's turn works on, in the Hub Tasks
    /// page's words (src/hub/tasks.ts stepStage, #3562): "Step 2 of 4 ·
    /// Release", "Step 2 of 4 blocked · Release", "All 4 steps done". Nil:
    /// no open request, or no plan.
    static func stage(_ r: Request) -> String? {
        guard let w = r.work, w.isOpen, let s = w.step, s.of > 0 else { return nil }
        if s.n > s.of { return s.of == 1 ? "The one step is done" : "All \(s.of) steps done" }
        return "Step \(s.n) of \(s.of)" + (s.state == "blocked" ? " blocked" : "") + (s.name.isEmpty ? "" : " · " + s.name)
    }

    /// The stage is blocked: drawn in red, as on the Hub.
    static func stageBlocked(_ r: Request) -> Bool {
        stage(r) != nil && r.work?.step?.state == "blocked"
    }

    /// The row's state, after the agent's name: the side menu's word
    /// (StateWords.swift), a working row's clock, and why it has not
    /// started when it has not. "Working 1:12", "Waiting on you", "Done".
    static func stateWords(_ r: Request, now: Date) -> String {
        let word = hubState(r).word
        switch r.phase {
        case .waiting: return word + " · waits its turn"
        case .thinking:
            return word + " " + clock(Int(now.timeIntervalSince(r.since))) + (r.isHeld ? " · waits for room" : "")
        case .answered: return r.heard ? (r.work.map { workState($0.state).word } ?? word) : word
        case .failed: return word
        }
    }

    /// What VoiceOver reads for a row. The actions (Listen, Show) are the
    /// row's own and are read after it.
    static func voiceOver(name: String, _ r: Request, now: Date) -> String {
        let word = hubState(r).word
        let state: String
        switch r.phase {
        case .waiting: state = word + ", waiting its turn"
        case .thinking:
            let s = Int(now.timeIntervalSince(r.since))
            let held = r.isHeld ? ", waiting for room on this computer" : ""
            state = word + (s < 60 ? "" : ", \(s / 60) minute\(s / 60 == 1 ? "" : "s")") + held
        case .answered: state = r.heard ? (r.work.map { workState($0.state).word } ?? word) + ", heard" : word + ", answer not heard"
        case .failed: state = r.heard ? word : word + ", not seen"
        }
        let asked = flatLower(r.question)
        let s = Int(now.timeIntervalSince(r.sentAt))
        let when = s < 60 ? "Just now" : s < 3600 ? "\(s / 60) minute\(s / 60 == 1 ? "" : "s") ago" : "\(s / 3600) hour\(s / 3600 == 1 ? "" : "s") ago"
        let stageLine = Self.stage(r).map { " \($0)." } ?? ""
        return "\(name). \(state).\(stageLine) You asked: \(asked). \(when)."
    }

    private static func flatLower(_ text: String) -> String {
        let flat = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let trimmed = flat.trimmingCharacters(in: CharacterSet(charactersIn: " .?!"))
        return trimmed.prefix(1).lowercased() + trimmed.dropFirst()
    }

    /// "1 new", "3 new".
    static func newBadge(_ count: Int) -> String { "\(count) new" }

    /// The pill's line just after a request goes.
    static let sentNote = "Sent. Ask the next one"

    /// The pill's line when an answer comes back and waits.
    static func readyNote(name: String) -> String { "\(name) answered · hover or ⌘⌥O to hear it" }

    /// The longest an /ask is waited for: the daemon's longest queue wait
    /// (60 minutes by default) plus a long turn.
    static let askTimeout: TimeInterval = 4 * 3600

    /// The pill's line when a request's turn cannot start yet: the
    /// computer has no room. It is not a failure; the answer still comes.
    static func heldNote(name: String) -> String { "\(name) is waiting for room on this Mac · the answer will come" }

    /// Rows held in `now` that were not held in `before`.
    static func newlyHeld(before: [Request], now: [Request]) -> [Request] {
        now.filter { r in r.isHeld && !(before.first { $0.id == r.id }?.isHeld ?? false) }
    }

    /// The pill's line when a request fails.
    static func failedNote(name: String) -> String { "\(name) couldn’t answer · ⌘⌥O to see why" }

    /// How long those lines stay before the pill goes back to its own.
    static let noteSeconds: TimeInterval = 4

    /// The pill's line after a follow-up: it went into the picked row.
    static let followNote = "Added to the same request"

    /// The pill's line once a row is picked: the next words go to its agent
    /// and continue that conversation.
    static func continueNote(name: String) -> String { "\(name) · Hold ⌥Space to continue it" }

    /// The line after a close, with Undo beside it.
    static func closedNote(name: String) -> String { "Closed \(name)’s request" }

    /// How long Undo stays after a close.
    static let undoSeconds: TimeInterval = 5

    /// The confirm a thinking row turns into when closed.
    static func stillThinking(name: String) -> String { "\(name) is still thinking" }
    static let letItFinish = "Close, let it finish"
    static func stopAgent(name: String) -> String { "Stop \(name)" }
    static let keep = "Keep"

    // MARK: Failed, loading, unreachable

    /// Under a failed row once picked: the same words to the same agent.
    static let askAgain = "Ask again"

    /// The list while the daemon does not answer.
    static let unreachableTitle = "Can’t reach AgentX on this Mac"
    static let unreachableBody = "Your open requests are kept by AgentX and come back when it answers. Trying again every few seconds."

    /// The pill's line when the daemon stops answering.
    static let unreachableNote = "AgentX isn’t answering · Requests come back when it does"
    /// Said when a message cannot reach the daemon (#2502).
    static let restartingLine = "AgentX is restarting. Your message is kept and goes as soon as it is back."

    /// The list shows placeholder rows only when the daemon has not
    /// answered the first read after this long.
    static let loadingAfter: TimeInterval = 0.5

    // MARK: Picking a row

    enum Pick: Equatable {
        /// Play the answer and show its text: it is heard from now on.
        case listen
        /// Show the text again; Listen again plays it.
        case show
        /// Say why it failed.
        case reason(String)
        /// Still with the agent: nothing to hear yet.
        case nothing
    }

    static func pick(_ r: Request) -> Pick {
        switch r.phase {
        case .waiting, .thinking: return .nothing
        case .answered: return r.heard ? .show : .listen
        case .failed(let why): return .reason(why)
        }
    }

    /// The row selected after ↑ (`delta` -1) or ↓ (+1), from `selected`,
    /// in `ids` as drawn top to bottom. Nothing selected: ↓ takes the top
    /// row and ↑ the bottom one. It stops at either end.
    static func move(_ selected: Int?, by delta: Int, in ids: [Int]) -> Int? {
        guard !ids.isEmpty else { return nil }
        guard let selected, let i = ids.firstIndex(of: selected) else {
            return delta < 0 ? ids.last : ids.first
        }
        return ids[min(max(i + delta, 0), ids.count - 1)]
    }

    /// The row selected when the list opens from the keyboard: the oldest
    /// answer not heard yet, else the newest, next to the pill.
    var firstSelection: Int? {
        requests.first(where: \.isNew)?.id ?? requests.last?.id
    }

    // MARK: How the list stays open (#2093)

    /// How the list was opened.
    enum ListMode: Equatable {
        /// By hovering the pill: goes when the pointer leaves both.
        case hover
        /// By a click, the shortcut, or a click inside a hover list: stays
        /// until a row is played, Esc, or a click elsewhere.
        case pinned
    }

    /// The list asked to open as `asked` while it is `current` (nil:
    /// hidden). Hovering never unpins a pinned list.
    static func opening(_ current: ListMode?, as asked: ListMode) -> ListMode {
        current == .pinned ? .pinned : asked
    }

    /// A click inside the list: an open list is pinned from then on, so
    /// picking an agent, going back, or the list changing size under the
    /// pointer never closes it.
    static func clicked(_ current: ListMode?) -> ListMode? {
        current == nil ? nil : .pinned
    }

    /// A hover list stays while the pointer is on the pill, on the list,
    /// or between them: the box around both covers the gap.
    static func keepsHover(pointer: CGPoint, list: CGRect, pill: CGRect) -> Bool {
        list.union(pill).contains(pointer)
    }
}
