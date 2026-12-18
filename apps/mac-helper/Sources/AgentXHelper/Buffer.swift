import AppKit

/// The `buffer` verb: a region's last few seconds, held in memory.
///
/// Samples the region `fps` times a second into a `Ring`, keeping a frame
/// only when it differs from the one before. Frames are downscaled to
/// `maxPixels` before they are kept, so ten seconds of a whole Retina
/// screen costs a few megabytes, not a few hundred.
///
/// Commands on stdin, one per line:
///
///   dump SECONDS DIR   write the frames from the last SECONDS to DIR as
///                      PNGs and answer with one JSON line listing them
///                      (DIR last, so it may contain spaces)
///
/// EOF ends the process: the daemon that owns it closes stdin, or dies.
enum Buffer {

    static func run(region: CGRect, fps: Double, seconds: Double, maxPixels: Int, threshold: Double) {
        let clock = { ProcessInfo.processInfo.systemUptime }
        let lock = NSLock()
        var ring = Ring<CGImage>(seconds: seconds, capacity: Int(ceil(seconds * max(fps, 0.1))) + 1,
                                 threshold: threshold)

        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now(), repeating: 1 / max(fps, 0.1))
        timer.setEventHandler {
            guard let image = Vision.snapshot(region), let grid = Vision.grid(image) else { return }
            lock.lock(); defer { lock.unlock() }
            let now = clock()
            guard ring.wants(grid) else { ring.prune(now: now); return }
            ring.add(Vision.scaled(image, maxPixels: maxPixels), grid: grid, at: now)
        }
        timer.resume()
        serve(region: region, lock: lock, clock: clock) { within, now in ring.recent(within: within, now: now) }
        timer.cancel()
    }

    /// Answer `dump` commands on stdin until EOF. `frames` is called with
    /// `lock` held. Shared with the `stream` verb, which passes `changes`:
    /// then the oldest frame is written whole and each later one only as the
    /// area that changed since the frame before it, all as JPEG (#3458).
    static func serve(region: CGRect, lock: NSLock, clock: () -> TimeInterval, changes: Bool = false,
                      frames recent: (TimeInterval, TimeInterval) -> [Ring<CGImage>.Entry]) {
        while let line = readLine() {
            let parts = line.split(separator: " ", maxSplits: 2).map(String.init)
            guard parts.first == "dump", parts.count == 3, let within = Double(parts[1]) else {
                reply(["ok": false, "error": "expected: dump SECONDS DIR"])
                continue
            }
            lock.lock()
            let now = clock()
            let frames = recent(within, now)
            lock.unlock()
            var written: [[String: Any]] = []
            for (i, entry) in frames.enumerated() {
                let dir = parts[2] as NSString
                guard changes else {
                    let path = dir.appendingPathComponent(String(format: "frame-%03d.png", i))
                    if Vision.write(entry.frame, to: path) {
                        written.append(["path": path, "ageMs": Int((now - entry.at) * 1000),
                                        "width": entry.frame.width, "height": entry.frame.height])
                    }
                    continue
                }
                let picture = changedArea(entry, before: i > 0 ? frames[i - 1] : nil)
                let path = dir.appendingPathComponent(String(format: "frame-%03d.jpg", i))
                if Vision.writeJPEG(picture.image, to: path) {
                    written.append(["path": path, "ageMs": Int((now - entry.at) * 1000),
                                    "width": picture.image.width, "height": picture.image.height,
                                    "area": ["x": picture.area.minX, "y": picture.area.minY,
                                             "w": picture.area.width, "h": picture.area.height],
                                    "full": ["w": entry.frame.width, "h": entry.frame.height]])
                }
            }
            reply(["ok": true, "frames": written,
                   "region": ["x": region.minX, "y": region.minY, "w": region.width, "h": region.height]])
        }
    }

    /// The part of `entry` that changed since `before`, in the frame's own
    /// pixels (top-left origin). The whole frame when there is no frame
    /// before, the change cannot be placed, or the crop fails.
    private static func changedArea(_ entry: Ring<CGImage>.Entry, before: Ring<CGImage>.Entry?) -> (image: CGImage, area: CGRect) {
        let image = entry.frame
        let whole = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        let side = Int(Double(entry.grid.count).squareRoot())
        guard let before, let part = Watch.changedArea(before.grid, entry.grid, side: side) else { return (image, whole) }
        let area = CGRect(x: part.minX * whole.width, y: part.minY * whole.height,
                          width: part.width * whole.width, height: part.height * whole.height).integral.intersection(whole)
        guard area != whole, let crop = image.cropping(to: area) else { return (image, whole) }
        return (crop, area)
    }

    private static func reply(_ payload: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        data.append(0x0A)
        FileHandle.standardOutput.write(data)
    }
}
