import Foundation
import CoreGraphics

/// Pure sizing and time-limit rules for on-screen marks (#3776), kept free of
/// AppKit so `apps/mac-helper/test.sh` runs them without a window server.
enum AnnotateRules {
    /// Default lifetime in seconds for a large filled area (a whiteboard)
    /// when the caller gave no `fade`.
    static let defaultBoardFade: TimeInterval = 120
    /// A filled area covering at least this fraction of its display counts as
    /// a board and gets `defaultBoardFade`.
    static let boardScreenRatio: Double = 0.25
    /// Fallback area threshold (points²) when screen size is unavailable.
    static let boardMinArea: Double = 200_000

    /// True when a mark is a large filled area (a board) that can obscure the
    /// screen behind it.
    static func isBoard(
        kind: String,
        fill: Bool,
        width: Double,
        height: Double,
        screenWidth: Double? = nil,
        screenHeight: Double? = nil
    ) -> Bool {
        guard width > 0, height > 0 else { return false }
        let filled = ((kind == "rect" || kind == "ellipse") && fill) || kind == "highlight"
        guard filled else { return false }
        let area = width * height
        if let sw = screenWidth, let sh = screenHeight, sw > 0, sh > 0 {
            return area >= sw * sh * boardScreenRatio || area >= boardMinArea
        }
        return area >= boardMinArea
    }

    /// The fade timer (seconds) for a shape: keeps a positive `requestedFade`,
    /// otherwise gives a board `defaultBoardFade` so it cannot stay up forever.
    static func effectiveFade(
        kind: String,
        fill: Bool,
        width: Double,
        height: Double,
        screenWidth: Double? = nil,
        screenHeight: Double? = nil,
        requestedFade: Double
    ) -> TimeInterval {
        if requestedFade > 0 { return requestedFade }
        return isBoard(kind: kind, fill: fill, width: width, height: height,
                       screenWidth: screenWidth, screenHeight: screenHeight) ? defaultBoardFade : 0
    }

    /// Top-center origin for the overlay control bar inside a display's
    /// visible frame (AppKit coordinates, bottom-left origin).
    static func barOrigin(barSize: CGSize, visibleFrame: CGRect, margin: CGFloat = 12) -> CGPoint {
        let edge: CGFloat = 8
        let rawX = visibleFrame.midX - barSize.width / 2
        let rawY = visibleFrame.maxY - margin - barSize.height
        let x = max(visibleFrame.minX + edge, min(visibleFrame.maxX - edge - barSize.width, rawX))
        let y = max(visibleFrame.minY + edge, min(visibleFrame.maxY - edge - barSize.height, rawY))
        return CGPoint(x: x, y: y)
    }
}
