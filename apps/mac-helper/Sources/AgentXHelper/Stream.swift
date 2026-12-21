import AppKit
import CoreImage
import CoreMedia
import ScreenCaptureKit

/// The `stream` verb: one app's windows, watched live (#3458).
///
/// Unlike `buffer`, which takes a new picture on every tick, this keeps a
/// single ScreenCaptureKit stream open for the whole session. macOS only
/// delivers a frame when something on screen changed (and at most `fps` a
/// second), so a still app costs nothing. The stream shows only the target
/// app's windows: every other window, the desktop and the cursor are left
/// out (black), and the picture is cropped to the area the app's windows
/// cover when the stream started.
///
/// Frames go through the same `Ring` as `buffer` (kept only when the grid
/// changed, downscaled to `maxPixels`) and leave memory the same way: a
/// `dump SECONDS DIR` line on stdin. Unlike `buffer`, a dump writes JPEGs
/// and, after the first frame, only the area that changed, so a small
/// change costs a small picture. EOF stops the stream and the process.
/// ScreenCaptureKit, so macOS 12.3 or newer (#3673).
@available(macOS 12.3, *)
enum Stream {

    static func run(app: String, refuse: [String], fps: Double, seconds: Double, maxPixels: Int, threshold: Double) {
        let clock = { ProcessInfo.processInfo.systemUptime }
        let lock = NSLock()
        var ring = Ring<CGImage>(seconds: seconds, capacity: Int(ceil(seconds * max(fps, 0.1))) + 1,
                                 threshold: threshold)
        let output = Output { image in
            guard let grid = Vision.grid(image) else { return }
            lock.lock(); defer { lock.unlock() }
            let now = clock()
            guard ring.wants(grid) else { ring.prune(now: now); return }
            ring.add(Vision.scaled(image, maxPixels: maxPixels), grid: grid, at: now)
        }

        // Detached: top-level code runs on the main actor, which the
        // semaphore below blocks.
        let ready = DispatchSemaphore(value: 0)
        // A box, not a captured var: Swift 5.7 refuses to mutate a var from
        // the detached task (#3673). The semaphore orders the accesses.
        let started = Started()
        Task.detached {
            do { started.result = .success(try await open(app: app, refuse: refuse, fps: fps, output: output)) }
            catch { started.result = .failure(error) }
            ready.signal()
        }
        ready.wait()
        let stream: SCStream, region: CGRect
        switch started.result {
        case .success(let s): (stream, region) = s
        case .failure(let e): fail("stream not started: \(e.localizedDescription)", code: 2)
        }
        reply(["ok": true, "started": true,
               "region": ["x": region.minX, "y": region.minY, "w": region.width, "h": region.height]])

        Buffer.serve(region: region, lock: lock, clock: clock, changes: true) { within, now in ring.recent(within: within, now: now) }

        let stopped = DispatchSemaphore(value: 0)
        stream.stopCapture { _ in stopped.signal() }
        _ = stopped.wait(timeout: .now() + 2)
    }

    /// Find the app, crop to its windows and start capturing. Answers the
    /// stream and the cropped area in global top-left screen points.
    private static func open(app: String, refuse: [String], fps: Double, output: Output) async throws -> (SCStream, CGRect) {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let target = match(app, in: content.applications) else {
            throw StreamError("no running app matches \"\(app)\"")
        }
        // Checked on the app the name resolved to ("Mes" or a bundle id can
        // reach Messages), before any frame is captured.
        if PrivateApps.refused(target.applicationName, by: refuse) {
            throw StreamError("\(target.applicationName) is private: it is never watched")
        }
        let windows = content.windows.filter {
            $0.owningApplication?.processID == target.processID && $0.windowLayer == 0
                && $0.frame.width > 40 && $0.frame.height > 40
        }
        guard let main = windows.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else {
            throw StreamError("\(target.applicationName) has no window on screen")
        }
        let centre = CGPoint(x: main.frame.midX, y: main.frame.midY)
        guard let display = content.displays.first(where: { $0.frame.contains(centre) }) ?? content.displays.first else {
            throw StreamError("no display found")
        }
        // Union of the app's windows on that display, in display-local points.
        let area = windows.map(\.frame).reduce(CGRect.null) { $0.union($1) }.intersection(display.frame)
        let local = area.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)

        let filter = SCContentFilter(display: display, including: [target], exceptingWindows: [])
        let config = SCStreamConfiguration()
        config.sourceRect = local
        config.width = max(1, Int(local.width))
        config.height = max(1, Int(local.height))
        config.minimumFrameInterval = CMTime(seconds: 1 / max(fps, 0.1), preferredTimescale: 600)
        config.queueDepth = 3
        config.showsCursor = false
        config.pixelFormat = kCVPixelFormatType_32BGRA

        let stream = SCStream(filter: filter, configuration: config, delegate: output)
        try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: output.queue)
        try await stream.startCapture()
        return (stream, area)
    }

    /// Exact app name, then bundle id, then a name that starts with it.
    static func match(_ app: String, in apps: [SCRunningApplication]) -> SCRunningApplication? {
        let want = app.lowercased()
        return apps.first { $0.applicationName.lowercased() == want }
            ?? apps.first { $0.bundleIdentifier.lowercased() == want }
            ?? apps.first { $0.applicationName.lowercased().hasPrefix(want) }
    }

    private static func reply(_ payload: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        data.append(0x0A)
        FileHandle.standardOutput.write(data)
    }

    private final class Started: @unchecked Sendable {
        var result: Result<(SCStream, CGRect), Error> = .failure(StreamError("not started"))
    }

    struct StreamError: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }

    /// Turns complete frames into CGImages; ends the process when macOS
    /// stops the stream, so the daemon sees it end.
    final class Output: NSObject, SCStreamOutput, SCStreamDelegate {
        let queue = DispatchQueue(label: "agentx.stream", qos: .userInitiated)
        private let context = CIContext()
        private let onFrame: (CGImage) -> Void

        init(onFrame: @escaping (CGImage) -> Void) { self.onFrame = onFrame }

        func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
            guard type == .screen, buffer.isValid,
                  let infos = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
                  let raw = infos.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
                  let pixels = buffer.imageBuffer
            else { return }
            let image = CIImage(cvPixelBuffer: pixels)
            guard let cg = context.createCGImage(image, from: image.extent) else { return }
            onFrame(cg)
        }

        func stream(_ stream: SCStream, didStopWithError error: Error) {
            FileHandle.standardError.write("stream stopped: \(error.localizedDescription)\n".data(using: .utf8)!)
            exit(3)
        }
    }
}
