/**
 * Hintergrundbild als Median über mehrere Bilder (wie src/tracking/background.ts). Bei fester
 * Kamera ist alles, was davon abweicht, das bewegte Objekt.
 */
public final class Background {
    public let width: Int
    public let height: Int
    let gray: [Float]
    let meanLum: Double

    init(width: Int, height: Int, gray: [Float], meanLum: Double) {
        self.width = width
        self.height = height
        self.gray = gray
        self.meanLum = meanLum
    }

    public static func build(_ frames: [Prepared]) -> Background? {
        guard frames.count >= 3 else { return nil }
        let width = frames[0].width
        let height = frames[0].height
        if frames.contains(where: { $0.width != width || $0.height != height }) { return nil }
        let n = width * height
        let k = frames.count
        var out = [Float](repeating: 0, count: n)
        var buf = [Float](repeating: 0, count: k)
        let gains = frames.map { f in frames[0].meanLum / (f.meanLum == 0 ? 1 : f.meanLum) }
        let grays = frames.map { $0.gray }
        for i in 0..<n {
            for j in 0..<k { buf[j] = Float(Double(grays[j][i]) * gains[j]) }
            // Einfügesortierung, k ist klein
            for a in 1..<k {
                let v = buf[a]
                var b = a - 1
                while b >= 0 && buf[b] > v {
                    buf[b + 1] = buf[b]
                    b -= 1
                }
                buf[b + 1] = v
            }
            out[i] = buf[k >> 1]
        }
        var sum = 0.0
        for i in 0..<n { sum += Double(out[i]) }
        return Background(width: width, height: height, gray: out, meanLum: sum / Double(n))
    }

    /** Weicht das Pixel (x, y) vom Hintergrund ab? gain gleicht Lampenflackern aus. */
    @inline(__always)
    func isForeground(_ img: Prepared, _ x: Int, _ y: Int, _ gain: Double, _ threshold: Double = 22) -> Bool {
        let i = y * width + x
        return abs(Double(img.gray[i]) * gain - Double(gray[i])) > threshold
    }

    func gainFor(_ img: Prepared) -> Double {
        meanLum / (img.meanLum == 0 ? 1 : img.meanLum)
    }

    /** Anteil Vordergrund in einer Ellipse um (cx, cy) mit Halbachsen hw, hh. */
    func foregroundFraction(_ img: Prepared, _ cx: Double, _ cy: Double, _ hw: Double, _ hh: Double) -> Double {
        let gain = gainFor(img)
        var n = 0
        var fg = 0
        let x0 = max(0, Int((cx - hw).rounded(.down)))
        let x1 = min(width - 1, Int((cx + hw).rounded(.up)))
        let y0 = max(0, Int((cy - hh).rounded(.down)))
        let y1 = min(height - 1, Int((cy + hh).rounded(.up)))
        let step = max(1, Int((min(hw, hh) / 6).rounded(.down)))
        if y0 > y1 || x0 > x1 { return 0 }
        var y = y0
        while y <= y1 {
            var x = x0
            while x <= x1 {
                let nx = (Double(x) - cx) / hw
                let ny = (Double(y) - cy) / hh
                if nx * nx + ny * ny <= 1 {
                    n += 1
                    if isForeground(img, x, y, gain) { fg += 1 }
                }
                x += step
            }
            y += step
        }
        return n > 0 ? Double(fg) / Double(n) : 0
    }
}
