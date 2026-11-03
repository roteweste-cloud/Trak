/** Erkennung per Fingertipp, wie src/tracking/detect.ts. */

private struct Region {
    var area = 0
    var minX: Int
    var maxX: Int
    var minY: Int
    var maxY: Int
    var touches = false
    var sum: (Double, Double, Double) = (0, 0, 0)
    var sum2: (Double, Double, Double) = (0, 0, 0)

    init(_ sx: Int, _ sy: Int) {
        minX = sx
        maxX = sx
        minY = sy
        maxY = sy
    }
}

private struct Window {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

private let neighbours: [(Int, Int)] = [(1, 0), (-1, 0), (0, 1), (0, -1)]

private func grow(_ img: Prepared, _ sx: Int, _ sy: Int, _ thr: Int, _ win: Window, _ seed: (Int, Int, Int)) -> Region {
    let width = img.width
    let ww = win.width
    let wh = win.height
    var seen = [UInt8](repeating: 0, count: ww * wh)
    var stack = [Int32](repeating: 0, count: ww * wh)
    let (sr, sg, sb) = seed
    let thr2 = thr * thr
    var sp = 0
    var reg = Region(sx, sy)
    let lx = sx - win.x
    let ly = sy - win.y
    stack[sp] = Int32(ly * ww + lx)
    sp += 1
    seen[ly * ww + lx] = 1
    img.rgba.withUnsafeBufferPointer { rgba in
        while sp > 0 {
            sp -= 1
            let cur = Int(stack[sp])
            let x = cur % ww
            let y = cur / ww
            let gx = x + win.x
            let gy = y + win.y
            let o = (gy * width + gx) * 4
            let r = Double(rgba[o])
            let g = Double(rgba[o + 1])
            let b = Double(rgba[o + 2])
            reg.area += 1
            reg.sum.0 += r; reg.sum.1 += g; reg.sum.2 += b
            reg.sum2.0 += r * r; reg.sum2.1 += g * g; reg.sum2.2 += b * b
            if gx < reg.minX { reg.minX = gx }
            if gx > reg.maxX { reg.maxX = gx }
            if gy < reg.minY { reg.minY = gy }
            if gy > reg.maxY { reg.maxY = gy }
            if x == 0 || y == 0 || x == ww - 1 || y == wh - 1 { reg.touches = true }
            for (ox, oy) in neighbours {
                let nx = x + ox
                let ny = y + oy
                if nx < 0 || ny < 0 || nx >= ww || ny >= wh { continue }
                let ni = ny * ww + nx
                if seen[ni] != 0 { continue }
                let po = ((ny + win.y) * width + nx + win.x) * 4
                let dr = Int(rgba[po]) - sr
                let dg = Int(rgba[po + 1]) - sg
                let db = Int(rgba[po + 2]) - sb
                if dr * dr + dg * dg + db * db > thr2 { continue }
                seen[ni] = 1
                stack[sp] = Int32(ni)
                sp += 1
            }
        }
    }
    return reg
}

private func growMask(_ sx: Int, _ sy: Int, _ win: Window, _ inside: (Int, Int) -> Bool) -> Region {
    let ww = win.width
    let wh = win.height
    var seen = [UInt8](repeating: 0, count: ww * wh)
    var stack = [Int32](repeating: 0, count: ww * wh)
    var sp = 0
    var reg = Region(sx, sy)
    let start = (sy - win.y) * ww + (sx - win.x)
    stack[sp] = Int32(start)
    sp += 1
    seen[start] = 1
    while sp > 0 {
        sp -= 1
        let cur = Int(stack[sp])
        let x = cur % ww
        let y = cur / ww
        let gx = x + win.x
        let gy = y + win.y
        reg.area += 1
        if gx < reg.minX { reg.minX = gx }
        if gx > reg.maxX { reg.maxX = gx }
        if gy < reg.minY { reg.minY = gy }
        if gy > reg.maxY { reg.maxY = gy }
        if x == 0 || y == 0 || x == ww - 1 || y == wh - 1 { reg.touches = true }
        for (ox, oy) in neighbours {
            let nx = x + ox
            let ny = y + oy
            if nx < 0 || ny < 0 || nx >= ww || ny >= wh { continue }
            let ni = ny * ww + nx
            if seen[ni] != 0 { continue }
            if !inside(nx + win.x, ny + win.y) { continue }
            seen[ni] = 1
            stack[sp] = Int32(ni)
            sp += 1
        }
    }
    return reg
}

private func seedColor(_ img: Prepared, _ x: Int, _ y: Int) -> (Int, Int, Int) {
    var rs: [Int] = []
    var gs: [Int] = []
    var bs: [Int] = []
    for dy in -2...2 {
        for dx in -2...2 {
            let px = clampI(x + dx, 0, img.width - 1)
            let py = clampI(y + dy, 0, img.height - 1)
            let o = (py * img.width + px) * 4
            rs.append(Int(img.rgba[o]))
            gs.append(Int(img.rgba[o + 1]))
            bs.append(Int(img.rgba[o + 2]))
        }
    }
    func med(_ a: [Int]) -> Int { a.sorted()[a.count >> 1] }
    return (med(rs), med(gs), med(bs))
}

private func classify(_ w: Int, _ h: Int, _ area: Int) -> ObjectKind {
    let fill = Double(area) / Double(max(1, w * h))
    let aspect = Double(w) / Double(max(1, h))
    let roundish = aspect > 0.75 && aspect < 1.33
    if roundish && fill > 0.62 && fill < 0.92 { return .ball }
    if aspect >= 1.33 || aspect <= 0.75 || fill >= 0.88 { return .cart }
    return roundish ? .ball : .cart
}

/**
 * Findet das Objekt unter dem Fingertipp. Farbregion mit selbst gewählter Schwelle (die Schwelle,
 * bei der die Fläche am stabilsten bleibt); bei festem Hintergrund zusätzlich über die Abweichung
 * vom Hintergrundbild. `tap` in Arbeits-Pixeln.
 */
public func detectObject(_ img: Prepared, tap: Vec2, background bg: Background?) -> Detection? {
    let sx = clampI(jsRound(tap.x - 0.5), 0, img.width - 1)
    let sy = clampI(jsRound(tap.y - 0.5), 0, img.height - 1)
    let maxR = jsRound(Double(min(img.width, img.height)) * 0.3)
    let win = Window(
        x: max(0, sx - maxR),
        y: max(0, sy - maxR),
        width: min(img.width, sx + maxR + 1) - max(0, sx - maxR),
        height: min(img.height, sy + maxR + 1) - max(0, sy - maxR)
    )
    let seed = seedColor(img, sx, sy)
    let thresholds = [10, 16, 24, 34, 46, 60, 78]
    let regions = thresholds.map { grow(img, sx, sy, $0, win, seed) }

    let minArea = 20
    var pick = -1
    var bestStab = Double.infinity
    for k in 0..<(regions.count - 1) {
        let a = regions[k]
        let b = regions[k + 1]
        if a.area < minArea || a.touches || b.touches { continue }
        let stab = Double(b.area - a.area) / Double(b.area)
        if stab < bestStab {
            bestStab = stab
            pick = k
        }
    }
    if pick < 0 {
        for k in 0..<regions.count where regions[k].area >= minArea && !regions[k].touches {
            pick = k
            break
        }
    }
    if pick < 0 { return nil }
    let reg = regions[pick]
    var minX = reg.minX
    var maxX = reg.maxX
    var minY = reg.minY
    var maxY = reg.maxY
    var area = reg.area
    var hint: String? = nil

    // Hintergrund-Vorschlag: häufig vollständiger (ganzes Objekt statt nur eine Farbfläche).
    if let bg = bg, bg.width == img.width, bg.height == img.height {
        let gain = bg.gainFor(img)
        var fx = -1
        var fy = -1
        var best = Int.max
        for dy in -6...6 {
            for dx in -6...6 {
                let px = sx + dx
                let py = sy + dy
                if px < 0 || py < 0 || px >= img.width || py >= img.height { continue }
                if bg.isForeground(img, px, py, gain) && dx * dx + dy * dy < best {
                    best = dx * dx + dy * dy
                    fx = px
                    fy = py
                }
            }
        }
        if fx >= 0 {
            let f = growMask(fx, fy, win) { x, y in bg.isForeground(img, x, y, gain) }
            let w = f.maxX - f.minX + 1
            let h = f.maxY - f.minY + 1
            let ratio = Double(f.area) / Double(max(1, area))
            if !f.touches && ratio > 0.6 && ratio < 4 && w >= 6 && h >= 6 && Double(f.area) / Double(w * h) > 0.4 {
                minX = f.minX; maxX = f.maxX; minY = f.minY; maxY = f.maxY; area = f.area
            }
        }
    }

    let w = maxX - minX + 1
    let h = maxY - minY + 1
    let kind = classify(w, h, area)
    if max(w, h) < 9 {
        hint = "Das Objekt ist sehr klein im Bild. Beim Filmen näher heranzugehen verbessert die Messung."
    } else if bestStab > 0.5 {
        hint = "Der Rand des Objekts ist nicht eindeutig. Prüfe den Rahmen und ziehe ihn bei Bedarf zurecht."
    }

    let n = Double(reg.area)
    let mean = [reg.sum.0 / n, reg.sum.1 / n, reg.sum.2 / n]
    let variance = (reg.sum2.0 / n - mean[0] * mean[0] + reg.sum2.1 / n - mean[1] * mean[1] + reg.sum2.2 / n - mean[2] * mean[2]) / 3
    let tol = max(28, 2.4 * max(0, variance).squareRoot())
    let box = Rect(x: Double(minX), y: Double(minY), width: Double(w), height: Double(h))
    let confidence = clamp(1 - bestStab * 1.5, 0.2, 1) * (hint != nil ? 0.7 : 1)
    return Detection(box: box, kind: kind, confidence: confidence, hint: hint, color: ObjectColor(mean: mean, tol: tol))
}
