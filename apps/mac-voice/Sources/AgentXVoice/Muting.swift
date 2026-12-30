import Foundation

/// Turns the microphone and the speaker off and on. The microphone is this
/// app's own; the speaker is the daemon's, whose queue goes on in time
/// without sound, so the words and drawings that follow it do too.
@MainActor
final class Muting {
    private(set) var state = Mutes() {
        didSet { if state != oldValue { onChange?(state) } }
    }
    var onChange: ((Mutes) -> Void)?
    /// A switch in flight: what the daemon said meanwhile is older than it.
    private var switching = 0

    func toggleMic() {
        state.mic.toggle()
        Log.info("microphone: \(state.mic ? "off" : "on")")
    }

    func toggleSpeaker() {
        guard let off = state.speaker else { return }
        setSpeaker(!off)
    }

    private func setSpeaker(_ off: Bool) {
        state.speaker = off
        switching += 1
        Task {
            let done = await AgentClient.muteSpeaker(off)
            switching -= 1
            Log.info("speaker: \(off ? "off" : "on")\(done ? "" : ", but the daemon did not take it")")
            // Not taken: show what is true.
            if !done { state.speaker = !off }
        }
    }

    /// The app quits: turn the speaker on again, and wait a moment for it.
    func leave() {
        guard state.speaker == true else { return }
        let sent = DispatchSemaphore(value: 0)
        Task.detached {
            _ = await AgentClient.muteSpeaker(false)
            sent.signal()
        }
        _ = sent.wait(timeout: .now() + 1)
    }

    /// Ask the daemon, at launch and every few seconds after.
    func check() async {
        guard switching == 0, let queue = await AgentClient.queueState(), switching == 0 else { return }
        if Mutes.again(shown: state.speaker, daemon: queue.muted) { setSpeaker(true) } else { state.speaker = queue.muted }
    }
}
