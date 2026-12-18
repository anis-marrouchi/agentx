import AVFoundation
import CoreImage
import Vision

/// The `camera-hands` verb: read a hand from the Mac camera, on the device
/// (#3458). No picture ever leaves this process.
///
/// Long-lived like `stream`. It opens the camera, keeps about `seconds` of
/// small frames in memory, and answers one command on stdin:
///
///   hands AGO_MS   read the hand in the frame taken closest to AGO_MS
///                  milliseconds ago and answer with one JSON line:
///                  {ok, move: rock|paper|scissors|unsure, fingers,
///                   confidence, frameOffsetMs}
///
/// `unsure` is an answer, not an error: no hand, a half-seen hand or a
/// shape that is none of the three moves. EOF stops the camera and ends
/// the process, so it never outlives the daemon.
enum Camera {

    struct Shot { let at: TimeInterval; let image: CGImage }

    static func run(fps: Double, seconds: Double, maxWidth: Int) {
        guard let device = AVCaptureDevice.default(for: .video) else { fail("camera not started: no camera found", code: 2) }
        guard authorized() else { fail("camera not started: camera permission is not granted to AgentX Helper", code: 2) }
        let clock = { ProcessInfo.processInfo.systemUptime }
        let lock = NSLock()
        var shots: [Shot] = []
        let sink = Sink(fps: fps, maxWidth: maxWidth) { image in
            lock.lock(); defer { lock.unlock() }
            let now = clock()
            shots.append(Shot(at: now, image: image))
            shots.removeAll { now - $0.at > seconds }
        }
        let session = AVCaptureSession()
        session.sessionPreset = .vga640x480
        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(sink, queue: DispatchQueue(label: "agentx.camera"))
        guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input), session.canAddOutput(output) else {
            fail("camera not started: the camera could not be opened", code: 2)
        }
        session.addInput(input)
        session.addOutput(output)
        session.startRunning()
        reply(["ok": true, "started": true])

        while let line = readLine() {
            let parts = line.split(separator: " ").map(String.init)
            guard parts.count == 2, parts[0] == "hands", let ago = Double(parts[1]), ago >= 0 else {
                reply(["ok": false, "error": "expected: hands AGO_MS"])
                continue
            }
            lock.lock()
            let wanted = clock() - ago / 1000
            let shot = shots.min { abs($0.at - wanted) < abs($1.at - wanted) }
            lock.unlock()
            guard let shot else {
                reply(["ok": true, "move": "unsure", "fingers": 0, "confidence": 0, "reason": "no camera frame yet"])
                continue
            }
            let reading = read(shot.image)
            reply(["ok": true, "move": reading.move.rawValue, "fingers": reading.fingers,
                   "confidence": (reading.confidence * 100).rounded() / 100,
                   "frameOffsetMs": Int(abs(shot.at - wanted) * 1000)])
        }
        session.stopRunning()
    }

    /// Vision's hand landmarks for the most prominent hand, classified.
    static func read(_ image: CGImage) -> HandPose.Reading {
        let request = VNDetectHumanHandPoseRequest()
        request.maximumHandCount = 1
        guard (try? VNImageRequestHandler(cgImage: image).perform([request])) != nil,
              let hand = request.results?.first,
              let found = try? hand.recognizedPoints(.all) else {
            return HandPose.Reading(move: .unsure, fingers: 0, confidence: 0)
        }
        let names: [(String, VNHumanHandPoseObservation.JointName)] = [
            ("wrist", .wrist), ("thumbTip", .thumbTip), ("thumbIP", .thumbIP), ("indexMCP", .indexMCP),
            ("indexPIP", .indexPIP), ("indexTip", .indexTip), ("middlePIP", .middlePIP), ("middleTip", .middleTip),
            ("ringPIP", .ringPIP), ("ringTip", .ringTip), ("littlePIP", .littlePIP), ("littleTip", .littleTip),
        ]
        var points: [String: HandPose.Point] = [:]
        for (name, joint) in names {
            if let p = found[joint] {
                points[name] = HandPose.Point(x: Double(p.location.x), y: Double(p.location.y), confidence: Double(p.confidence))
            }
        }
        return HandPose.read(points)
    }

    private static func reply(_ payload: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        data.append(0x0A)
        FileHandle.standardOutput.write(data)
    }

    /// Asks once; the answer is remembered by macOS per app bundle.
    private static func authorized() -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined:
            let done = DispatchSemaphore(value: 0)
            var granted = false
            AVCaptureDevice.requestAccess(for: .video) { granted = $0; done.signal() }
            done.wait()
            return granted
        default: return false
        }
    }

    /// Receives camera frames, keeps at most `fps` a second, and downscales.
    private final class Sink: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
        private let interval: TimeInterval
        private let maxWidth: Int
        private let keep: (CGImage) -> Void
        private let context = CIContext()
        private var last: TimeInterval = 0

        init(fps: Double, maxWidth: Int, keep: @escaping (CGImage) -> Void) {
            interval = 1 / max(fps, 1); self.maxWidth = maxWidth; self.keep = keep
        }

        func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
            let now = ProcessInfo.processInfo.systemUptime
            guard now - last >= interval, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
            last = now
            let image = CIImage(cvPixelBuffer: buffer)
            guard let cg = context.createCGImage(image, from: image.extent) else { return }
            keep(Vision.scaled(cg, maxWidth: maxWidth))
        }
    }
}
