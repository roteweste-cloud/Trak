import XCTest
@testable import TrakCore

final class SegmentTests: XCTestCase {
    private func frame(brightSpot x: Int, size: Int = 64) -> Prepared {
        var rgba = [UInt8](repeating: 30, count: size * size * 4)
        for p in 0..<(size * size) { rgba[p * 4 + 3] = 255 }
        for y in 28..<36 {
            for dx in 0..<8 {
                let o = (y * size + x + dx) * 4
                rgba[o] = 240; rgba[o + 1] = 240; rgba[o + 2] = 240
            }
        }
        return Prepared(width: size, height: size, rgba: rgba, scale: 1)
    }

    func testForwardAndBackwardSegmentsMirrorTime() {
        let frames = (0..<20).map { frame(brightSpot: 4 + $0 * 2) }
        let ts = (0..<20).map { Double($0) / 60 }
        let box = Rect(x: 4 + 10 * 2, y: 28, width: 8, height: 8)
        for dir in [1, -1] {
            var got: [Int] = []
            let req = SegmentRequest(startFrame: 10, direction: dir, endFrame: dir == 1 ? 19 : 0, box: box, kind: .cart, color: nil)
            let end = runSegment(req, first: frames[10], timestamps: ts, background: nil, frame: { frames[$0] }, emit: { i, r in
                got.append(i)
                XCTAssertEqual(r.x, Double(4 + i * 2) + 4, accuracy: 1.0, "Bild \(i)")
            })
            XCTAssertEqual(end, .finished)
            XCTAssertEqual(got, Array(stride(from: 10 + dir, through: dir == 1 ? 19 : 0, by: dir)))
        }
    }

    func testCancelStopsRun() {
        let frames = (0..<10).map { frame(brightSpot: 4 + $0 * 2) }
        let ts = (0..<10).map { Double($0) / 60 }
        var calls = 0
        let req = SegmentRequest(startFrame: 0, direction: 1, endFrame: 9, box: Rect(x: 4, y: 28, width: 8, height: 8), kind: .cart, color: nil)
        let end = runSegment(req, first: frames[0], timestamps: ts, background: nil, isCancelled: { calls += 1; return calls > 3 }, frame: { frames[$0] }, emit: { _, _ in })
        XCTAssertEqual(end, .cancelled)
    }
}
