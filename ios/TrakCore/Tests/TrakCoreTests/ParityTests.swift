import Compression
import Foundation
import XCTest
@testable import TrakCore

/**
 * Gleiche Bilder in JS und Swift, gleiche Punkte. Die Prüfdaten erzeugt
 * `npm run fixtures:native` (tests/native/export-fixtures.test.ts).
 */
private struct Fixture: Decodable {
    struct Det: Decodable {
        var box: Rect
        var kind: ObjectKind
        var confidence: Double
        var hint: String?
        var color: ObjectColor
    }
    var id: String
    var width: Int
    var height: Int
    var frames: Int
    var fps: Double
    var tap: Vec2
    var bgFrames: [Int]
    var detection: Det
    /** [x, y, status, confidence] oder null */
    var points: [[JSONValue]?]
    var truth: [[Double]]
}

private enum JSONValue: Decodable {
    case number(Double)
    case string(String)
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let d = try? c.decode(Double.self) { self = .number(d) } else { self = .string(try c.decode(String.self)) }
    }
    var number: Double { if case .number(let d) = self { return d }; return .nan }
    var string: String { if case .string(let s) = self { return s }; return "" }
}

private func inflateRaw(_ data: Data, expected: Int) throws -> [UInt8] {
    var out = [UInt8](repeating: 0, count: expected)
    let n = data.withUnsafeBytes { src in
        out.withUnsafeMutableBytes { dst in
            compression_decode_buffer(
                dst.bindMemory(to: UInt8.self).baseAddress!, expected,
                src.bindMemory(to: UInt8.self).baseAddress!, data.count,
                nil, COMPRESSION_ZLIB
            )
        }
    }
    guard n == expected else { throw NSError(domain: "inflate", code: n) }
    return out
}

final class ParityTests: XCTestCase {
    private func fixtureURL(_ name: String) throws -> URL {
        guard let url = Bundle.module.url(forResource: "Fixtures", withExtension: nil)?.appendingPathComponent(name) else {
            throw XCTSkip("Fixtures fehlen: npm run fixtures:native")
        }
        return url
    }

    private func load(_ id: String) throws -> (Fixture, [Prepared]) {
        let fx = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: fixtureURL("\(id).json")))
        let n = fx.width * fx.height
        let raw = try inflateRaw(Data(contentsOf: fixtureURL("\(id).rgb")), expected: n * 3 * fx.frames)
        var frames: [Prepared] = []
        for i in 0..<fx.frames {
            var rgba = [UInt8](repeating: 255, count: n * 4)
            let base = i * n * 3
            for p in 0..<n {
                rgba[p * 4] = raw[base + p * 3]
                rgba[p * 4 + 1] = raw[base + p * 3 + 1]
                rgba[p * 4 + 2] = raw[base + p * 3 + 2]
            }
            frames.append(Prepared(width: fx.width, height: fx.height, rgba: rgba, scale: 1))
        }
        return (fx, frames)
    }

    func testParityWithJavaScript() throws {
        let ids = try JSONDecoder().decode([String].self, from: Data(contentsOf: fixtureURL("index.json")))
        XCTAssertFalse(ids.isEmpty)
        for id in ids {
            let (fx, frames) = try load(id)
            let bg = fx.bgFrames.isEmpty ? nil : Background.build(fx.bgFrames.map { frames[$0] })

            // Erkennung
            let det = try XCTUnwrap(detectObject(frames[0], tap: fx.tap, background: bg), "\(id): nichts erkannt")
            XCTAssertEqual(det.box, fx.detection.box, "\(id): Rahmen")
            XCTAssertEqual(det.kind, fx.detection.kind, "\(id): Art")
            XCTAssertEqual(det.hint, fx.detection.hint, "\(id): Hinweis")
            XCTAssertEqual(det.confidence, fx.detection.confidence, accuracy: 1e-9, "\(id): Sicherheit")
            XCTAssertEqual(det.color.tol, fx.detection.color.tol, accuracy: 1e-6, "\(id): Farbtoleranz")

            // Verfolgen
            let tracker = Tracker(frames[0], TrackerInit(box: det.box, kind: det.kind, color: det.color), t0: 0, background: bg)
            var statusMismatch = 0
            var posMismatch = 0
            var worst = 0.0
            var compared = 0
            let start = Date()
            for i in 1..<fx.frames {
                guard let js = fx.points[i] else { break }
                let r = tracker.step(frames[i], t: Double(i) / fx.fps)
                compared += 1
                let d = hypot2(r.x - js[0].number, r.y - js[1].number)
                worst = max(worst, d)
                if d > 0.01 { posMismatch += 1 }
                if r.status.rawValue != js[2].string { statusMismatch += 1 }
                if r.lost { break }
            }
            let ms = Date().timeIntervalSince(start) * 1000 / Double(max(1, compared))
            print("PARITY \(id): \(compared) Bilder, größte Abweichung \(String(format: "%.5f", worst)) px, Status \(statusMismatch), Ort \(posMismatch), \(String(format: "%.2f", ms)) ms/Bild")
            let allowed = max(1, compared / 50)
            XCTAssertLessThanOrEqual(posMismatch, allowed, "\(id): Orte weichen ab (größte \(worst) px)")
            XCTAssertLessThanOrEqual(statusMismatch, allowed, "\(id): Status weicht ab")
        }
    }

    /** Swift gegen die bekannte Wahrheit (nicht nur gegen JS). */
    func testAccuracyAgainstTruth() throws {
        let (fx, frames) = try load("wurf-clean-ball")
        let bg = Background.build(fx.bgFrames.map { frames[$0] })
        let det = try XCTUnwrap(detectObject(frames[0], tap: fx.tap, background: bg))
        let tracker = Tracker(frames[0], TrackerInit(box: det.box, kind: det.kind, color: det.color), t0: 0, background: bg)
        let p0x = det.box.x + det.box.width / 2
        let p0y = det.box.y + det.box.height / 2
        var ss = 0.0
        var n = 0
        for i in 1..<fx.frames {
            let r = tracker.step(frames[i], t: Double(i) / fx.fps)
            XCTAssertFalse(r.lost)
            if r.status == .predicted { continue }
            let e = hypot2(r.x - p0x - (fx.truth[i][0] - fx.truth[0][0]), r.y - p0y - (fx.truth[i][1] - fx.truth[0][1]))
            ss += e * e
            n += 1
        }
        XCTAssertLessThan((ss / Double(n)).squareRoot(), 0.5)
    }
}
