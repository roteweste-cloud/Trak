import AVFoundation
import TrakCore

/**
 * Dekodiert die Bilder eines Laufs der Reihe nach im Hintergrund und gibt sie an den Tracker weiter.
 * Vorwärts: ein Lesevorgang über den ganzen Bereich. Rückwärts: Blöcke, jeweils vorwärts gelesen
 * und dann rückwärts ausgegeben (Speicher begrenzt durch die Blockgröße).
 * `next()` blockiert, bis das nächste Bild fertig ist; der Puffer hält höchstens `depth` Bilder.
 */
final class FrameStream {
    private let video: VideoAsset
    private let order: [Int]
    private let outW: Int
    private let outH: Int
    private let queue = DispatchQueue(label: "trak.stream", qos: .userInitiated)
    private let ready = DispatchSemaphore(value: 0)
    private let space: DispatchSemaphore
    private let lock = NSLock()
    private var buffer: [Prepared?] = []
    private var failed: Error?
    private var stopped = false
    private var head = 0
    private static let backwardBlock = 12

    /// `order`: Bildnummern in der Reihenfolge, in der sie gebraucht werden (monoton auf- oder absteigend).
    init(video: VideoAsset, order: [Int], workWidth: Int, depth: Int = 6) {
        self.video = video
        self.order = order
        let s = FrameRenderer.workSize(video: video, maxWidth: workWidth)
        outW = s.w
        outH = s.h
        space = DispatchSemaphore(value: depth)
        queue.async { [self] in produce() }
    }

    func stop() {
        lock.lock(); stopped = true; lock.unlock()
        space.signal()
    }

    /// nil: Ende oder Fehler (`error`).
    func next() -> Prepared? {
        ready.wait()
        lock.lock()
        defer { lock.unlock() }
        guard head < buffer.count else { return nil }
        let p = buffer[head]
        buffer[head] = nil
        head += 1
        space.signal()
        return p
    }

    var error: Error? {
        lock.lock(); defer { lock.unlock() }
        return failed
    }

    private func isStopped() -> Bool {
        lock.lock(); defer { lock.unlock() }
        return stopped
    }

    private func push(_ p: Prepared) -> Bool {
        space.wait()
        if isStopped() { return false }
        lock.lock(); buffer.append(p); lock.unlock()
        ready.signal()
        return true
    }

    private func finish(_ error: Error? = nil) {
        lock.lock(); failed = error; lock.unlock()
        // Ein letztes Signal ohne Bild weckt einen wartenden Verbraucher.
        ready.signal()
    }

    private func produce() {
        guard let first = order.first, let last = order.last else { return finish() }
        do {
            if first <= last {
                try decode(from: first, to: last, emitAscending: true)
            } else {
                var hi = first
                while hi >= last && !isStopped() {
                    let lo = max(last, hi - FrameStream.backwardBlock + 1)
                    try decode(from: lo, to: hi, emitAscending: false)
                    hi = lo - 1
                }
            }
            finish()
        } catch {
            finish(error)
        }
    }

    /// Liest [from, to] in einem Lesevorgang. Aufsteigend sofort ausgeben, absteigend erst sammeln.
    private func decode(from: Int, to: Int, emitAscending: Bool) throws {
        let reader = try AVAssetReader(asset: video.asset)
        let out = AVAssetReaderTrackOutput(track: video.track, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        ])
        out.alwaysCopiesSampleData = false
        reader.add(out)
        let start = video.times[from]
        let end = to + 1 < video.frameCount ? video.times[to + 1] : CMTimeAdd(video.times[to], CMTime(value: 1, timescale: 600))
        reader.timeRange = CMTimeRange(start: start, end: end)
        guard reader.startReading() else { throw reader.error ?? VideoError.noTimeline }
        var block: [Prepared] = []
        var expected = from
        while !isStopped(), let sb = out.copyNextSampleBuffer() {
            guard let pb = CMSampleBufferGetImageBuffer(sb) else { continue }
            let idx = video.nearestIndex(forSeconds: CMSampleBufferGetPresentationTimeStamp(sb).seconds)
            if idx < from || idx > to || idx < expected { continue }
            let img = FrameRenderer.prepared(from: pb, video: video, outWidth: outW, outHeight: outH)
            // Fehlende Bilder (kommt bei defekten Dateien vor) durch das letzte ersetzen, damit die Zählung stimmt.
            while expected < idx {
                if emitAscending { if !push(img) { return } } else { block.append(img) }
                expected += 1
            }
            if emitAscending { if !push(img) { return } } else { block.append(img) }
            expected = idx + 1
        }
        if reader.status == .failed { throw reader.error ?? VideoError.noTimeline }
        if !emitAscending {
            for img in block.reversed() { if !push(img) { return } }
        }
    }
}
