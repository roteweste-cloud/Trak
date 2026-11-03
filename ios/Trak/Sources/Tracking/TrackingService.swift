import Foundation
import TrakCore

/**
 * Erkennen und Verfolgen auf nativen Bildern. Arbeitet in Arbeits-Pixeln (bis 1280 breit) und rechnet
 * an der Grenze zur Web-Oberfläche in Video-Pixel um (Prepared.scale).
 */
final class TrackingService {
    static let workWidth = 1280

    struct Params {
        var runId: String
        var startFrame: Int
        var direction: Int
        var endFrame: Int
        /// Rahmen in Video-Pixeln
        var box: Rect
        var kind: ObjectKind
        var color: ObjectColor?
        var rangeStart: Int
        var rangeEnd: Int
    }

    struct Outcome {
        var end: String
        var lostFrame: Int?
    }

    private let frames: FrameServer
    private var backgrounds: [String: Background?] = [:]
    private var cancelled = Set<String>()
    private let lock = NSLock()

    init(frames: FrameServer) {
        self.frames = frames
    }

    func cancel(_ runId: String) {
        lock.lock(); cancelled.insert(runId); lock.unlock()
    }

    private func isCancelled(_ runId: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return cancelled.contains(runId)
    }

    private func clearCancel(_ runId: String) {
        lock.lock(); cancelled.remove(runId); lock.unlock()
    }

    /// Hintergrundbild aus 9 Bildern über den gewählten Bereich (wie getBackground in der Web-App).
    private func background(_ video: VideoAsset, _ start: Int, _ end: Int) throws -> Background? {
        let key = "\(video.id)|\(start)-\(end)"
        lock.lock()
        let hit = backgrounds[key]
        lock.unlock()
        if let hit = hit { return hit }
        var preps: [Prepared] = []
        let n = 9
        for k in 0..<n {
            let f = Int((Double(start) + Double(end - start) * Double(k) / Double(n - 1)).rounded())
            preps.append(try frames.prepared(video, index: f, workWidth: Self.workWidth))
        }
        let bg = Background.build(preps)
        lock.lock(); backgrounds[key] = .some(bg); lock.unlock()
        return bg
    }

    func forget(_ id: String) {
        lock.lock()
        backgrounds = backgrounds.filter { !$0.key.hasPrefix("\(id)|") }
        lock.unlock()
    }

    // MARK: Erkennen

    func detect(_ video: VideoAsset, frame: Int, tap: Vec2, rangeStart: Int, rangeEnd: Int) throws -> [String: Any]? {
        let bg = try background(video, rangeStart, rangeEnd)
        let prep = try frames.prepared(video, index: frame, workWidth: Self.workWidth)
        let s = prep.scale
        guard let det = detectObject(prep, tap: Vec2(x: tap.x / s, y: tap.y / s), background: bg) else { return nil }
        return [
            "box": ["x": det.box.x * s, "y": det.box.y * s, "width": det.box.width * s, "height": det.box.height * s],
            "kind": det.kind.rawValue,
            "confidence": det.confidence,
            "hint": det.hint.map { $0 as Any } ?? NSNull(),
            "color": ["mean": det.color.mean, "tol": det.color.tol],
        ]
    }

    // MARK: Verfolgen

    private static let statusCode: [TrackStatus: Int] = [.ok: 0, .uncertain: 1, .predicted: 2, .lost: 3, .manual: 4]

    /// `emit` bekommt gebündelte Punkte [Bild, x, y, Status, Sicherheit] in Video-Pixeln.
    func track(_ video: VideoAsset, _ p: Params, emit: @escaping (_ lastFrame: Int, _ points: [[Double]]) -> Void) throws -> Outcome {
        defer { clearCancel(p.runId) }
        let bg = try background(video, p.rangeStart, p.rangeEnd)
        let first = try frames.prepared(video, index: p.startFrame, workWidth: Self.workWidth)
        let s = first.scale
        let box = Rect(x: p.box.x / s, y: p.box.y / s, width: p.box.width / s, height: p.box.height / s)
        let req = SegmentRequest(startFrame: p.startFrame, direction: p.direction, endFrame: p.endFrame, box: box, kind: p.kind, color: p.color)
        let order = Array(req.frames)
        if order.isEmpty { return Outcome(end: "finished", lostFrame: nil) }
        let stream = FrameStream(video: video, order: order, workWidth: Self.workWidth)
        defer { stream.stop() }

        var pending: [[Double]] = []
        var lastFlush = Date()
        func flush(_ frame: Int) {
            if pending.isEmpty { return }
            emit(frame, pending)
            pending.removeAll(keepingCapacity: true)
            lastFlush = Date()
        }
        struct StreamEnded: Error {}
        let end: SegmentEnd
        do {
            end = try runSegment(
                req, first: first, timestamps: video.seconds, background: bg,
                isCancelled: { self.isCancelled(p.runId) },
                frame: { _ in
                    guard let f = stream.next() else { throw stream.error ?? StreamEnded() }
                    return f
                },
                emit: { i, r in
                    pending.append([Double(i), r.x * s, r.y * s, Double(Self.statusCode[r.status] ?? 0), r.confidence])
                    if pending.count >= 3 || Date().timeIntervalSince(lastFlush) > 0.08 { flush(i) }
                }
            )
        } catch {
            flush(order.first ?? p.startFrame)
            throw error
        }
        flush(order.first ?? p.startFrame)
        switch end {
        case .finished: return Outcome(end: "finished", lostFrame: nil)
        case .cancelled: return Outcome(end: "cancelled", lostFrame: nil)
        case .lost(let f): return Outcome(end: "lost", lostFrame: f)
        }
    }
}
