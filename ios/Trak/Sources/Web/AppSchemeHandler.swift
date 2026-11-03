import Foundation
import UniformTypeIdentifiers
import WebKit

/**
 * Schema trak://app/… :
 *  - Dateien der Web-Oberfläche aus dem App-Paket (Ordner Web)
 *  - trak://app/__frame/<video>/<index>?w=<breite> : genau dieses Bild als JPEG
 * Beides hat dieselbe Herkunft, die Oberfläche kann die Bilder also ohne Umwege laden.
 */
@MainActor
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "trak"
    static let host = "app"

    private let root: URL
    private let videos: @Sendable (String) -> VideoAsset?
    private let frames: FrameServer
    private var active = Set<ObjectIdentifier>()
    private let lock = NSLock()

    init(frames: FrameServer, videos: @escaping @Sendable (String) -> VideoAsset?) {
        self.frames = frames
        self.videos = videos
        root = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("Web", isDirectory: true)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        lock.lock(); active.insert(key); lock.unlock()
        guard let url = task.request.url else { return fail(task, 400) }
        let path = url.path
        if path.hasPrefix("/__frame/") {
            serveFrame(task, url: url)
        } else {
            serveFile(task, path: path)
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        lock.lock(); active.remove(ObjectIdentifier(task)); lock.unlock()
    }

    // MARK: Antworten (nur solange die Anfrage nicht abgebrochen wurde)

    private func respond(_ task: WKURLSchemeTask, status: Int, type: String, data: Data) {
        let key = ObjectIdentifier(task)
        lock.lock()
        let live = active.contains(key)
        if live { active.remove(key) }
        lock.unlock()
        guard live, let url = task.request.url else { return }
        let headers = [
            "Content-Type": type,
            "Content-Length": String(data.count),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": type.hasPrefix("image/jpeg") ? "no-store" : "no-cache",
        ]
        let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }

    private func fail(_ task: WKURLSchemeTask, _ status: Int) {
        respond(task, status: status, type: "text/plain", data: Data("Fehler \(status)".utf8))
    }

    private func serveFrame(_ task: WKURLSchemeTask, url: URL) {
        let parts = url.path.split(separator: "/").map(String.init) // ["__frame", id, index]
        guard parts.count == 3, let index = Int(parts[2]), let video = videos(parts[1]) else { return fail(task, 404) }
        let w = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "w" }?.value.flatMap(Int.init) ?? 1600
        Task {
            do {
                let data = try await frames.jpeg(video, index: index, maxWidth: w)
                respond(task, status: 200, type: "image/jpeg", data: data)
            } catch {
                fail(task, 500)
            }
        }
    }

    private func serveFile(_ task: WKURLSchemeTask, path: String) {
        var rel = path.hasPrefix("/") ? String(path.dropFirst()) : path
        if rel.isEmpty || rel.hasSuffix("/") { rel += "index.html" }
        let file = root.appendingPathComponent(rel).standardizedFileURL
        // Nichts außerhalb des Web-Ordners ausliefern
        guard file.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            return fail(task, 404)
        }
        respond(task, status: 200, type: AppSchemeHandler.mime(file.pathExtension), data: data)
    }

    nonisolated static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "map": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "webmanifest": return "application/manifest+json"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
