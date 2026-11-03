import UIKit
import WebKit
import TrakCore

/**
 * Brücke zur Web-Oberfläche. Die Seite ruft `window.webkit.messageHandlers.trak.postMessage({cmd, …})`
 * auf und bekommt ein Promise zurück (WKScriptMessageHandlerWithReply). Ereignisse (Messpunkte während des
 * Verfolgens) gehen an `window.__trakEmit(name, payload)`.
 */
@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    weak var host: UIViewController?

    let frames = FrameServer()
    lazy var tracking = TrackingService(frames: frames)
    nonisolated let registry = VideoRegistry()

    struct BridgeError: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    nonisolated func video(_ id: String) -> VideoAsset? { registry.get(id) }

    // MARK: Nachrichten

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return (nil, "Ungültige Nachricht") }
        do {
            return (try await handle(cmd, body), nil)
        } catch {
            return (nil, error.localizedDescription)
        }
    }

    private func handle(_ cmd: String, _ a: [String: Any]) async throws -> Any? {
        switch cmd {
        case "capabilities":
            return CameraController.describeCapabilities().merging(["native": true]) { $1 }

        case "pickVideo":
            return try await pick(photos: true)
        case "pickFile":
            return try await pick(photos: false)
        case "record":
            return try await record()

        case "openVideo":
            let id = try str(a, "id")
            return try await openVideo(id).meta

        case "deleteVideo":
            let id = try str(a, "id")
            VideoLibrary.shared.delete(id)
            frames.forget(id); tracking.forget(id)
            registry.remove(id)
            return NSNull()

        case "detect":
            let v = try openVideoSync(str(a, "id"))
            let frame = try int(a, "frame")
            let tap = Vec2(x: try num(a, "x"), y: try num(a, "y"))
            let rs = (a["rangeStart"] as? Int) ?? 0
            let re = (a["rangeEnd"] as? Int) ?? v.frameCount - 1
            let svc = tracking
            let r = try await Self.background { try svc.detect(v, frame: frame, tap: tap, rangeStart: rs, rangeEnd: re) }
            if let r = r { return r }
            return NSNull()

        case "track":
            return try await track(a)

        case "cancel":
            tracking.cancel(try str(a, "runId"))
            return NSNull()

        case "storeProject":
            try VideoLibrary.shared.storeProject(key: try str(a, "key"), json: try str(a, "json"))
            return NSNull()
        case "loadProject":
            return VideoLibrary.shared.loadProject(key: try str(a, "key")) ?? NSNull()
        case "lastProject":
            return VideoLibrary.shared.lastProject() ?? NSNull()

        default:
            throw BridgeError(message: "Unbekannter Befehl: \(cmd)")
        }
    }

    // MARK: Hilfen

    private func str(_ a: [String: Any], _ k: String) throws -> String {
        guard let v = a[k] as? String else { throw BridgeError(message: "Angabe fehlt: \(k)") }
        return v
    }
    private func num(_ a: [String: Any], _ k: String) throws -> Double {
        guard let v = (a[k] as? NSNumber)?.doubleValue else { throw BridgeError(message: "Angabe fehlt: \(k)") }
        return v
    }
    private func int(_ a: [String: Any], _ k: String) throws -> Int { Int(try num(a, k)) }

    private nonisolated static func background<T>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { cont in
            DispatchQueue.global(qos: .userInitiated).async {
                do { cont.resume(returning: try work()) } catch { cont.resume(throwing: error) }
            }
        }
    }

    private func openVideoSync(_ id: String) throws -> VideoAsset {
        guard let v = video(id) else { throw BridgeError(message: "Video ist nicht geöffnet.") }
        return v
    }

    private func openVideo(_ id: String) async throws -> VideoAsset {
        if let v = video(id) { return v }
        guard let url = VideoLibrary.shared.url(for: id) else { throw VideoError.notFound }
        let name = VideoLibrary.shared.name(for: id)
        let v = try await Self.background { try VideoAsset(id: id, name: name, url: url) }
        registry.set(v)
        return v
    }

    // MARK: Auswahl und Aufnahme

    private func pick(photos: Bool) async throws -> Any? {
        guard let host = host else { throw BridgeError(message: "Kein Fenster") }
        let picked: (id: String, name: String)? = try await withCheckedThrowingContinuation { cont in
            let done: (Result<(id: String, name: String)?, Error>) -> Void = { cont.resume(with: $0) }
            if photos { VideoPicker.pickFromPhotos(from: host, completion: done) } else { VideoPicker.pickFromFiles(from: host, completion: done) }
        }
        guard let p = picked else { return NSNull() }
        return ["id": p.id, "name": p.name]
    }

    private func record() async throws -> Any? {
        guard let host = host else { throw BridgeError(message: "Kein Fenster") }
        let id: String? = try await withCheckedThrowingContinuation { cont in
            let vc = CaptureViewController { cont.resume(with: $0) }
            host.present(vc, animated: true)
        }
        guard let id = id else { return NSNull() }
        return ["id": id, "name": VideoLibrary.shared.name(for: id)]
    }

    // MARK: Verfolgen

    private func track(_ a: [String: Any]) async throws -> Any? {
        let v = try openVideoSync(try str(a, "id"))
        guard let b = a["box"] as? [String: Any], let kindRaw = a["kind"] as? String, let kind = ObjectKind(rawValue: kindRaw) else {
            throw BridgeError(message: "Angaben zum Objekt fehlen")
        }
        var color: ObjectColor?
        if let c = a["color"] as? [String: Any], let mean = c["mean"] as? [Double], let tol = (c["tol"] as? NSNumber)?.doubleValue {
            color = ObjectColor(mean: mean, tol: tol)
        }
        let runId = try str(a, "runId")
        let p = TrackingService.Params(
            runId: runId,
            startFrame: try int(a, "startFrame"),
            direction: try int(a, "direction"),
            endFrame: try int(a, "endFrame"),
            box: Rect(x: try num(b, "x"), y: try num(b, "y"), width: try num(b, "width"), height: try num(b, "height")),
            kind: kind, color: color,
            rangeStart: try int(a, "rangeStart"), rangeEnd: try int(a, "rangeEnd")
        )
        let svc = tracking
        let batches = BatchCounter()
        let outcome = try await Self.background {
            try svc.track(v, p) { frame, pts in
                let seq = batches.next()
                Task { @MainActor [weak self] in
                    self?.emit("track", ["runId": runId, "seq": seq, "frame": frame, "points": pts])
                }
            }
        }
        // Ereignisse und Antwort laufen über getrennte Kanäle: die Seite wartet, bis alle `batches` angekommen sind.
        return ["end": outcome.end, "lostFrame": outcome.lostFrame.map { $0 as Any } ?? NSNull(), "batches": batches.count]
    }

    func emit(_ name: String, _ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__trakEmit && window.__trakEmit(\"\(name)\", \(json))", completionHandler: nil)
    }
}

/// Geöffnete Videos, von der Brücke (Hauptthread) und dem Scheme-Handler (beliebiger Thread) benutzt.
final class VideoRegistry: @unchecked Sendable {
    private var videos: [String: VideoAsset] = [:]
    private let lock = NSLock()
    func get(_ id: String) -> VideoAsset? { lock.lock(); defer { lock.unlock() }; return videos[id] }
    func set(_ v: VideoAsset) { lock.lock(); videos[v.id] = v; lock.unlock() }
    func remove(_ id: String) { lock.lock(); videos[id] = nil; lock.unlock() }
}

final class BatchCounter: @unchecked Sendable {
    private var n = 0
    private let lock = NSLock()
    func next() -> Int { lock.lock(); defer { lock.unlock() }; n += 1; return n }
    var count: Int { lock.lock(); defer { lock.unlock() }; return n }
}
