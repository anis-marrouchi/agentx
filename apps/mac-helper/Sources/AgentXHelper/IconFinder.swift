import CoreGraphics
import Foundation

/// Finds the icon-sized shapes in a picture of a window and names them
/// (#3806). A web page or a canvas may tell Accessibility nothing about its
/// buttons, so the places come from the picture itself.
struct IconFinder {
    struct Found: Equatable {
        let name: String
        let confidence: Double
        /// In points, from the picture's own top left.
        let box: CGRect
    }

    /// Shapes smaller or larger than this, in points, are not icons.
    static let smallest = 8, largest = 48
    /// A page of tiny pictures stops here: the largest shapes first.
    static let most = 400
    /// What is worth telling the caller at all. The caller decides what to
    /// press (`src/computer-use/icons.ts`).
    static let floor = 0.4

    let width: Int, height: Int, scale: Int
    private let px: [UInt8]

    /// `scale`: pixels per point.
    init?(_ image: CGImage, scale: Int) {
        width = image.width; height = image.height; self.scale = max(1, scale)
        var buf = [UInt8](repeating: 0, count: width * height * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { p in
            guard let ctx = CGContext(data: p.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
                                      bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            return true
        }
        guard ok, width > 8, height > 8 else { return nil }
        px = buf
    }

    /// The point grid with an edge in it: where a colour changes at once.
    private func edges() -> (on: [Bool], cols: Int, rows: Int) {
        let cols = width / scale, rows = height / scale, step = scale, row = width * 4
        var on = [Bool](repeating: false, count: cols * rows)
        px.withUnsafeBufferPointer { p in
            func far(_ a: Int, _ b: Int) -> Bool {
                max(abs(Int(p[a]) - Int(p[b])), abs(Int(p[a + 1]) - Int(p[b + 1])), abs(Int(p[a + 2]) - Int(p[b + 2]))) > 28
            }
            for y in 0..<(rows * scale - step) {
                for x in 0..<(cols * scale - step) {
                    let a = y * row + x * 4
                    if far(a, a + step * 4) || far(a, a + step * row) { on[(y / scale) * cols + x / scale] = true }
                }
            }
        }
        return (on, cols, rows)
    }

    /// Joined shapes, as boxes on the point grid. `reach`: how wide a gap
    /// still counts as one shape, so three lines are one menu icon.
    private static func shapes(_ on: [Bool], cols: Int, rows: Int, reach r: Int) -> [CGRect] {
        var seen = [Bool](repeating: false, count: on.count)
        var out: [CGRect] = [], stack: [Int] = []
        let span = 2 * r + 1
        for start in 0..<on.count where on[start] && !seen[start] {
            var x0 = cols, x1 = 0, y0 = rows, y1 = 0
            stack.append(start); seen[start] = true
            while let c = stack.popLast() {
                let x = c % cols, y = c / cols
                x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
                for ny in max(0, y - span)...min(rows - 1, y + span) {
                    for nx in max(0, x - span)...min(cols - 1, x + span) {
                        let n = ny * cols + nx
                        if on[n] && !seen[n] { seen[n] = true; stack.append(n) }
                    }
                }
            }
            let w = x1 - x0 + 1, h = y1 - y0 + 1
            guard max(w, h) >= smallest, max(w, h) <= largest, min(w, h) >= 2 else { continue }
            // Wider than an icon: a word, or one of a menu's three lines.
            guard w <= h * 4, h <= w * 6 else { continue }
            out.append(CGRect(x: x0, y: y0, width: w, height: h))
        }
        return out
    }

    /// Every place that may be an icon, both with and without joining
    /// parts that stand a little apart.
    func places() -> [CGRect] {
        let e = edges()
        var out: [CGRect] = []
        for r in [0, 1, 2] {
            for b in Self.shapes(e.on, cols: e.cols, rows: e.rows, reach: r) where !out.contains(b) { out.append(b) }
        }
        return Array(out.sorted { $0.width * $0.height > $1.width * $1.height }.prefix(Self.most))
    }

    /// How far each pixel in the box is from the colour around it, 0…1.
    func contrast(_ box: CGRect) -> (x: [Float], width: Int, height: Int)? {
        let margin = 2
        let x0 = max(0, Int(box.minX) * scale - margin), y0 = max(0, Int(box.minY) * scale - margin)
        let x1 = min(width, Int(box.maxX) * scale + margin), y1 = min(height, Int(box.maxY) * scale + margin)
        guard x1 - x0 > 4, y1 - y0 > 4 else { return nil }
        // The middle value of the rim, colour by colour.
        var rim: [[UInt8]] = [[], [], []]
        for y in y0..<y1 { for x in x0..<x1 where y == y0 || y == y1 - 1 || x == x0 || x == x1 - 1 {
            for c in 0..<3 { rim[c].append(px[(y * width + x) * 4 + c]) }
        } }
        let back = rim.map { Int($0.sorted()[$0.count / 2]) }
        // Large shapes are halved first, as the network never saw them big.
        let cut = max(1, (max(x1 - x0, y1 - y0) + 63) / 64)
        let w = (x1 - x0) / cut, h = (y1 - y0) / cut
        guard w > 1, h > 1 else { return nil }
        var out = [Float](repeating: 0, count: w * h)
        for y in 0..<h { for x in 0..<w {
            var sum = 0
            for j in 0..<cut { for i in 0..<cut {
                let a = ((y0 + y * cut + j) * width + x0 + x * cut + i) * 4
                sum += max(abs(Int(px[a]) - back[0]), abs(Int(px[a + 1]) - back[1]), abs(Int(px[a + 2]) - back[2]))
            } }
            out[y * w + x] = Float(sum) / Float(cut * cut) / 255
        } }
        return (out, w, h)
    }

    /// The icons it can put a name to, most certain first.
    func named(by net: IconNet, floor: Double = IconFinder.floor) -> [Found] {
        let all = places()
        var got = [Found?](repeating: nil, count: all.count)
        let lock = NSLock()
        DispatchQueue.concurrentPerform(iterations: all.count) { i in
            guard let c = contrast(all[i]), let x = IconNet.canon(c.x, width: c.width, height: c.height) else { return }
            let s = net.scores(x)
            guard let best = s.indices.max(by: { s[$0] < s[$1] }), net.names[best] != IconNet.other,
                  Double(s[best]) >= floor else { return }
            lock.lock(); got[i] = Found(name: net.names[best], confidence: Double(s[best]), box: all[i]); lock.unlock()
        }
        return Self.apart(got.compactMap { $0 })
    }

    /// One answer per place: of shapes inside one another, the surest.
    static func apart(_ all: [Found]) -> [Found] {
        var kept: [Found] = []
        for f in all.sorted(by: { $0.confidence > $1.confidence }) {
            let mid = CGPoint(x: f.box.midX, y: f.box.midY)
            if kept.contains(where: { $0.box.contains(mid) || f.box.contains(CGPoint(x: $0.box.midX, y: $0.box.midY)) }) { continue }
            kept.append(f)
        }
        return kept
    }
}
