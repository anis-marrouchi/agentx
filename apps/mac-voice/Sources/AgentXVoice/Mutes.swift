import Foundation

/// The two switches on the icon: the microphone and the speaker. Each is off
/// or on by itself. Pure words and rules; Muting below acts on them.
struct Mutes: Equatable {
    var mic = false
    /// nil until the daemon says: one from before this has no such switch,
    /// and then the icon does not offer it.
    var speaker: Bool?

    static let micOff = "Microphone is off"

    static func micTip(_ off: Bool) -> String { off ? "Turn the microphone on" : "Turn the microphone off" }
    static func speakerTip(_ off: Bool) -> String { off ? "Turn the speaker on" : "Turn the speaker off" }

    /// What the daemon now says of the speaker, against what is shown here.
    /// A daemon that restarted starts with the sound on: a speaker turned
    /// off here is turned off there again, or it would talk by itself.
    static func again(shown: Bool?, daemon: Bool?) -> Bool { shown == true && daemon == false }

    /// Should a hands-free window that has heard nothing yet close? Never
    /// while the microphone is off: nobody could have said anything.
    static func closes(muted: Bool, open: TimeInterval, patience: TimeInterval) -> Bool {
        !muted && open >= patience
    }
}
