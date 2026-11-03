import AVFoundation
import CoreImage
import ImageIO

enum VideoError: Error, LocalizedError {
    case noTrack, noTimeline, notFound
    var errorDescription: String? {
        switch self {
        case .noTrack: return "Die Datei enthält keine Videospur."
        case .noTimeline: return "Von diesem Video kann ich die Zeiten der Bilder nicht lesen."
        case .notFound: return "Video nicht gefunden."
        }
    }
}

/**
 * Ein geöffnetes Video: echte Präsentationszeit jedes Bildes (aus den Samples der Datei, nie aus
 * der Bildrate gerechnet), Drehung und Anzeigegröße.
 */
final class VideoAsset {
    let id: String
    let name: String
    let url: URL
    let asset: AVURLAsset
    let track: AVAssetTrack
    /** Präsentationszeiten wie in der Datei (für exaktes Springen). */
    let times: [CMTime]
    /** Wie `times`, erstes Bild = 0. */
    let seconds: [Double]
    let width: Int
    let height: Int
    let orientation: CGImagePropertyOrientation

    var frameCount: Int { times.count }

    init(id: String, name: String, url: URL) throws {
        self.id = id
        self.name = name
        self.url = url
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        guard let track = asset.tracks(withMediaType: .video).first else { throw VideoError.noTrack }
        self.asset = asset
        self.track = track

        // Zeiten lesen: Samples ohne Dekodieren (outputSettings nil), danach nach Präsentationszeit sortieren
        // (bei B-Bildern kommen die Samples in Dekodierreihenfolge).
        let reader = try AVAssetReader(asset: asset)
        let out = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        out.alwaysCopiesSampleData = false
        reader.add(out)
        guard reader.startReading() else { throw reader.error ?? VideoError.noTimeline }
        var pts: [CMTime] = []
        while let sb = out.copyNextSampleBuffer() {
            let t = CMSampleBufferGetPresentationTimeStamp(sb)
            if t.isValid && t.isNumeric && CMSampleBufferGetNumSamples(sb) > 0 { pts.append(t) }
        }
        pts.sort { CMTimeCompare($0, $1) < 0 }
        guard pts.count >= 2 else { throw VideoError.noTimeline }
        times = pts
        let t0 = pts[0].seconds
        seconds = pts.map { $0.seconds - t0 }

        let t = track.preferredTransform
        let angle = atan2(Double(t.b), Double(t.a))
        let o: CGImagePropertyOrientation
        if abs(angle) < 0.1 { o = .up }
        else if abs(angle - .pi / 2) < 0.1 { o = .right }
        else if abs(abs(angle) - .pi) < 0.1 { o = .down }
        else if abs(angle + .pi / 2) < 0.1 { o = .left }
        else { o = .up }
        orientation = o
        let size = track.naturalSize
        let swap = (o == .right || o == .left)
        width = Int((swap ? size.height : size.width).rounded())
        height = Int((swap ? size.width : size.height).rounded())
    }

    /** Index des Bildes mit der nächsten Zeit (binäre Suche über die absoluten Zeiten). */
    func nearestIndex(forSeconds s: Double) -> Int {
        var lo = 0, hi = times.count - 1
        while lo < hi {
            let mid = (lo + hi) >> 1
            if times[mid].seconds < s { lo = mid + 1 } else { hi = mid }
        }
        if lo > 0 && abs(times[lo - 1].seconds - s) <= abs(times[lo].seconds - s) { return lo - 1 }
        return lo
    }

    /// Daten für die Web-Oberfläche.
    var meta: [String: Any] {
        [
            "id": id, "name": name, "width": width, "height": height,
            "frameCount": frameCount, "timestamps": seconds,
        ]
    }
}
