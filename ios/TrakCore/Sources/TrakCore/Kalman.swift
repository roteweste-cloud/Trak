/** Kalman-Filter mit konstanter Beschleunigung für eine Achse (Ort, Geschwindigkeit, Beschleunigung). */
struct Kalman1D {
    var x: [Double] = [0, 0, 0]
    /** Kovarianz 3×3 zeilenweise. */
    var P: [Double] = [1, 0, 0, 0, 1, 0, 0, 0, 1]

    mutating func initState(_ p: Double, _ sigmaP: Double, _ sigmaV: Double, _ sigmaA: Double) {
        x = [p, 0, 0]
        P = [sigmaP * sigmaP, 0, 0, 0, sigmaV * sigmaV, 0, 0, 0, sigmaA * sigmaA]
    }

    /** q: Spektraldichte des Rucks (Einheit px²/s⁵). */
    mutating func predict(_ dt: Double, _ q: Double) {
        if dt <= 0 { return }
        let p = x[0], v = x[1], a = x[2]
        x = [p + v * dt + 0.5 * a * dt * dt, v + a * dt, a]
        let P = self.P
        let d2 = (dt * dt) / 2
        let FP = [
            P[0] + dt * P[3] + d2 * P[6], P[1] + dt * P[4] + d2 * P[7], P[2] + dt * P[5] + d2 * P[8],
            P[3] + dt * P[6], P[4] + dt * P[7], P[5] + dt * P[8],
            P[6], P[7], P[8],
        ]
        var n = [
            FP[0] + dt * FP[1] + d2 * FP[2], FP[1] + dt * FP[2], FP[2],
            FP[3] + dt * FP[4] + d2 * FP[5], FP[4] + dt * FP[5], FP[5],
            FP[6] + dt * FP[7] + d2 * FP[8], FP[7] + dt * FP[8], FP[8],
        ]
        let dt2 = dt * dt
        let dt3 = dt2 * dt
        let dt4 = dt3 * dt
        let dt5 = dt4 * dt
        n[0] += q * (dt5 / 20)
        n[1] += q * (dt4 / 8)
        n[2] += q * (dt3 / 6)
        n[3] += q * (dt4 / 8)
        n[4] += q * (dt3 / 3)
        n[5] += q * (dt2 / 2)
        n[6] += q * (dt3 / 6)
        n[7] += q * (dt2 / 2)
        n[8] += q * dt
        self.P = n
    }

    /** Messung des Ortes mit Varianz r. */
    mutating func update(_ z: Double, _ r: Double) {
        let s = P[0] + r
        let innovation = z - x[0]
        let k = [P[0] / s, P[3] / s, P[6] / s]
        x = [x[0] + k[0] * innovation, x[1] + k[1] * innovation, x[2] + k[2] * innovation]
        let row = [P[0], P[1], P[2]]
        for i in 0..<3 {
            for j in 0..<3 { P[i * 3 + j] -= k[i] * row[j] }
        }
    }

    var posVar: Double { P[0] }
}
