import Accelerate
import Foundation

/// Names a small picture of an icon ("gear", "star", "three lines") on this
/// Mac, for buttons that say nothing about themselves (#3806).
///
/// A small network trained by `apps/mac-helper/icon-model/train.py` on
/// openly licensed icon sets. The weights sit next to the helper in its
/// Resources: one line of JSON (names and layer sizes), then half floats.
/// Plain Accelerate, so it runs the same on Intel and on macOS 12.
final class IconNet {
    /// The side of the picture the network reads.
    static let side = 48
    /// The name for "an icon, or not one, that I do not know".
    static let other = "other"

    private struct Head: Decodable { let names: [String]; let first: Int; let blocks: [[Int]] }

    let names: [String]
    private let first: Int
    private let blocks: [[Int]]
    private let w: [Float]

    init?(data: Data) {
        guard let nl = data.firstIndex(of: 0x0A),
              let head = try? JSONDecoder().decode(Head.self, from: data[data.startIndex..<nl]) else { return nil }
        let body = Data(data[(nl + 1)...])
        let count = body.count / 2
        var need = head.first * 10, last = head.first
        for b in head.blocks {
            guard b.count == 3, b[0] == last else { return nil }
            need += b[0] * 10 + b[0] * b[1] + b[1]
            last = b[1]
        }
        need += (last + 1) * head.names.count
        guard count == need else { return nil }
        var out = [Float](repeating: 0, count: count)
        var raw = [UInt8](body)
        let ok: Bool = raw.withUnsafeMutableBytes { src in
            out.withUnsafeMutableBytes { dst in
                var a = vImage_Buffer(data: src.baseAddress!, height: 1, width: vImagePixelCount(count), rowBytes: count * 2)
                var b = vImage_Buffer(data: dst.baseAddress!, height: 1, width: vImagePixelCount(count), rowBytes: count * 4)
                return vImageConvert_Planar16FtoPlanarF(&a, &b, 0) == kvImageNoError
            }
        }
        guard ok else { return nil }
        names = head.names; first = head.first; blocks = head.blocks; w = out
    }

    /// The weights inside the app bundle, read once.
    static let shared: IconNet? = Bundle.main.url(forResource: "icons", withExtension: "bin")
        .flatMap { try? Data(contentsOf: $0) }.flatMap { IconNet(data: $0) }

    /// 3x3, one filter per channel (or from the single input channel), padding 1.
    private static func conv3(_ x: [Float], from inputs: Int, to channels: Int, side n: Int, stride s: Int,
                              _ w: UnsafePointer<Float>) -> [Float] {
        let m = (n + s - 1) / s
        // A zero border all round, so the inner loop has no edges to check.
        let p = n + 2
        var pad = [Float](repeating: 0, count: p * p)
        var out = [Float](repeating: 0, count: channels * m * m)
        for c in 0..<channels {
            if c < inputs { for y in 0..<n { for i in 0..<n { pad[(y + 1) * p + i + 1] = x[c * n * n + y * n + i] } } }
            let k = w + c * 9, bias = w[channels * 9 + c]
            pad.withUnsafeBufferPointer { q in
                for y in 0..<m {
                    for i in 0..<m {
                        let a = y * s * p + i * s, b = a + p, d = b + p
                        var v = bias + k[0] * q[a] + k[1] * q[a + 1] + k[2] * q[a + 2]
                        v += k[3] * q[b] + k[4] * q[b + 1] + k[5] * q[b + 2]
                        v += k[6] * q[d] + k[7] * q[d + 1] + k[8] * q[d + 2]
                        out[c * m * m + y * m + i] = max(0, v)
                    }
                }
            }
        }
        return out
    }

    /// How sure it is of each name, 0…1, adding up to 1.
    func scores(_ picture: [Float]) -> [Float] {
        w.withUnsafeBufferPointer { buf in
            var p = buf.baseAddress!
            var x = Self.conv3(picture, from: 1, to: first, side: Self.side, stride: 2, p)
            p += first * 10
            var n = (Self.side + 1) / 2
            for b in blocks {
                let (i, o, s) = (b[0], b[1], b[2])
                x = Self.conv3(x, from: i, to: i, side: n, stride: s, p)
                p += i * 10
                n = (n + s - 1) / s
                var y = [Float](repeating: 0, count: o * n * n)
                vDSP_mmul(p, 1, x, 1, &y, 1, vDSP_Length(o), vDSP_Length(n * n), vDSP_Length(i))
                p += i * o
                for c in 0..<o { let bias = p[c]; for j in (c * n * n)..<((c + 1) * n * n) { y[j] = max(0, y[j] + bias) } }
                p += o
                x = y
            }
            let c = blocks.last?[1] ?? first
            var mean = [Float](repeating: 0, count: c)
            for k in 0..<c { vDSP_meanv(Array(x[(k * n * n)..<((k + 1) * n * n)]), 1, &mean[k], vDSP_Length(n * n)) }
            var z = [Float](repeating: 0, count: names.count)
            vDSP_mmul(p, 1, mean, 1, &z, 1, vDSP_Length(names.count), 1, vDSP_Length(c))
            p += names.count * c
            for k in 0..<names.count { z[k] += p[k] }
            let top = z.max() ?? 0
            let e = z.map { exp($0 - top) }, sum = e.reduce(0, +)
            return e.map { $0 / sum }
        }
    }

    /// The icon alone: trimmed to what stands out, squared, stretched to
    /// 0…1 and to `side`. The same steps as `canon` in train.py; a change
    /// here needs the network trained again.
    static func canon(_ x: [Float], width: Int, height: Int) -> [Float]? {
        guard width > 0, height > 0, x.count == width * height else { return nil }
        let top = max(x.max() ?? 0, 0.05)
        var x0 = width, x1 = 0, y0 = height, y1 = 0
        for y in 0..<height { for i in 0..<width where x[y * width + i] / top > 0.25 {
            x0 = min(x0, i); x1 = max(x1, i + 1); y0 = min(y0, y); y1 = max(y1, y + 1)
        } }
        guard x1 > x0, y1 > y0 else { return nil }
        let box = Float(max(x1 - x0, y1 - y0)) * 1.08
        let cx = Float(x0 + x1) / 2, cy = Float(y0 + y1) / 2, n = side
        var out = [Float](repeating: 0, count: n * n)
        func at(_ i: Int, _ y: Int) -> Float { i < 0 || y < 0 || i >= width || y >= height ? 0 : x[y * width + i] / top }
        for y in 0..<n {
            let sy = cy + ((Float(y) + 0.5) / Float(n) - 0.5) * box - 0.5
            let fy = Int(floor(sy)), dy = sy - Float(fy)
            for i in 0..<n {
                let sx = cx + ((Float(i) + 0.5) / Float(n) - 0.5) * box - 0.5
                let fx = Int(floor(sx)), dx = sx - Float(fx)
                out[y * n + i] = (at(fx, fy) * (1 - dx) + at(fx + 1, fy) * dx) * (1 - dy)
                    + (at(fx, fy + 1) * (1 - dx) + at(fx + 1, fy + 1) * dx) * dy
            }
        }
        return out
    }
}
