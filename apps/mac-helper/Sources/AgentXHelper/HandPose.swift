import Foundation

/// Rock, paper or scissors from hand landmarks (#3458). Pure: no Vision, no
/// camera, so it is tested with plain points.
///
/// A finger counts as extended when its tip is clearly farther from the
/// wrist than its middle joint. That holds for any hand angle and size,
/// unlike a test on screen height. The thumb is counted for the report but
/// never decides the move: it lies across the palm in rock and sticks out
/// in paper and scissors alike.
enum HandPose {

    struct Point {
        let x: Double
        let y: Double
        /// Vision's confidence for this joint, 0 to 1.
        let confidence: Double
    }

    enum Move: String { case rock, paper, scissors, unsure }

    struct Reading {
        let move: Move
        /// Extended fingers out of five, thumb included.
        let fingers: Int
        /// The lowest joint confidence among the joints used, 0 to 1.
        let confidence: Double
    }

    /// Joints Vision must name for a reading; any missing one is `unsure`.
    static let joints = ["wrist", "thumbTip", "thumbIP", "indexMCP",
                         "indexPIP", "indexTip", "middlePIP", "middleTip",
                         "ringPIP", "ringTip", "littlePIP", "littleTip"]

    /// A tip must be this much farther from the wrist than the joint under
    /// it to count as extended; a curled finger's tip folds back near it.
    static let reach = 1.15
    /// Below this, a joint is a guess and the reading is `unsure`.
    static let minConfidence = 0.3

    static func read(_ p: [String: Point]) -> Reading {
        guard let wrist = p["wrist"], joints.allSatisfy({ p[$0] != nil }) else {
            return Reading(move: .unsure, fingers: 0, confidence: 0)
        }
        let used = joints.compactMap { p[$0]?.confidence }
        let confidence = used.min() ?? 0
        func d(_ a: Point, _ b: Point) -> Double { hypot(a.x - b.x, a.y - b.y) }
        func extended(_ tip: String, over joint: String) -> Bool {
            d(p[tip]!, wrist) > d(p[joint]!, wrist) * reach
        }
        let index = extended("indexTip", over: "indexPIP")
        let middle = extended("middleTip", over: "middlePIP")
        let ring = extended("ringTip", over: "ringPIP")
        let little = extended("littleTip", over: "littlePIP")
        // The thumb is judged from the base of the index finger, not the wrist.
        let thumb = d(p["thumbTip"]!, p["indexMCP"]!) > d(p["thumbIP"]!, p["indexMCP"]!) * reach
        let fingers = [thumb, index, middle, ring, little].filter { $0 }.count

        let move: Move
        switch (index, middle, ring, little) {
        case (false, false, false, false): move = .rock
        case (true, true, true, true): move = .paper
        case (true, true, false, false): move = .scissors
        default: move = .unsure
        }
        guard confidence >= minConfidence else { return Reading(move: .unsure, fingers: fingers, confidence: confidence) }
        return Reading(move: move, fingers: fingers, confidence: confidence)
    }
}
