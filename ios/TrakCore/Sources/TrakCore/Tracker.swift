/** Verfolgen von Bild zu Bild, wie src/tracking/tracker.ts. */

public struct TrackerInit {
    /** Rahmen des Objekts in Arbeits-Pixeln. */
    public var box: Rect
    public var kind: ObjectKind
    public var color: ObjectColor?
    public init(box: Rect, kind: ObjectKind, color: ObjectColor?) {
        self.box = box
        self.kind = kind
        self.color = color
    }
}

public struct StepResult {
    /** Mitte des Objekts in Arbeits-Pixeln (Pixelmitte = +0,5). */
    public var x: Double
    public var y: Double
    public var status: TrackStatus
    public var confidence: Double
    public var ncc: Double
    public var dominance: Double
    /** true: Objekt verloren, der Lauf muss anhalten. */
    public var lost: Bool
}

private struct Candidate {
    var x: Double
    var y: Double
    var ncc: Double
    var adj: Double
}

private func odd(_ v: Double) -> Int {
    let n = max(7, jsRound(v))
    return n % 2 == 1 ? n : n + 1
}

/** Stabile Sortierung (wie Array.prototype.sort), absteigend nach `key`. */
private func stableSortDescending<T>(_ a: [T], by key: (T) -> Double) -> [T] {
    a.enumerated().sorted { l, r in
        let kl = key(l.element)
        let kr = key(r.element)
        return kl != kr ? kl > kr : l.offset < r.offset
    }.map { $0.element }
}

/**
 * Verfolgt ein Objekt von Bild zu Bild: Kalman-Vorhersage, Grobsuche in einer Pyramide,
 * Feinsuche mit Subpixel, Bewertung nach Ähnlichkeit, Nähe zur Vorhersage, Farbe und
 * Hintergrund. Unsicherheit wird gemeldet, nie verschwiegen.
 */
public final class Tracker {
    public let size: Double
    private let cfg: TrackerConfig
    private var kx = Kalman1D()
    private var ky = Kalman1D()
    private let anchor: Tpl
    private var adapt: Tpl
    private var levels: [Tpl] = []
    private let maxLevel: Int
    private let tw: Int
    private let th: Int
    private let refLum: Double
    private var refColor: [Double]?
    private let color: ObjectColor?
    private let bg: Background?
    private var bgUsable = false
    private var steps = 0
    private var lastT: Double
    private var missSec = 0.0
    public private(set) var isLost = false

    public init(_ img: Prepared, _ initial: TrackerInit, t0: Double, background bg: Background?, config cfg: TrackerConfig = .default) {
        self.cfg = cfg
        self.color = initial.color
        self.bg = bg
        self.lastT = t0
        self.refLum = img.meanLum
        let bw = initial.box.width
        let bh = initial.box.height
        self.size = max(bw, bh)
        // Mitte in Pixelindex-Koordinaten
        let cx = initial.box.x + bw / 2 - 0.5
        let cy = initial.box.y + bh / 2 - 0.5
        let tw = odd(bw * (1 + 2 * cfg.templateMargin))
        let th = odd(bh * (1 + 2 * cfg.templateMargin))
        self.tw = tw
        self.th = th
        var gray = [Float](repeating: 0, count: tw * th)
        for y in 0..<th {
            for x in 0..<tw {
                gray[y * tw + x] = Float(sampleGray(img, cx + Double(x) - Double(tw - 1) / 2, cy + Double(y) - Double(th - 1) / 2))
            }
        }
        var usable = false
        if let bg = bg, bg.width == img.width, bg.height == img.height {
            let frac = bg.foregroundFraction(img, cx, cy, max(2, bw / 2), max(2, bh / 2))
            usable = frac >= 0.4
        }
        bgUsable = usable
        var weights = ellipseWeights(tw, th, initial.kind == .cart ? 0.75 : 0.55)
        // Alles außerhalb des Objekts (Rand der Vorlage) zählt wenig: Hintergrund hinter dem Objekt
        // ändert sich, sobald es sich bewegt, und würde die Korrelation sonst drücken.
        for y in 0..<th {
            for x in 0..<tw {
                let dx = Double(x) - Double(tw - 1) / 2
                let dy = Double(y) - Double(th - 1) / 2
                let nx = dx / (bw / 2)
                let ny = dy / (bh / 2)
                let inside = initial.kind == .ball ? nx * nx + ny * ny <= 1.15 : abs(nx) <= 1.05 && abs(ny) <= 1.05
                if inside { continue }
                var f = cfg.marginWeight
                if usable, let bg = bg,
                   !bg.isForeground(img, clampI(jsRound(cx + dx), 0, img.width - 1), clampI(jsRound(cy + dy), 0, img.height - 1), 1) {
                    f *= 0.25
                }
                weights[y * tw + x] = Float(Double(weights[y * tw + x]) * f)
            }
        }
        anchor = makeTpl(gray, tw, th, weights)
        adapt = makeTpl(gray, tw, th, weights)
        let minDim = min(tw, th)
        maxLevel = minDim < 24 ? 0 : minDim < 48 ? 1 : 2
        levels = buildLevels()

        refColor = centerColor(img, cx, cy, 1)

        kx.initState(cx, 0.5, size * 40, size * 200)
        ky.initState(cy, 0.5, size * 40, size * 200)
    }

    /** Mittlere Farbe in der Objektmitte, auf die Helligkeit des Startbildes umgerechnet. */
    private func centerColor(_ img: Prepared, _ cx: Double, _ cy: Double, _ gain: Double) -> [Double]? {
        let rx = max(1, Int((Double(tw) * 0.18).rounded(.down)))
        let ry = max(1, Int((Double(th) * 0.18).rounded(.down)))
        var r = 0.0, g = 0.0, b = 0.0
        var n = 0
        let rcx = jsRound(cx)
        let rcy = jsRound(cy)
        for y in (rcy - ry)...(rcy + ry) {
            for x in (rcx - rx)...(rcx + rx) {
                if x < 0 || y < 0 || x >= img.width || y >= img.height { continue }
                let o = (y * img.width + x) * 4
                r += Double(img.rgba[o]); g += Double(img.rgba[o + 1]); b += Double(img.rgba[o + 2])
                n += 1
            }
        }
        if n == 0 { return nil }
        let k = Double(n)
        return [(r / k) * gain, (g / k) * gain, (b / k) * gain]
    }

    private struct Level {
        var data: [Float]
        var w: Int
        var h: Int
    }

    /**
     * Suche in einer Pyramide: Grobsuche auf der gröbsten Stufe über den ganzen Suchbereich,
     * dann Verfeinern der besten Spitzen Stufe für Stufe bis zur vollen Auflösung mit Subpixel.
     */
    private func search(_ img: Prepared, _ px: Double, _ py: Double, _ radius: Double) -> [Candidate] {
        let hw = Double(tw - 1) / 2
        let hh = Double(th - 1) / 2
        let L = maxLevel
        let unit = 1 << L
        let u = Double(unit)
        let rx0 = max(0, Int(((px - radius - hw) / u).rounded(.down)) * unit)
        let ry0 = max(0, Int(((py - radius - hh) / u).rounded(.down)) * unit)
        let rx1 = min(img.width, Int((px + radius + hw).rounded(.up)) + 1)
        let ry1 = min(img.height, Int((py + radius + hh).rounded(.up)) + 1)
        let rw = rx1 - rx0
        let rh = ry1 - ry0
        if rw < tw || rh < th { return [] }

        // Bildstufen des Suchbereichs: 0 = Originalbild, 1.. = verkleinerte Kopien des Bereichs
        var lv: [Level] = [Level(data: img.gray, w: img.width, h: img.height)]
        if L >= 1 {
            for l in 1...L {
                let w = l == 1 ? rw >> 1 : lv[l - 1].w >> 1
                let h = l == 1 ? rh >> 1 : lv[l - 1].h >> 1
                var data = [Float](repeating: 0, count: max(0, w * h))
                if w > 0 && h > 0 {
                    if l == 1 {
                        img.gray.withUnsafeBufferPointer { g in
                            for y in 0..<h {
                                let r0 = (ry0 + y * 2) * img.width + rx0
                                let r1 = r0 + img.width
                                for x in 0..<w {
                                    let a = r0 + x * 2
                                    let b = r1 + x * 2
                                    data[y * w + x] = Float((Double(g[a]) + Double(g[a + 1]) + Double(g[b]) + Double(g[b + 1])) * 0.25)
                                }
                            }
                        }
                    } else {
                        let p = lv[l - 1]
                        for y in 0..<h {
                            for x in 0..<w {
                                let a = y * 2 * p.w + x * 2
                                data[y * w + x] = Float((Double(p.data[a]) + Double(p.data[a + 1]) + Double(p.data[a + p.w]) + Double(p.data[a + p.w + 1])) * 0.25)
                            }
                        }
                    }
                }
                lv.append(Level(data: data, w: w, h: h))
            }
        }

        // Grobsuche auf Stufe L
        let top = lv[L]
        let tpl = levels[L]
        let nx = top.w - tpl.w + 1
        let ny = top.h - tpl.h + 1
        if nx < 1 || ny < 1 { return [] }
        var score = [Float](repeating: -2, count: nx * ny)
        let r2 = (radius + u) * (radius + u)
        let cOffX = Double(tpl.w * unit - 1) / 2
        let cOffY = Double(tpl.h * unit - 1) / 2
        top.data.withUnsafeBufferPointer { d in
            for j in 0..<ny {
                for i in 0..<nx {
                    let dx = Double((L == 0 ? 0 : rx0) + unit * i) + cOffX - px
                    let dy = Double((L == 0 ? 0 : ry0) + unit * j) + cOffY - py
                    if dx * dx + dy * dy > r2 { continue }
                    score[j * nx + i] = Float(nccAt(d, top.w, top.h, i, j, tpl))
                }
            }
        }
        var peaks: [(i: Int, j: Int, s: Double)] = []
        for j in 0..<ny {
            for i in 0..<nx {
                let s = score[j * nx + i]
                if s < 0.25 { continue }
                var isMax = true
                outer: for dj in -1...1 {
                    for di in -1...1 {
                        if di == 0 && dj == 0 { continue }
                        let ii = i + di
                        let jj = j + dj
                        if ii < 0 || jj < 0 || ii >= nx || jj >= ny { continue }
                        if score[jj * nx + ii] > s {
                            isMax = false
                            break outer
                        }
                    }
                }
                if isMax { peaks.append((i, j, Double(s))) }
            }
        }
        peaks = stableSortDescending(peaks) { $0.s }
        let minDist = max(3, size * 0.5) / u
        var chosen: [(i: Int, j: Int, s: Double)] = []
        for p in peaks {
            if chosen.count >= 6 { break }
            if chosen.allSatisfy({ c in hypot2(Double(c.i - p.i), Double(c.j - p.j)) >= minDist }) { chosen.append(p) }
        }

        var out: [Candidate] = []
        img.gray.withUnsafeBufferPointer { gray in
            for p in chosen {
                var tx = p.i
                var ty = p.j
                // Stufe für Stufe verfeinern (±2), Koordinaten wachsen mit 2 je Stufe
                var l = L - 1
                while l >= 1 {
                    tx *= 2
                    ty *= 2
                    var best = -2.0
                    var bx = tx
                    var by = ty
                    lv[l].data.withUnsafeBufferPointer { d in
                        for dy in -2...2 {
                            for dx in -2...2 {
                                let s = nccAt(d, lv[l].w, lv[l].h, tx + dx, ty + dy, levels[l])
                                if s > best {
                                    best = s
                                    bx = tx + dx
                                    by = ty + dy
                                }
                            }
                        }
                    }
                    tx = bx
                    ty = by
                    l -= 1
                }
                // Volle Auflösung: obere linke Ecke in Bildkoordinaten
                let tlx = L == 0 ? tx : rx0 + tx * 2
                let tly = L == 0 ? ty : ry0 + ty * 2
                let R = 2
                var grid = [Double](repeating: 0, count: (2 * R + 1) * (2 * R + 1))
                var best = -2.0
                var bx = 0
                var by = 0
                var k = 0
                for dy in -R...R {
                    for dx in -R...R {
                        let s = nccAt(gray, img.width, img.height, tlx + dx, tly + dy, adapt)
                        grid[k] = s
                        k += 1
                        if s > best {
                            best = s
                            bx = dx
                            by = dy
                        }
                    }
                }
                if best < 0 { continue }
                func at(_ dx: Int, _ dy: Int) -> Double { grid[(dy + R) * (2 * R + 1) + dx + R] }
                let ox = bx > -R && bx < R ? parabolaOffset(at(bx - 1, by), best, at(bx + 1, by)) : 0
                let oy = by > -R && by < R ? parabolaOffset(at(bx, by - 1), best, at(bx, by + 1)) : 0
                // Ankerschablone als Gegenprobe, schützt vor Abdriften der adaptiven
                let a = nccAt(gray, img.width, img.height, tlx + bx, tly + by, anchor)
                let ncc = max(best, a * 0.97)
                out.append(Candidate(x: Double(tlx + bx) + ox + hw, y: Double(tly + by) + oy + hh, ncc: ncc, adj: ncc))
            }
        }
        return out
    }

    public func step(_ img: Prepared, t: Double) -> StepResult {
        var dt = t - lastT
        if !(dt > 0) { dt = 1e-3 }
        lastT = t
        let q = (cfg.jerkSizeFactor * size) * (cfg.jerkSizeFactor * size)
        kx.predict(dt, q)
        ky.predict(dt, q)
        let px = kx.x[0]
        let py = ky.x[0]
        let posSd = max(kx.posVar, ky.posVar).squareRoot()
        let gate = size * 0.6 + 3.5 * posSd + 3
        var radius: Double
        if steps < cfg.bootstrapSteps {
            radius = max(cfg.bootstrapRadius * Double(max(img.width, img.height)), size * 1.5)
        } else {
            radius = gate
            if missSec > cfg.predictSec {
                radius *= 1 + (2 * (missSec - cfg.predictSec)) / max(1e-6, cfg.lostSec - cfg.predictSec)
            }
        }
        radius = min(radius, Double(max(img.width, img.height)) / 2)
        steps += 1

        let gain = refLum / (img.meanLum == 0 ? 1 : img.meanLum)
        var cands = search(img, px, py, radius)
        for idx in cands.indices {
            var c = cands[idx]
            let d = hypot2(c.x - px, c.y - py) / gate
            c.adj = c.ncc - cfg.proximityWeight * min(1, d * d)
            if let ref = refColor, let col = centerColor(img, c.x, c.y, gain) {
                let dc = (pow2(col[0] - ref[0]) + pow2(col[1] - ref[1]) + pow2(col[2] - ref[2])).squareRoot()
                c.adj -= cfg.colorWeight * clamp(dc / (color.map { $0.tol * 2 } ?? 80), 0, 1)
            }
            if bgUsable, let bg = bg {
                let frac = bg.foregroundFraction(img, c.x, c.y, max(2, Double(tw) / 3), max(2, Double(th) / 3))
                c.adj -= 0.12 * (1 - min(1, frac * 2))
            }
            cands[idx] = c
        }
        cands = stableSortDescending(cands) { $0.adj }
        let best = cands.first
        let second = cands.count > 1 ? cands[1] : nil
        let missing = missSec > 0
        let accept = best != nil && best!.ncc >= (missing ? cfg.reacquireThreshold : cfg.matchThreshold)

        guard accept, let b = best else {
            missSec += dt
            let lost = missSec > cfg.lostSec
            if lost { isLost = true }
            return StepResult(x: px + 0.5, y: py + 0.5, status: lost ? .lost : .predicted, confidence: 0, ncc: best?.ncc ?? 0, dominance: 0, lost: lost)
        }

        let mx = b.x
        let my = b.y
        let nccEff = b.ncc
        var secondNcc = 0.2
        if let s = second, hypot2(s.x - b.x, s.y - b.y) > size * 0.5 { secondNcc = s.ncc }
        let dominance = b.ncc - max(0.2, secondNcc)

        let r = pow2(cfg.measurementSigma / max(0.4, b.ncc))
        let ix = mx - kx.x[0]
        let iy = my - ky.x[0]
        let sx = kx.P[0] + r
        let sy = ky.P[0] + r
        let mahal = ((ix * ix) / sx + (iy * iy) / sy).squareRoot()
        kx.update(mx, r)
        ky.update(my, r)

        var status = TrackStatus.ok
        let settled = steps > cfg.bootstrapSteps + 2
        // Ein großer Sprung gegenüber der Vorhersage ist verdächtig, auch bei perfekter Korrelation.
        let jump = settled && (mahal > 8 || (mahal > 5 && nccEff < 0.85))
        // Mittlere Korrelation allein ist unverdächtig, wenn der Treffer eindeutig ist und dort liegt, wo ihn die Vorhersage erwartet.
        let consistent = settled && nccEff >= 0.62 && dominance >= 0.25 && mahal < 3
        if (nccEff < cfg.okThreshold && !consistent) || dominance < cfg.okDominance || jump { status = .uncertain }
        if missing { status = .uncertain }
        missSec = 0

        if status == .ok && nccEff >= 0.85 && steps > cfg.bootstrapSteps { updateAdaptive(img, mx, my) }

        return StepResult(
            x: mx + 0.5,
            y: my + 0.5,
            status: status,
            confidence: clamp(min(nccEff, 0.5 + dominance * 2), 0, 1),
            ncc: nccEff,
            dominance: dominance,
            lost: false
        )
    }

    /** Vorsichtig nachführen: nur wenn das Bild auch zur Ankerschablone passt (kein Abdriften). */
    private func updateAdaptive(_ img: Prepared, _ cx: Double, _ cy: Double) {
        var patch = [Float](repeating: 0, count: tw * th)
        for y in 0..<th {
            for x in 0..<tw {
                patch[y * tw + x] = Float(sampleGray(img, cx + Double(x) - Double(tw - 1) / 2, cy + Double(y) - Double(th - 1) / 2))
            }
        }
        let probe = makeTpl(patch, tw, th, anchor.wgt)
        var num = 0.0
        for i in 0..<patch.count { num += Double(probe.wt[i]) * Double(anchor.gray[i]) }
        let den = probe.tn * anchor.tn
        let corr = num / (den == 0 ? 1 : den)
        if corr < 0.6 { return }
        let a = cfg.adaptiveRate
        var mixed = [Float](repeating: 0, count: patch.count)
        // Helligkeit des neuen Ausschnitts an die Schablone angleichen (Gain/Offset), dann mischen
        var sp = 0.0, st = 0.0
        for i in 0..<patch.count {
            sp += Double(adapt.wgt[i]) * Double(patch[i])
            st += Double(adapt.wgt[i]) * Double(adapt.gray[i])
        }
        let off = (st - sp) / adapt.W
        for i in 0..<patch.count { mixed[i] = Float((1 - a) * Double(adapt.gray[i]) + a * (Double(patch[i]) + off)) }
        adapt = makeTpl(mixed, tw, th, adapt.wgt)
        levels = buildLevels()
    }

    private func buildLevels() -> [Tpl] {
        var out = [adapt]
        if maxLevel >= 1 {
            for l in 1...maxLevel { out.append(halve(out[l - 1])) }
        }
        return out
    }
}

@inline(__always) func pow2(_ v: Double) -> Double { v * v }

/** Wie Math.hypot für zwei Werte. */
@inline(__always) func hypot2(_ a: Double, _ b: Double) -> Double { (a * a + b * b).squareRoot() }
