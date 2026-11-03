/**
 * Gemeinsame Typen, Gegenstück zu src/core/types.ts.
 *
 * Der Tracker arbeitet in "Arbeits-Pixeln" (Pixelmitte bei +0,5); die App rechnet mit
 * `Prepared.scale` in Video-Pixel um. Zahlen, Schwellen und Reihenfolgen entsprechen exakt
 * der Web-Version, damit beide auf denselben Bildern dieselben Punkte liefern
 * (geprüft in Tests/TrakCoreTests/ParityTests.swift).
 */

public struct Vec2: Equatable, Codable {
    public var x: Double
    public var y: Double
    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct Rect: Equatable, Codable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public enum ObjectKind: String, Codable {
    case ball, cart, point
}

public enum TrackStatus: String, Codable {
    case ok, uncertain, predicted, lost, manual
}

public struct TrackPoint: Equatable, Codable {
    public var x: Double
    public var y: Double
    public var status: TrackStatus
    /** 0..1 */
    public var confidence: Double
    public init(x: Double, y: Double, status: TrackStatus, confidence: Double) {
        self.x = x
        self.y = y
        self.status = status
        self.confidence = confidence
    }
}

public struct ObjectColor: Equatable, Codable {
    public var mean: [Double]
    public var tol: Double
    public init(mean: [Double], tol: Double) {
        self.mean = mean
        self.tol = tol
    }
}

public struct Detection: Equatable, Codable {
    public var box: Rect
    public var kind: ObjectKind
    public var confidence: Double
    public var hint: String?
    public var color: ObjectColor
}

@inline(__always) func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
    v < lo ? lo : v > hi ? hi : v
}

@inline(__always) func clampI(_ v: Int, _ lo: Int, _ hi: Int) -> Int {
    v < lo ? lo : v > hi ? hi : v
}

/** Math.round aus JavaScript (x,5 rundet immer nach oben, auch bei negativen Zahlen). */
@inline(__always) func jsRound(_ v: Double) -> Int {
    Int((v + 0.5).rounded(.down))
}
