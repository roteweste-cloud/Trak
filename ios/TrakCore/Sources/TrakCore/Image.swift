/** Bild für den Tracker: Helligkeit als Float plus Originalpixel (RGBA) für Farbvergleiche. */
public final class Prepared {
    public let width: Int
    public let height: Int
    public let gray: [Float]
    public let rgba: [UInt8]
    /** Original-Pixel je Arbeits-Pixel. */
    public let scale: Double
    /** Mittlere Helligkeit, zum Ausgleich von Lampenflackern. */
    public let meanLum: Double

    /** Aus RGBA (4 Byte je Pixel, dicht gepackt). */
    public init(width: Int, height: Int, rgba: [UInt8], scale: Double) {
        precondition(rgba.count >= width * height * 4)
        let n = width * height
        var gray = [Float](repeating: 0, count: n)
        var sum = 0.0
        rgba.withUnsafeBufferPointer { d in
            gray.withUnsafeMutableBufferPointer { g in
                var j = 0
                for i in 0..<n {
                    let v = 0.299 * Double(d[j]) + 0.587 * Double(d[j + 1]) + 0.114 * Double(d[j + 2])
                    g[i] = Float(v)
                    sum += v
                    j += 4
                }
            }
        }
        self.width = width
        self.height = height
        self.gray = gray
        self.rgba = rgba
        self.scale = scale
        self.meanLum = sum / Double(max(1, n))
    }

    /** Aus BGRA mit Zeilenabstand (so liefert AVFoundation die Bilder). */
    public convenience init(width: Int, height: Int, bgra: UnsafePointer<UInt8>, bytesPerRow: Int, scale: Double) {
        var rgba = [UInt8](repeating: 255, count: width * height * 4)
        rgba.withUnsafeMutableBufferPointer { out in
            for y in 0..<height {
                let row = bgra + y * bytesPerRow
                var o = y * width * 4
                for x in 0..<width {
                    let s = x * 4
                    out[o] = row[s + 2]
                    out[o + 1] = row[s + 1]
                    out[o + 2] = row[s]
                    o += 4
                }
            }
        }
        self.init(width: width, height: height, rgba: rgba, scale: scale)
    }
}

/** Bilinear abgetastete Helligkeit; (x, y) in Pixelindex-Koordinaten (Pixelmitte = ganzzahlig). */
@inline(__always) func sampleGray(_ img: Prepared, _ x: Double, _ y: Double) -> Double {
    let w = img.width
    let h = img.height
    let cx = x < 0 ? 0 : x > Double(w - 1) ? Double(w - 1) : x
    let cy = y < 0 ? 0 : y > Double(h - 1) ? Double(h - 1) : y
    let x0 = Int(cx.rounded(.down))
    let y0 = Int(cy.rounded(.down))
    let x1 = x0 + 1 < w ? x0 + 1 : x0
    let y1 = y0 + 1 < h ? y0 + 1 : y0
    let fx = cx - Double(x0)
    let fy = cy - Double(y0)
    let g = img.gray
    let a = Double(g[y0 * w + x0]) * (1 - fx) + Double(g[y0 * w + x1]) * fx
    let b = Double(g[y1 * w + x0]) * (1 - fx) + Double(g[y1 * w + x1]) * fx
    return a * (1 - fy) + b * fy
}
