import AVFoundation
import QuartzCore

/**
 * Alles, was der Capture-Thread anfasst: Bildrate messen, verlorene Bilder zählen, Bilder an die Datei geben.
 * Bewusst getrennt vom Bildschirm (Hauptthread), damit zwischen beiden nur diese Klasse mit Sperre steht.
 */
final class CaptureState: @unchecked Sendable {
    private let lock = NSLock()
    private var writer: MovieWriter?
    private var recording = false
    private var drops = 0
    private var windowFrames = 0
    private var windowStart: CFTimeInterval = 0
    private var fps = 0.0

    struct Snapshot {
        var fps: Double
        var drops: Int
        var recording: Bool
    }

    func snapshot() -> Snapshot {
        lock.lock(); defer { lock.unlock() }
        return Snapshot(fps: fps, drops: drops, recording: recording)
    }

    /// Messfenster neu beginnen (nach Wechsel der Bildrate).
    func resetMeasurement() {
        lock.lock(); windowStart = 0; windowFrames = 0; fps = 0; lock.unlock()
    }

    func begin(_ w: MovieWriter) {
        lock.lock(); writer = w; drops = 0; recording = true; lock.unlock()
    }

    /// Hört auf zu schreiben und gibt die Datei zum Abschluss zurück.
    func end() -> MovieWriter? {
        lock.lock(); defer { lock.unlock() }
        recording = false
        let w = writer
        writer = nil
        return w
    }

    func process(_ sb: CMSampleBuffer) {
        let now = CACurrentMediaTime()
        lock.lock()
        if windowStart == 0 { windowStart = now; windowFrames = 0 }
        windowFrames += 1
        if now - windowStart >= 1 {
            fps = Double(windowFrames) / (now - windowStart)
            windowStart = now
            windowFrames = 0
        }
        let w = recording ? writer : nil
        lock.unlock()
        // Schreiben außerhalb der Sperre: kann kurz warten, während die Datei Bilder abnimmt
        if let w = w, !w.append(sb) {
            lock.lock(); drops += 1; lock.unlock()
        }
    }

    func dropped() {
        lock.lock(); if recording { drops += 1 }; lock.unlock()
    }
}
