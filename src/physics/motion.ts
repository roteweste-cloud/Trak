// Macht aus verfolgten Punkten eine Bewegung: Beginn und Ende, Stöße, Art der Bewegung, glatte Kurven.

import { clamp, median, quantile, solveLinear } from '../core/math.ts';
import { fitPolynomial } from './fit.ts';
import { fitSpline, type Pin, type Spline } from './spline.ts';

/** Verfolgter Punkt in Bildpunkten, y nach unten */
export interface Spot {
  t: number;
  x: number;
  y: number;
  q: number;
}

/** gerade Bahn · Kreisbogen (Pendel, Kreis) · Wurf bzw. freie Bahn in der Ebene */
export type Kind = 'gerade' | 'bogen' | 'wurf';

export interface Channel {
  key: 's' | 'x' | 'y';
  /** Messwerte an den echten Bildern */
  raw: number[];
  /** gerechnete Kurve; außerhalb der Bewegung null */
  at(t: number, order?: 0 | 1 | 2): number | null;
}

export interface Motion {
  kind: Kind;
  /** Zeiten der echten Bilder, 0 = Beginn der Bewegung */
  t: number[];
  /** Nummern dieser Bilder in der Messung */
  frames: number[];
  channels: Channel[];
  /** Abschnitte ohne Stoß dazwischen */
  phases: { from: number; to: number }[];
  /** Beginn der Bewegung in Videozeit */
  start: number;
  /** gezeigter Bereich, 0 = Beginn */
  from: number;
  to: number;
  /** Einheit der Länge */
  unit: 'm' | 'px';
  circle: { x: number; y: number; r: number } | null;
  /** Messunsicherheit des Orts in der Einheit der Länge */
  noise: number;
  axis: Axis;
  /** Ort und Geschwindigkeit im Bild: x nach rechts, y nach oben, Ursprung oben links */
  place(t: number): { x: number; y: number; vx: number; vy: number } | null;
}

/** Ursprung (Bildpunkte) und bei gerader Bahn die Richtung von s */
export interface Axis {
  x: number;
  y: number;
  dir: [number, number] | null;
}

export interface MotionOptions {
  /** Meter je Bildpunkt; null = ohne Maßstab */
  scale: number | null;
  /** von Hand gewählt, sonst erkennt Trak die Art selbst */
  kind?: Kind | null;
  /** Achse eines anderen Objekts: gleicher Ursprung und gleiche Richtung, damit Kurven vergleichbar sind */
  like?: Axis | null;
  /** von Hand gesetzte Grenzen in Videozeit */
  from?: number | null;
  to?: number | null;
}

const dist = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Ortsrauschen in Bildpunkten: Abweichung von örtlichen Parabeln */
export function spotNoise(p: readonly Spot[]): number {
  const off: number[] = [];
  for (let i = 2; i + 2 < p.length; i++) {
    const near = p.slice(i - 2, i + 3);
    if (near[4]!.t - near[0]!.t > 0.3) continue;
    const t = near.map((s) => s.t);
    for (const k of ['x', 'y'] as const) {
      const f = fitPolynomial(t, near.map((s) => s[k]), 2);
      if (f) off.push(f.sigma);
    }
  }
  return clamp(off.length ? median(off) * 1.2 : 0.3, 0.05, 3);
}

/** Wie viele Punkte ruht das Objekt am Anfang? */
function restLength(p: readonly Spot[], noise: number): number {
  const first = p.slice(0, 5);
  if (first.length < 3) return 0;
  const tol = Math.max(5 * noise, 0.9);
  let n = 0;
  // Die Ruhelage wird mit jedem ruhenden Punkt genauer
  let mx = median(first.slice(0, 3).map((s) => s.x));
  let my = median(first.slice(0, 3).map((s) => s.y));
  for (; n < p.length; n++) {
    const s = p[n]!;
    const next = p[n + 1] ?? s;
    if (Math.hypot(s.x - mx, s.y - my) > tol && Math.hypot(next.x - mx, next.y - my) > tol) break;
    if (n >= 3 && n < 40) {
      const known = p.slice(0, n + 1);
      mx = median(known.map((q) => q.x));
      my = median(known.map((q) => q.y));
    }
  }
  return n >= 3 ? n : 0;
}

/** Genauer Beginn: Ruhe bis t0, danach b·τ + c·τ². Aus der Ruhe heraus ist b = 0. */
function startTime(p: readonly Spot[], rest: number, noise: number): { t: number; still: boolean; x: number; y: number } {
  const x0 = median(p.slice(0, rest).map((s) => s.x));
  const y0 = median(p.slice(0, rest).map((s) => s.y));
  const far = p.slice(rest, rest + 10);
  // Nur der erste kurze Abschnitt: dort ist die Beschleunigung noch gleich
  const use = far.filter((s, k) => k < 4 || s.t - far[0]!.t < 0.2);
  const end = use[use.length - 1]!;
  const d = Math.hypot(end.x - x0, end.y - y0) || 1;
  const ux = (end.x - x0) / d;
  const uy = (end.y - y0) / d;
  const along = (s: Spot): number => (s.x - x0) * ux + (s.y - y0) * uy;
  const list = [...p.slice(Math.max(0, rest - 6), rest), ...use].map((s) => ({ t: s.t, d: along(s) }));
  const lo = p[Math.max(0, rest - 6)]!.t;
  const hi = p[rest]!.t;
  const search = (still: boolean): { t: number; e: number } => {
    let best = { t: hi, e: Infinity };
    for (let k = 0; k <= 240; k++) {
      const t0 = lo + ((hi - lo) * k) / 240;
      let a11 = 0;
      let a12 = 0;
      let a22 = 0;
      let b1 = 0;
      let b2 = 0;
      let all = 0;
      for (const s of list) {
        const u = Math.max(0, s.t - t0);
        a11 += u * u;
        a12 += u ** 3;
        a22 += u ** 4;
        b1 += u * s.d;
        b2 += u * u * s.d;
        all += s.d * s.d;
      }
      let e: number;
      if (still) e = a22 > 0 ? all - (b2 * b2) / a22 : all;
      else {
        const det = a11 * a22 - a12 * a12;
        if (det < 1e-18) continue;
        const b = (b1 * a22 - b2 * a12) / det;
        const c = (a11 * b2 - a12 * b1) / det;
        e = all - b * b1 - c * b2;
      }
      if (e < best.e) best = { t: t0, e };
    }
    return best;
  };
  const calm = search(true);
  const kick = search(false);
  const still = calm.e < 2.2 * kick.e + 12 * noise * noise;
  return { t: still ? calm.t : kick.t, still, x: x0, y: y0 };
}

/** Stöße und Aufpralle: Stellen, an denen die Geschwindigkeit springt */
function findKinks(p: readonly Spot[], noise: number): number[] {
  const n = p.length;
  if (n < 7) return [];
  const step = median(p.slice(1).map((s, i) => s.t - p[i]!.t));
  const count = clamp(Math.round(0.12 / step), 5, 16);
  interface Cut {
    k: number;
    t: number;
    score: number;
  }
  const cuts: Cut[] = [];
  const fit = (list: readonly Spot[], key: 'x' | 'y'): ReturnType<typeof fitPolynomial> =>
    fitPolynomial(list.map((s) => s.t), list.map((s) => s[key]), list.length >= 5 ? 2 : 1);
  const slope = (f: { c: number[] }, t: number): number => (f.c[1] ?? 0) + 2 * (f.c[2] ?? 0) * t;
  const sse = (list: readonly Spot[], fx: { at(t: number): number }, fy: { at(t: number): number }): number =>
    list.reduce((sum, s) => sum + (s.x - fx.at(s.t)) ** 2 + (s.y - fy.at(s.t)) ** 2, 0);
  for (let k = 2; k < n - 3; k++) {
    if (p[k + 1]!.t - p[k]!.t > 0.25) continue;
    const l = p.slice(Math.max(0, k - count + 1), k + 1);
    const r = p.slice(k + 1, k + 1 + count);
    const lx = fit(l, 'x');
    const ly = fit(l, 'y');
    const rx = fit(r, 'x');
    const ry = fit(r, 'y');
    const both = [...l, ...r];
    const bx = fit(both, 'x');
    const by = fit(both, 'y');
    if (!lx || !ly || !rx || !ry || !bx || !by) continue;
    const tm = (p[k]!.t + p[k + 1]!.t) / 2;
    const vl = [slope(lx, tm), slope(ly, tm)] as const;
    const vr = [slope(rx, tm), slope(ry, tm)] as const;
    const jump = Math.hypot(vr[0] - vl[0], vr[1] - vl[1]);
    const fast = Math.max(Math.hypot(...vl), Math.hypot(...vr));
    const span = Math.min(l[l.length - 1]!.t - l[0]!.t, r[r.length - 1]!.t - r[0]!.t);
    if (jump < 0.3 * fast || jump * step < 4 * noise || jump * span < 14 * noise) continue;
    const split = sse(l, lx, ly) + sse(r, rx, ry);
    const single = sse(both, bx, by);
    const floor = both.length * noise * noise;
    if (single < 9 * (split + floor)) continue;
    // Zeitpunkt: Wo treffen sich beide Seiten entlang der Sprungrichtung?
    const ux = (vr[0] - vl[0]) / jump;
    const uy = (vr[1] - vl[1]) / jump;
    const gap = (t: number): number => (rx.at(t) - lx.at(t)) * ux + (ry.at(t) - ly.at(t)) * uy;
    const t = clamp(tm - gap(tm) / jump, p[k]!.t, p[k + 1]!.t);
    cuts.push({ k, t, score: (split + floor) / both.length - 1e-9 * jump });
  }
  cuts.sort((a, b) => a.score - b.score);
  const out: Cut[] = [];
  for (const c of cuts) if (!out.some((o) => Math.abs(o.k - c.k) < count)) out.push(c);
  return out.map((c) => c.t).sort((a, b) => a - b);
}

/** Kreis durch viele Punkte (kleinste Quadrate) */
export function fitCircle(p: readonly { x: number; y: number }[]): { x: number; y: number; r: number; off: number } | null {
  const n = p.length;
  if (n < 5) return null;
  const mx = p.reduce((s, q) => s + q.x / n, 0);
  const my = p.reduce((s, q) => s + q.y / n, 0);
  const a = [0, 1, 2].map(() => [0, 0, 0]);
  const b = [0, 0, 0];
  for (const q of p) {
    const row = [q.x - mx, q.y - my, 1];
    const z = row[0]! ** 2 + row[1]! ** 2;
    for (let i = 0; i < 3; i++) {
      b[i]! += row[i]! * z;
      for (let j = 0; j < 3; j++) a[i]![j]! += row[i]! * row[j]!;
    }
  }
  const s = solveLinear(a, b);
  if (!s) return null;
  let x = s[0]! / 2;
  let y = s[1]! / 2;
  let r = Math.sqrt(Math.max(1e-9, s[2]! + x * x + y * y));
  // Nachbessern: echte Abstände zum Kreis statt der algebraischen Näherung
  for (let it = 0; it < 12; it++) {
    const g = [0, 1, 2].map(() => [0, 0, 0]);
    const e = [0, 0, 0];
    for (const q of p) {
      const dx = q.x - mx - x;
      const dy = q.y - my - y;
      const d = Math.hypot(dx, dy) || 1e-9;
      const j = [-dx / d, -dy / d, -1];
      const res = d - r;
      for (let i = 0; i < 3; i++) {
        e[i]! -= j[i]! * res;
        for (let k = 0; k < 3; k++) g[i]![k]! += j[i]! * j[k]!;
      }
    }
    const d = solveLinear(g, e);
    if (!d || !d.every(Number.isFinite)) break;
    x += d[0]!;
    y += d[1]!;
    r += d[2]!;
    if (Math.hypot(d[0]!, d[1]!, d[2]!) < 1e-4) break;
  }
  const off = Math.sqrt(p.reduce((sum, q) => sum + (Math.hypot(q.x - mx - x, q.y - my - y) - r) ** 2, 0) / n);
  return Number.isFinite(r) ? { x: x + mx, y: y + my, r: Math.abs(r), off } : null;
}

/** Liegen die Punkte rund um den Mittelpunkt (mehr als ein Halbkreis)? */
function encloses(p: readonly Spot[], c: { x: number; y: number }): boolean {
  const a = p.map((s) => Math.atan2(s.y - c.y, s.x - c.x)).sort((x, y) => x - y);
  let gap = a[0]! + 2 * Math.PI - a[a.length - 1]!;
  for (let i = 1; i < a.length; i++) gap = Math.max(gap, a[i]! - a[i - 1]!);
  return gap < Math.PI * 0.9;
}

/** Hauptrichtung der Punktwolke und größter Abstand davon */
function mainLine(p: readonly Spot[]): { x: number; y: number; ux: number; uy: number; long: number; off: number } {
  const n = p.length;
  const x = p.reduce((s, q) => s + q.x / n, 0);
  const y = p.reduce((s, q) => s + q.y / n, 0);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const q of p) {
    xx += (q.x - x) ** 2;
    yy += (q.y - y) ** 2;
    xy += (q.x - x) * (q.y - y);
  }
  const a = 0.5 * Math.atan2(2 * xy, xx - yy);
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  const along = p.map((q) => (q.x - x) * ux + (q.y - y) * uy);
  const across = p.map((q) => Math.abs((q.y - y) * ux - (q.x - x) * uy));
  return { x, y, ux, uy, long: Math.max(...along) - Math.min(...along), off: quantile(across, 0.92) };
}

/**
 * Ab wann fliegt der Körper frei? Davor führt ihn noch die Hand oder ein Tisch.
 * Ausgehend von der Mitte des Flugs wird die Wurfparabel nach beiden Seiten verlängert, solange die Punkte passen.
 */
function freeFlight(p: readonly Spot[], noise: number): { from: number; to: number } | null {
  if (p.length < 6) return null;
  // Unscharfe Videos brauchen mehr Spielraum
  for (const more of [1, 2, 4]) {
    const f = flightWithin(p, more * Math.max(4 * noise, 0.35));
    if (f && f.to - f.from >= 0.5 * p.length) return f;
  }
  return null;
}

function flightWithin(p: readonly Spot[], tol: number): { from: number; to: number } | null {
  const n = p.length;
  const size = Math.max(...p.map((s) => dist(s, p[0]!)), 1);
  const fit = (a: number, b: number): { off(s: Spot): number; sigma: number; g: number } | null => {
    const part = p.slice(a, b);
    const t = part.map((s) => s.t);
    const fx = fitPolynomial(t, part.map((s) => s.x), 1);
    const fy = fitPolynomial(t, part.map((s) => s.y), 2);
    if (!fx || !fy) return null;
    return { off: (s) => Math.hypot(s.x - fx.at(s.t), s.y - fy.at(s.t)), sigma: Math.hypot(fx.sigma, fy.sigma), g: fy.c[2]! };
  };
  const core = Math.max(5, Math.round(0.4 * n));
  let best: { from: number; to: number } | null = null;
  for (const share of [0.75, 0.6, 0.45, 0.3]) {
    let to = Math.min(n, Math.round(share * n) + (core >> 1));
    let from = Math.max(0, to - core);
    let f = fit(from, to);
    if (!f || f.g <= 0 || f.sigma > Math.max(tol, 0.004 * size)) continue;
    for (let grew = true; grew; ) {
      grew = false;
      // Ein einzelner schlechter Punkt beendet den Flug nicht, zwei nacheinander schon
      const fits = (k: number): boolean => k >= 0 && k < n && f!.off(p[k]!) < tol;
      if (fits(to) || fits(to + 1)) {
        to += fits(to) ? 1 : 2;
        grew = true;
      }
      if (fits(from - 1) || fits(from - 2)) {
        from -= fits(from - 1) ? 1 : 2;
        grew = true;
      }
      if (grew) f = fit(from, to) ?? f;
    }
    if (!best || to - from > best.to - best.from) best = { from, to };
  }
  return best;
}

export function analyseMotion(all: readonly Spot[], o: MotionOptions): Motion | null {
  const usable = all.map((s, i) => ({ ...s, i })).filter((s) => Number.isFinite(s.x) && Number.isFinite(s.y));
  const cut = usable.filter((s) => (o.from == null || s.t >= o.from - 1e-6) && (o.to == null || s.t <= o.to + 1e-6));
  const p = cut.length >= 4 ? cut : usable;
  if (p.length < 4) return null;
  const noise = spotNoise(p);
  const k = o.scale ?? 1;

  // Beginn und Ende der Bewegung
  let rest = o.from != null ? 0 : restLength(p, noise);
  if (rest >= p.length - 3) rest = 0;
  const back = [...p].reverse();
  let tail = o.to != null ? 0 : restLength(back, noise);
  if (tail >= p.length - rest - 3) tail = 0;
  const begin = rest ? startTime(p, rest, noise) : null;
  let moving = p.slice(rest, p.length - (tail ? tail - 1 : 0));
  let start = begin?.t ?? moving[0]!.t;

  let kinks = findKinks(moving, noise);
  // Ein Knick, nach dem fast nichts mehr kommt, trennt keinen eigenen Abschnitt ab
  const count = (a: number, b: number): number => moving.filter((s) => s.t >= a && s.t < b).length;
  kinks = kinks.filter((t, i) => count(kinks[i - 1] ?? -Infinity, t) >= 3 && count(t, kinks[i + 1] ?? Infinity) >= 3);

  // Art der Bewegung, beurteilt am längsten Abschnitt
  const line = mainLine(moving);
  const bounds = [-Infinity, ...kinks, Infinity];
  const parts = bounds.slice(1).map((b, i) => moving.filter((s) => s.t >= bounds[i]! && s.t < b));
  const long = parts.reduce((a, b) => (b.length > a.length ? b : a));
  const circle = fitCircle(moving);
  const flight = freeFlight(long, noise);
  const straight = line.off < Math.max(4 * noise, 0.022 * line.long);
  // Beim Pendel liegt der Mittelpunkt über der Bahn, beim Wurf darunter. Ein voller Kreis umschließt ihn.
  const hangs = !!circle && (circle.y < line.y - 0.5 * circle.r || encloses(moving, circle));
  const round = !!circle && hangs && circle.off < Math.max(4 * noise, 0.02 * line.long) && circle.r < 12 * line.long;
  let kind: Kind = o.kind ?? (straight ? 'gerade' : flight ? 'wurf' : round ? 'bogen' : 'wurf');
  if (kind === 'bogen' && !circle) kind = 'wurf';

  // Beim Wurf beginnt die Messung mit dem Loslassen
  let launched = false;
  if (kind === 'wurf' && !o.kind && flight && long === parts[0] && flight.from > 0 && o.from == null) {
    const a = long[flight.from]!;
    moving = moving.filter((s) => s.t >= a.t);
    start = a.t;
    launched = true;
  }
  const end = moving[moving.length - 1]!.t;
  kinks = kinks.filter((t) => t > start && t < end);

  // Messgrößen
  let values: { key: Channel['key']; of: (s: { x: number; y: number }) => number }[];
  let shown: Motion['circle'] = null;
  /** gerade Bahn: Richtung von s im Bild (y nach unten) */
  let along: [number, number] = [1, 0];
  /** Bogen: Winkel aus s */
  let turn: (s: number) => number = (v) => v;
  const home = begin && !launched ? { x: begin.x, y: begin.y } : { x: moving[0]!.x, y: moving[0]!.y };
  // Fast gleiche Richtung (12°): Achse des anderen Objekts übernehmen
  const other = o.like?.dir;
  const shared = kind === 'gerade' && !!other && Math.abs(other[0] * line.ux + other[1] * line.uy) > 0.978;
  const origin = o.like && (kind === 'wurf' || shared) ? { x: o.like.x, y: o.like.y } : home;
  if (kind === 'gerade') {
    const probe = moving[Math.min(moving.length - 1, Math.max(2, Math.floor((parts[0] ?? moving).length * 0.6)))]!;
    const forward = shared ? other![0] * line.ux + other![1] * line.uy : (probe.x - home.x) * line.ux + (probe.y - home.y) * line.uy;
    const sign = forward < 0 ? -1 : 1;
    along = [line.ux * sign, line.uy * sign];
    values = [{ key: 's', of: (s) => k * sign * ((s.x - origin.x) * line.ux + (s.y - origin.y) * line.uy) }];
  } else if (kind === 'bogen') {
    const c = circle!;
    shown = { x: c.x, y: c.y, r: c.r };
    // Winkel fortlaufend zählen; 0 = tiefster Punkt (Pendel) oder Beginn (Kreis)
    const angle = (s: { x: number; y: number }): number => Math.atan2(s.x - c.x, s.y - c.y);
    let last = angle(moving[0]!);
    const angles = new Map<unknown, number>();
    for (const s of moving) {
      let a = angle(s);
      while (a - last > Math.PI) a -= 2 * Math.PI;
      while (a - last < -Math.PI) a += 2 * Math.PI;
      angles.set(s, a);
      last = a;
    }
    const list = [...angles.values()];
    const span = Math.max(...list) - Math.min(...list);
    const swings = span < 2.9 && Math.min(...list) > -1.7 && Math.max(...list) < 1.7;
    const zero = swings ? 0 : list[0]!;
    const sign = swings || list[list.length - 1]! >= zero ? 1 : -1;
    turn = (v) => (v * sign) / (k * c.r) + zero;
    values = [{ key: 's', of: (s) => k * c.r * sign * ((angles.get(s) ?? angle(s)) - zero) }];
  } else {
    values = [
      { key: 'x', of: (s) => k * (s.x - origin.x) },
      { key: 'y', of: (s) => -k * (s.y - origin.y) },
    ];
  }

  // Ruht das Objekt vorher, gehört der Ruhepunkt als fester Wert an den Anfang der Kurve
  const from = 0;
  const to = end - start;
  const cuts = [from, ...kinks.map((t) => t - start), to];
  const phases = cuts.slice(1).map((b, i) => ({ from: cuts[i]!, to: b }));
  const channels = values.map((v): Channel => {
    const raw = moving.map((s) => v.of(s));
    const curves: Spline[] = phases.map((ph, i) => {
      const mine = moving
        .map((s, j) => ({ t: s.t - start, v: raw[j]!, w: 0.3 + 0.7 * clamp(s.q, 0, 1) }))
        .filter((s) => (i === 0 || s.t >= ph.from) && (i === phases.length - 1 || s.t < ph.to));
      const pins: Pin[] = [];
      if (i === 0 && begin && !launched) {
        const w = Math.min(rest, 12);
        pins.push({ t: 0, order: 0, value: v.of(home), weight: w });
        if (begin.still) pins.push({ t: 0, order: 1, value: 0, weight: 60 * w });
      }
      return fitSpline(mine.map((s) => s.t), mine.map((s) => s.v), { weights: mine.map((s) => s.w), pins, from: ph.from, to: ph.to });
    });
    return {
      key: v.key,
      raw,
      at(t, order = 0) {
        if (t < from - 1e-9 || t > to + 1e-9) return null;
        let i = phases.findIndex((ph) => t <= ph.to);
        if (i < 0) i = phases.length - 1;
        return curves[i]!.at(t, order);
      },
    };
  });
  const place: Motion['place'] = (t) => {
    const a = channels[0]!.at(t);
    const va = channels[0]!.at(t, 1);
    if (a === null || va === null) return null;
    if (kind === 'gerade')
      return { x: k * origin.x + a * along[0], y: -(k * origin.y + a * along[1]), vx: va * along[0], vy: -va * along[1] };
    if (kind === 'bogen') {
      const c = shown!;
      const w = turn(a);
      const dw = turn(a + va) - w;
      return { x: k * (c.x + c.r * Math.sin(w)), y: -k * (c.y + c.r * Math.cos(w)), vx: k * c.r * Math.cos(w) * dw, vy: k * c.r * Math.sin(w) * dw };
    }
    const b = channels[1]!.at(t)!;
    return { x: k * origin.x + a, y: -k * origin.y + b, vx: va, vy: channels[1]!.at(t, 1)! };
  };
  return {
    axis: { x: origin.x, y: origin.y, dir: kind === 'gerade' ? along : null },
    place,
    kind,
    t: moving.map((s) => s.t - start),
    frames: moving.map((s) => s.i),
    channels,
    phases,
    start,
    from,
    to,
    unit: o.scale === null ? 'px' : 'm',
    circle: shown,
    noise: noise * k,
  };
}

/** Kurve mit 120 Werten je Sekunde; an Stößen getrennt */
export function sample(m: Motion, c: Channel, order: 0 | 1 | 2, rate = 120): { t: number; v: number }[][] {
  return m.phases.map((ph) => {
    const n = Math.max(2, Math.ceil((ph.to - ph.from) * rate));
    return Array.from({ length: n + 1 }, (_, i) => {
      // Knapp innerhalb bleiben, damit an einem Stoß die richtige Seite gewählt wird
      const t = clamp(ph.from + ((ph.to - ph.from) * i) / n, ph.from + 1e-7, ph.to - 1e-7);
      return { t, v: c.at(t, order) ?? 0 };
    });
  });
}

/** Geschwindigkeit direkt aus den Messpunkten: Differenzenquotient über etwa 1/15 s */
export function rawVelocity(m: Motion, c: Channel): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  const n = m.t.length;
  for (let i = 0; i < n; i++) {
    const ph = m.phases.find((q) => m.t[i]! >= q.from - 1e-9 && m.t[i]! <= q.to + 1e-9);
    if (!ph) continue;
    let a = i;
    let b = i;
    // Symmetrisch wachsen, ohne über einen Stoß zu greifen
    while (a > 0 && b < n - 1 && m.t[a - 1]! >= ph.from - 1e-9 && m.t[b + 1]! <= ph.to + 1e-9 && m.t[b]! - m.t[a]! < 0.055) {
      a--;
      b++;
    }
    if (a === b || m.t[b]! - m.t[a]! > 0.3) continue;
    const mid = (m.t[a]! + m.t[b]!) / 2;
    if (Math.abs(mid - m.t[i]!) > 0.02) continue;
    out.push({ t: mid, v: (c.raw[b]! - c.raw[a]!) / (m.t[b]! - m.t[a]!) });
  }
  return out;
}
