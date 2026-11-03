import AVFoundation
import UIKit

/**
 * Schreibt die Kamerabilder als H.264-Datei. Keine B-Bilder und alle 30 Bilder ein Schlüsselbild:
 * Springen und Rückwärtsverfolgen müssen nicht weit zurückrechnen. Zeiten sind die echten Aufnahmezeiten.
 */
final class MovieWriter {
    let url: URL
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private var started = false
    private(set) var frames = 0

    init(url: URL, width: Int, height: Int, fps: Int, transform: CGAffineTransform) throws {
        self.url = url
        try? FileManager.default.removeItem(at: url)
        writer = try AVAssetWriter(url: url, fileType: .mov)
        // Datenrate: ~0,2 Bit je Pixel und Bild, damit schnelle Bewegung nicht verschmiert
        let bitrate = min(120_000_000, max(20_000_000, Int(Double(width * height * fps) * 0.2)))
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: bitrate,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalKey: 30,
                AVVideoAllowFrameReorderingKey: false,
                AVVideoExpectedSourceFrameRateKey: fps,
            ],
        ])
        input.expectsMediaDataInRealTime = true
        input.transform = transform
        guard writer.canAdd(input) else { throw CameraError.noCamera }
        writer.add(input)
    }

    /// Vom Capture-Thread. Gibt false zurück, wenn das Bild nicht angenommen wurde.
    @discardableResult
    func append(_ sb: CMSampleBuffer) -> Bool {
        if !started {
            guard writer.startWriting() else { return false }
            writer.startSession(atSourceTime: CMSampleBufferGetPresentationTimeStamp(sb))
            started = true
        }
        guard writer.status == .writing, input.isReadyForMoreMediaData else { return false }
        if input.append(sb) {
            frames += 1
            return true
        }
        return false
    }

    func finish() async throws -> URL {
        guard started else { throw VideoError.noTimeline }
        input.markAsFinished()
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in writer.finishWriting { c.resume() } }
        if writer.status == .failed { throw writer.error ?? VideoError.noTimeline }
        return url
    }

    /// Drehung der Kamerabilder für die Haltung des Geräts. Die Bilder des Sensors liegen im Querformat
    /// (Home-Taste rechts); die Datei bekommt die Drehung als Angabe, die Pixel bleiben unberührt.
    static func transform(for orientation: UIDeviceOrientation) -> CGAffineTransform {
        switch orientation {
        case .landscapeRight: return CGAffineTransform(rotationAngle: .pi)
        case .portrait: return CGAffineTransform(rotationAngle: .pi / 2)
        case .portraitUpsideDown: return CGAffineTransform(rotationAngle: -.pi / 2)
        default: return .identity // .landscapeLeft: Home-Taste rechts
        }
    }
}
