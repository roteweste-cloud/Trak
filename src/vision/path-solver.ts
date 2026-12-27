// Sucht über den ganzen Clip die Bahn, die am besten passt. Statt sich von Bild zu Bild zu hangeln, werden
// alle Möglichkeiten gleichzeitig verfolgt (dynamische Programmierung über Ort und Geschwindigkeit).
// Ein Fehler in einem Bild kann die Bahn deshalb nicht dauerhaft abdrängen.

export interface Spot {
  x: number;
  y: number;
  /** Wert dieses Kandidaten, üblich 0…1; ein Korrekturtipp zählt viel mehr */
  worth: number;
  /** Größe (Radius) und Farbe, falls Wechsel bestraft werden sollen */
  size?: number;
  cy?: number;
  cb?: number;
  cr?: number;
}

export interface SolverOptions {
  /** Ortsrauschen (Bildpunkte) */
  noise: number;
  /** übliche Beschleunigung (Bildpunkte/s²) */
  accel: number;
  /** Höchsttempo (Bildpunkte/s) */
  speed: number;
  /** längste Lücke in Sekunden */
  gap: number;
  /** Preis je Sekunde Lücke */
  gapCost: number;
  /** Höchstpreis eines Knicks (Aufprall, Stoß) */
  kink: number;
  /** Preis für den Beginn einer Bahn */
  start: number;
}

/** Passende Vorgaben für eine Bildgröße (Beschleunigung wie beim freien Fall im Klassenzimmer) */
export const solverFor = (w: number, h: number): SolverOptions => ({
  noise: 1.2,
  accel: 8 * h,
  speed: 3.2 * Math.max(w, h),
  gap: 0.4,
  gapCost: 7,
  kink: 1.6,
  start: 1.5,
});

export interface SolvedPath {
  score: number;
  /** je Schicht die Nummer des Kandidaten, -1 = keiner */
  pick: Int16Array;
}

const KEEP = 6;

interface Hyp {
  score: number;
  layer: number;
  node: number;
  prev: Hyp | null;
  vx: number;
  vy: number;
  dt: number;
}

export function solvePath(layers: readonly Spot[][], times: ArrayLike<number>, o: SolverOptions): SolvedPath | null {
  const n = layers.length;
  const table: Hyp[][][] = [];
  let best: Hyp | null = null;
  const s2 = o.noise * o.noise;
  const good = layers.map((l) => l.some((s) => s.worth > 0.4));
  for (let k = 0; k < n; k++) {
    const row: Hyp[][] = [];
    for (const [m, spot] of layers[k]!.entries()) {
      const hyps: Hyp[] = [{ score: spot.worth - o.start, layer: k, node: m, prev: null, vx: 0, vy: 0, dt: 0 }];
      let passed = 0;
      for (let q = k - 1; q >= 0; q--) {
        const d = times[k]! - times[q]!;
        // Über viele Bilder mit guten Kandidaten hinweg zu springen lohnt sich nie
        if (d > o.gap || passed > 20) break;
        if (good[q]) passed++;
        // Lücke: Bilder, in denen das Objekt nicht zu sehen war
        const hole = Math.max(0, times[k - 1]! - times[q]!) * o.gapCost;
        for (const [p, from] of layers[q]!.entries()) {
          const vx = (spot.x - from.x) / d;
          const vy = (spot.y - from.y) / d;
          const v2 = vx * vx + vy * vy;
          if (v2 > o.speed * o.speed) continue;
          let look = 0;
          if (spot.size !== undefined && from.size !== undefined) {
            const r = Math.log(spot.size / from.size);
            look += Math.min(1, 1.5 * r * r);
          }
          if (spot.cb !== undefined && from.cb !== undefined) {
            const c = ((spot.cb - from.cb) ** 2 + (spot.cr! - from.cr!) ** 2) / 300 + (spot.cy! - from.cy!) ** 2 / 2500;
            look += Math.min(1, 0.6 * c);
          }
          let top = -Infinity;
          let pick: Hyp | null = null;
          for (const h of table[q]![p]!) {
            let cost: number;
            if (h.prev) {
              const u = d / h.dt;
              const ex = spot.x - from.x - h.vx * d;
              const ey = spot.y - from.y - h.vy * d;
              const bend = 0.5 * o.accel * d * (d + h.dt);
              const var2 = s2 * ((1 + u) * (1 + u) + u * u + 1) + bend * bend;
              cost = Math.min(o.kink, (0.12 * (ex * ex + ey * ey)) / var2);
            } else cost = 0.3 * Math.sqrt(v2) / o.speed;
            const s = h.score - cost;
            if (s > top) {
              top = s;
              pick = h;
            }
          }
          if (!pick) continue;
          const score = top + spot.worth - look - hole;
          if (hyps.length >= KEEP && score <= hyps[hyps.length - 1]!.score) continue;
          const h: Hyp = { score, layer: k, node: m, prev: pick, vx, vy, dt: d };
          let i = hyps.length;
          while (i > 0 && hyps[i - 1]!.score < score) i--;
          hyps.splice(i, 0, h);
          if (hyps.length > KEEP) hyps.pop();
        }
      }
      if (!best || hyps[0]!.score > best.score) best = hyps[0]!;
      row.push(hyps);
    }
    table.push(row);
  }
  if (!best) return null;
  const pick = new Int16Array(n).fill(-1);
  for (let h: Hyp | null = best; h; h = h.prev) pick[h.layer] = h.node;
  return { score: best.score, pick };
}
