import Foundation

/**
 * Gewichtete normierte Kreuzkorrelation (NCC), wie src/tracking/ncc.ts. Unempfindlich gegen
 * Helligkeit und Kontrast, also auch gegen Lampenflackern. Das Gewicht betont die Objektmitte.
 * Gespeichert wird in Float (wie Float32Array), gerechnet in Double (wie JavaScript).
 */
struct Tpl {
    let w: Int
    let h: Int
    let gray: [Float]
    let wgt: [Float]
    /** wgt · (gray − gewichteter Mittelwert) */
    let wt: [Float]
    let W: Double
    let tn: Double
}

func makeTpl(_ gray: [Float], _ w: Int, _ h: Int, _ wgt: [Float]) -> Tpl {
    let n = w * h
    var W = 0.0
    var m = 0.0
    for i in 0..<n {
        W += Double(wgt[i])
        m += Double(wgt[i]) * Double(gray[i])
    }
    m /= W == 0 ? 1 : W
    var wt = [Float](repeating: 0, count: n)
    var tn2 = 0.0
    for i in 0..<n {
        let t = Double(gray[i]) - m
        wt[i] = Float(Double(wgt[i]) * t)
        tn2 += Double(wgt[i]) * t * t
    }
    return Tpl(w: w, h: h, gray: gray, wgt: wgt, wt: wt, W: W, tn: tn2.squareRoot())
}

/** Ausgangsgewicht: weiche Ellipse, Rand etwa 0,2. */
func ellipseWeights(_ w: Int, _ h: Int, _ sigma: Double = 0.55) -> [Float] {
    var out = [Float](repeating: 0, count: w * h)
    let hw0 = Double(w - 1) / 2
    let hh0 = Double(h - 1) / 2
    let hw = hw0 == 0 ? 1 : hw0
    let hh = hh0 == 0 ? 1 : hh0
    for y in 0..<h {
        for x in 0..<w {
            let nx = (Double(x) - Double(w - 1) / 2) / (hw + 0.5)
            let ny = (Double(y) - Double(h - 1) / 2) / (hh + 0.5)
            out[y * w + x] = Float(exp(-(nx * nx + ny * ny) / (2 * sigma * sigma)))
        }
    }
    return out
}

/** Halbe Auflösung (2×2-Mittel), für die Grobsuche. */
func halve(_ t: Tpl) -> Tpl {
    let w2 = max(2, t.w >> 1)
    let h2 = max(2, t.h >> 1)
    var gray = [Float](repeating: 0, count: w2 * h2)
    var wgt = [Float](repeating: 0, count: w2 * h2)
    for y in 0..<h2 {
        for x in 0..<w2 {
            let x0 = min(t.w - 1, x * 2)
            let y0 = min(t.h - 1, y * 2)
            let x1 = min(t.w - 1, x0 + 1)
            let y1 = min(t.h - 1, y0 + 1)
            let i = y * w2 + x
            let g = Double(t.gray[y0 * t.w + x0]) + Double(t.gray[y0 * t.w + x1]) + Double(t.gray[y1 * t.w + x0]) + Double(t.gray[y1 * t.w + x1])
            let k = Double(t.wgt[y0 * t.w + x0]) + Double(t.wgt[y0 * t.w + x1]) + Double(t.wgt[y1 * t.w + x0]) + Double(t.wgt[y1 * t.w + x1])
            gray[i] = Float(g / 4)
            wgt[i] = Float(k / 4)
        }
    }
    return makeTpl(gray, w2, h2, wgt)
}

/**
 * NCC der Schablone mit der linken oberen Ecke (x0, y0) im Bild. −2, wenn sie nicht ganz hineinpasst.
 * Heißeste Schleife des Trackers: ohne Bereichsprüfung über rohe Zeiger.
 */
@inline(__always)
func nccAt(_ img: UnsafeBufferPointer<Float>, _ stride: Int, _ imgH: Int, _ x0: Int, _ y0: Int, _ t: Tpl) -> Double {
    if x0 < 0 || y0 < 0 || x0 + t.w > stride || y0 + t.h > imgH { return -2 }
    var sp = 0.0
    var spp = 0.0
    var spt = 0.0
    let w = t.w
    let h = t.h
    t.wgt.withUnsafeBufferPointer { wgt in
        t.wt.withUnsafeBufferPointer { wt in
            var i = 0
            for y in 0..<h {
                let base = (y0 + y) * stride + x0
                for x in 0..<w {
                    let p = Double(img[base + x])
                    let g = Double(wgt[i])
                    sp += g * p
                    spp += g * p * p
                    spt += Double(wt[i]) * p
                    i += 1
                }
            }
        }
    }
    let v = spp - (sp * sp) / t.W
    if v < 1e-3 * t.W { return 0 }
    let den = v.squareRoot() * t.tn
    return den < 1e-9 ? 0 : spt / den
}

/** Subpixel-Versatz aus drei Werten (Parabel durch die Spitze), begrenzt auf ±0,5. */
@inline(__always) func parabolaOffset(_ l: Double, _ c: Double, _ r: Double) -> Double {
    let d = l - 2 * c + r
    if d >= -1e-9 { return 0 }
    let o = (0.5 * (l - r)) / d
    return o < -0.5 ? -0.5 : o > 0.5 ? 0.5 : o
}
