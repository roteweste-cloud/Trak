import AVFoundation
import UIKit

/** Ein wählbares Kameraformat. */
struct CaptureMode: Equatable {
    let width: Int
    let height: Int
    let fps: Int
    fileprivate let format: AVCaptureDevice.Format

    var title: String { "\(width)×\(height) · \(fps) B/s" }
    static func == (a: CaptureMode, b: CaptureMode) -> Bool { a.width == b.width && a.height == b.height && a.fps == b.fps }
}

/**
 * Kamera mit fester Bildrate. Das Format mit der höchsten Bildrate wird gewählt (iPadOS erlaubt
 * 120 bzw. 240 Bilder pro Sekunde nur über das Gerätformat, nicht über Voreinstellungen), die
 * Bildstabilisierung ist aus (sie würde das Bild verschieben und die Messung verfälschen).
 */
final class CameraController: NSObject {
    let session = AVCaptureSession()
    private(set) var device: AVCaptureDevice?
    private let output = AVCaptureVideoDataOutput()
    private let queue = DispatchQueue(label: "trak.capture", qos: .userInteractive)
    private(set) var modes: [CaptureMode] = []
    private(set) var mode: CaptureMode?

    /// Vom Capture-Thread aufgerufen.
    var onSample: (@Sendable (CMSampleBuffer) -> Void)?
    var onDrop: (@Sendable () -> Void)?

    // MARK: Aufbau

    func configure() throws {
        guard let dev = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(for: .video) else { throw CameraError.noCamera }
        device = dev
        modes = CameraController.modes(of: dev)
        guard let best = CameraController.preferred(modes) else { throw CameraError.noCamera }

        session.beginConfiguration()
        session.sessionPreset = .inputPriority
        let input = try AVCaptureDeviceInput(device: dev)
        guard session.canAddInput(input) else { throw CameraError.noCamera }
        session.addInput(input)
        output.alwaysDiscardsLateVideoFrames = false
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else { throw CameraError.noCamera }
        session.addOutput(output)
        session.commitConfiguration()
        try apply(best)
    }

    /// Alle Kombinationen aus Größe und Bildrate ab 30, je Größe die höchste Rate und die Stufen 30/60/120/240.
    static func modes(of dev: AVCaptureDevice) -> [CaptureMode] {
        var out: [CaptureMode] = []
        for f in dev.formats {
            let d = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
            // nur Formate mit 8-Bit 4:2:0, 1080p oder kleiner, kein Binning-Sonderformat mit Stabilisierungszwang
            if d.width > 1920 || d.height > 1440 { continue }
            let maxRate = f.videoSupportedFrameRateRanges.map { $0.maxFrameRate }.max() ?? 30
            for step in [240, 120, 60, 30] where Double(step) <= maxRate + 0.01 {
                let m = CaptureMode(width: Int(d.width), height: Int(d.height), fps: step, format: f)
                // je (Größe, Rate) das Format mit der größten Sichtfeld-/Bitrate behalten
                if let i = out.firstIndex(where: { $0 == m }) {
                    if f.videoMaxZoomFactor > out[i].format.videoMaxZoomFactor { out[i] = m }
                } else {
                    out.append(m)
                }
            }
        }
        return out.sorted { $0.fps != $1.fps ? $0.fps > $1.fps : $0.width > $1.width }
    }

    /// Standard: höchste Bildrate, dabei die größte Auflösung.
    static func preferred(_ modes: [CaptureMode]) -> CaptureMode? {
        guard let top = modes.map({ $0.fps }).max() else { return nil }
        return modes.filter { $0.fps == top }.max { $0.width < $1.width }
    }

    func apply(_ m: CaptureMode) throws {
        guard let dev = device else { throw CameraError.noCamera }
        try dev.lockForConfiguration()
        defer { dev.unlockForConfiguration() }
        dev.activeFormat = m.format
        let d = CMTime(value: 1, timescale: CMTimeScale(m.fps))
        dev.activeVideoMinFrameDuration = d
        dev.activeVideoMaxFrameDuration = d
        if dev.isLowLightBoostSupported { dev.automaticallyEnablesLowLightBoostWhenAvailable = false }
        if m.format.isVideoHDRSupported {
            dev.automaticallyAdjustsVideoHDREnabled = false
            dev.isVideoHDREnabled = false
        }
        if dev.isFocusModeSupported(.continuousAutoFocus) { dev.focusMode = .continuousAutoFocus }
        if dev.isExposureModeSupported(.continuousAutoExposure) { dev.exposureMode = .continuousAutoExposure }
        mode = m
        if let c = output.connection(with: .video), c.isVideoStabilizationSupported {
            c.preferredVideoStabilizationMode = .off
        }
    }

    func start() {
        if !session.isRunning { queue.async { self.session.startRunning() } }
    }

    func stop() {
        if session.isRunning { queue.async { self.session.stopRunning() } }
    }

    // MARK: Einstellungen

    /// Längste Belichtungszeit in Sekunden (1/250 …); nil = automatisch. Die ISO folgt automatisch.
    func setMaxExposure(_ seconds: Double?) {
        guard let dev = device, (try? dev.lockForConfiguration()) != nil else { return }
        defer { dev.unlockForConfiguration() }
        let frame = 1.0 / Double(mode?.fps ?? 30)
        let limit = seconds.map { min($0, frame) } ?? frame
        let t = CMTime(seconds: limit, preferredTimescale: 1_000_000)
        dev.activeMaxExposureDuration = max(t, dev.activeFormat.minExposureDuration)
    }

    /// Fokus und Belichtung auf einen Punkt (0…1 im Bild der Kamera, nicht der Ansicht).
    func focus(at point: CGPoint, lock: Bool) {
        guard let dev = device, (try? dev.lockForConfiguration()) != nil else { return }
        defer { dev.unlockForConfiguration() }
        if dev.isFocusPointOfInterestSupported { dev.focusPointOfInterest = point }
        if dev.isExposurePointOfInterestSupported { dev.exposurePointOfInterest = point }
        if lock {
            if dev.isFocusModeSupported(.locked) { dev.focusMode = .locked }
            if dev.isExposureModeSupported(.locked) { dev.exposureMode = .locked }
        } else {
            if dev.isFocusModeSupported(.autoFocus) { dev.focusMode = .autoFocus }
            if dev.isExposureModeSupported(.continuousAutoExposure) { dev.exposureMode = .continuousAutoExposure }
        }
    }

    /// Für die Aufnahme: Fokus und Belichtung festhalten, damit sich Helligkeit und Schärfe nicht ändern.
    func lockForRecording(_ on: Bool) {
        guard let dev = device, (try? dev.lockForConfiguration()) != nil else { return }
        defer { dev.unlockForConfiguration() }
        if on {
            if dev.isFocusModeSupported(.locked) { dev.focusMode = .locked }
            if dev.isExposureModeSupported(.locked) { dev.exposureMode = .locked }
        } else {
            if dev.isFocusModeSupported(.continuousAutoFocus) { dev.focusMode = .continuousAutoFocus }
            if dev.isExposureModeSupported(.continuousAutoExposure) { dev.exposureMode = .continuousAutoExposure }
        }
    }

    static func authorize() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    /// Beschreibung für den Geräte-Check der Oberfläche.
    static func describeCapabilities() -> [String: Any] {
        guard let dev = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            return ["camera": false]
        }
        let ms = modes(of: dev)
        let best = Self.preferred(ms)
        var out: [String: Any] = [
            "camera": true,
            "maxFps": ms.map { $0.fps }.max() ?? 0,
            "modes": ms.map { ["width": $0.width, "height": $0.height, "fps": $0.fps] },
        ]
        if let b = best { out["bestMode"] = ["width": b.width, "height": b.height, "fps": b.fps] }
        return out
    }
}

enum CameraError: Error, LocalizedError {
    case noCamera, denied
    var errorDescription: String? {
        switch self {
        case .noCamera: return "Ich finde keine Kamera an diesem Gerät."
        case .denied: return "Die Kamera ist nicht erlaubt. Erlaube sie unter Einstellungen › Trak › Kamera."
        }
    }
}

extension CameraController: AVCaptureVideoDataOutputSampleBufferDelegate {
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        onSample?(sampleBuffer)
    }

    func captureOutput(_ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        onDrop?()
    }
}
