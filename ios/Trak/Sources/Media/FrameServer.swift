import AVFoundation
import ImageIO
import UniformTypeIdentifiers
import TrakCore

/**
 * Einzelbilder auf Abruf. Springt mit Toleranz 0 auf die gespeicherte Präsentationszeit des Bildes,
 * liefert also genau das gewünschte Bild (kein Raten wie beim <video>-Element).
 * - `jpeg`: für die Anzeige in der Web-Oberfläche
 * - `prepared`: Pixel für den Tracker
 */
final class FrameServer {
    private final class Worker {
        let generator: AVAssetImageGenerator
        let queue: DispatchQueue
        init(video: VideoAsset) {
            generator = AVAssetImageGenerator(asset: video.asset)
            generator.appliesPreferredTrackTransform = true
            generator.requestedTimeToleranceBefore = .zero
            generator.requestedTimeToleranceAfter = .zero
            queue = DispatchQueue(label: "trak.frames.\(video.id)", qos: .userInitiated)
        }
    }

    private let cache = NSCache<NSString, NSData>()
    private var workers: [String: Worker] = [:]
    private let lock = NSLock()

    init() {
        cache.totalCostLimit = 150 * 1024 * 1024
    }

    private func worker(for video: VideoAsset) -> Worker {
        lock.lock(); defer { lock.unlock() }
        if let w = workers[video.id] { return w }
        let w = Worker(video: video)
        workers[video.id] = w
        return w
    }

    func forget(_ id: String) {
        lock.lock(); workers[id] = nil; lock.unlock()
    }

    private func image(_ video: VideoAsset, _ index: Int, maxWidth: Int) throws -> CGImage {
        let w = worker(for: video)
        return try w.queue.sync {
            let i = max(0, min(video.frameCount - 1, index))
            w.generator.maximumSize = maxWidth > 0 ? CGSize(width: maxWidth, height: maxWidth) : .zero
            var actual = CMTime.zero
            return try w.generator.copyCGImage(at: video.times[i], actualTime: &actual)
        }
    }

    func jpeg(_ video: VideoAsset, index: Int, maxWidth: Int) async throws -> Data {
        let key = "\(video.id)/\(index)/\(maxWidth)" as NSString
        if let hit = cache.object(forKey: key) { return hit as Data }
        let data: Data = try await withCheckedThrowingContinuation { cont in
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let cg = try self.image(video, index, maxWidth: maxWidth)
                    let out = NSMutableData()
                    guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else {
                        throw VideoError.notFound
                    }
                    CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
                    guard CGImageDestinationFinalize(dest) else { throw VideoError.notFound }
                    cont.resume(returning: out as Data)
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
        cache.setObject(data as NSData, forKey: key, cost: data.count)
        return data
    }

    /** Einzelbild in Arbeitsgröße für den Tracker (blockierend). */
    func prepared(_ video: VideoAsset, index: Int, workWidth: Int) throws -> Prepared {
        let size = FrameRenderer.workSize(video: video, maxWidth: workWidth)
        let cg = try image(video, index, maxWidth: size.w)
        return FrameRenderer.prepared(from: cg, video: video, outWidth: size.w, outHeight: size.h)
    }
}
