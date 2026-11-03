import Foundation

/**
 * Videos der App. Liegen in Documents/Trak-Videos (über die Dateien-App erreichbar, damit
 * Aufnahmen sich herausholen lassen). Messungen liegen in Application Support/Projects.
 */
final class VideoLibrary {
    static let shared = VideoLibrary()

    let videosDir: URL
    let projectsDir: URL
    private let fm = FileManager.default

    private init() {
        let docs = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        videosDir = docs.appendingPathComponent("Trak-Videos", isDirectory: true)
        projectsDir = support.appendingPathComponent("Projects", isDirectory: true)
        try? fm.createDirectory(at: videosDir, withIntermediateDirectories: true)
        try? fm.createDirectory(at: projectsDir, withIntermediateDirectories: true)
    }

    func url(for id: String) -> URL? {
        guard id.range(of: "^[A-Za-z0-9-]+$", options: .regularExpression) != nil else { return nil }
        let u = videosDir.appendingPathComponent("\(id).mov")
        return fm.fileExists(atPath: u.path) ? u : nil
    }

    func name(for id: String) -> String {
        let meta = videosDir.appendingPathComponent("\(id).json")
        if let d = try? Data(contentsOf: meta),
           let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let n = o["name"] as? String { return n }
        return id
    }

    /** Legt eine Kopie in der Bibliothek an. `move`: Quelle ist eine eigene Temp-Datei. */
    func add(file source: URL, name: String, move: Bool = false) throws -> String {
        let id = UUID().uuidString.lowercased()
        let dest = videosDir.appendingPathComponent("\(id).mov")
        if move { try fm.moveItem(at: source, to: dest) } else { try fm.copyItem(at: source, to: dest) }
        let meta = try JSONSerialization.data(withJSONObject: ["name": name])
        try meta.write(to: videosDir.appendingPathComponent("\(id).json"))
        return id
    }

    func delete(_ id: String) {
        try? fm.removeItem(at: videosDir.appendingPathComponent("\(id).mov"))
        try? fm.removeItem(at: videosDir.appendingPathComponent("\(id).json"))
    }

    // MARK: Messungen (Autosave der Web-Oberfläche)

    private func projectFile(_ key: String) -> URL {
        // Schlüssel enthalten Namen und Maße; als Dateiname hashen
        var h: UInt64 = 1469598103934665603
        for b in key.utf8 { h = (h ^ UInt64(b)) &* 1099511628211 }
        return projectsDir.appendingPathComponent(String(h, radix: 16) + ".json")
    }

    func storeProject(key: String, json: String) throws {
        try json.data(using: .utf8)?.write(to: projectFile(key), options: .atomic)
    }

    func loadProject(key: String) -> String? {
        (try? Data(contentsOf: projectFile(key))).flatMap { String(data: $0, encoding: .utf8) }
    }

    func lastProject() -> String? {
        let files = (try? fm.contentsOfDirectory(at: projectsDir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let newest = files.max { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return da < db
        }
        return newest.flatMap { try? Data(contentsOf: $0) }.flatMap { String(data: $0, encoding: .utf8) }
    }
}
