// Rechnet eine von iPadOS fertig umgerechnete Slo-Mo-Datei in echte Zeit zurück.
//
// Ohne eigene Einstellung des Nutzers spielt Apple die mittleren 70 % einer Aufnahme verlangsamt ab
// (120 B/s: ¼, 240 B/s: ⅛) und blendet am Rand des Bereichs über. Dauer und Stufen dieser Übergänge
// sind fest, deshalb lässt sich aus der Dateidauer die gefilmte Dauer eindeutig bestimmen.

const SLOW_FROM = 0.15;
const SLOW_TO = 0.85;
const RAMP_IN = { time: 0.56, lead: 0.1, steps: 34, exponent: 1.2 };
const RAMP_OUT = { time: 0.35, lead: 0.08, steps: 20, exponent: 2 };

interface Step {
  /** Dauer in der Datei (s) */
  file: number;
  /** Tempo: echte Sekunden je Dateisekunde */
  rate: number;
}

/** Übergang von normalem Tempo auf `slow`, als Folge kurzer Stücke mit festem Tempo. */
function ramp(p: typeof RAMP_IN, slow: number): Step[] {
  const rates: number[] = [];
  const weights: number[] = [];
  let sum = 0;
  for (let i = 1; i <= p.steps; i++) {
    const r = 1 - (i * (1 - slow)) / (p.steps + 1);
    const w = ((1 - r) / (1 - slow)) ** p.exponent;
    rates.push(r);
    weights.push(w);
    sum += w;
  }
  return [
    { file: p.lead, rate: 1 },
    ...rates.map((rate, i) => ({ file: ((p.time - p.lead) * weights[i]!) / sum, rate })),
  ];
}

const realTime = (steps: Step[]): number => steps.reduce((s, x) => s + x.file * x.rate, 0);

export interface SlomoMap {
  /** Tempo im verlangsamten Teil: ¼ oder ⅛ */
  rate: number;
  /** Gefilmte Dauer in echten Sekunden */
  recorded: number;
  /** Voll verlangsamter Teil in Dateizeit (s); nur dort zeigt die Datei jedes gefilmte Bild. */
  slow: [number, number];
  toReal(fileTime: number): number;
  toFile(real: number): number;
}

function piecewise(steps: Step[], rate: number, recorded: number, slow: [number, number]): SlomoMap {
  const f = [0];
  const r = [0];
  for (const s of steps) {
    f.push(f[f.length - 1]! + s.file);
    r.push(r[r.length - 1]! + s.file * s.rate);
  }
  const map = (from: number[], to: number[], x: number): number => {
    let i = 1;
    while (i < from.length - 1 && x > from[i]!) i++;
    const span = from[i]! - from[i - 1]!;
    const u = span > 0 ? (x - from[i - 1]!) / span : 0;
    return to[i - 1]! + u * (to[i]! - to[i - 1]!);
  };
  return { rate, recorded, slow, toReal: (x) => map(f, r, x), toFile: (x) => map(r, f, x) };
}

/**
 * Zeitplan einer umgerechneten Slo-Mo-Datei.
 * null, wenn die Datei zu kurz ist, um Apples Übergänge zu enthalten.
 */
export function appleSlomo(fileDuration: number, rate: number): SlomoMap | null {
  const rampIn = ramp(RAMP_IN, rate);
  const rampOut = ramp(RAMP_OUT, rate).reverse();
  const used = realTime(rampIn) + realTime(rampOut);
  const share = SLOW_TO - SLOW_FROM;
  // Datei = normaler Anfang und Schluss + Übergänge + (langsamer Teil) / Tempo, nach gefilmter Dauer aufgelöst
  const recorded = (fileDuration - RAMP_IN.time - RAMP_OUT.time + used / rate) / (1 - share + share / rate);
  const slowReal = share * recorded - used;
  if (!(recorded > 0) || slowReal <= 0.05) return null;
  const start = SLOW_FROM * recorded;
  const slowFile = slowReal / rate;
  const steps: Step[] = [
    { file: start, rate: 1 },
    ...rampIn,
    { file: slowFile, rate },
    ...rampOut,
    { file: (1 - SLOW_TO) * recorded, rate: 1 },
  ];
  const from = start + RAMP_IN.time;
  return piecewise(steps, rate, recorded, [from, from + slowFile]);
}

/** Ganze Datei gleichmäßig verlangsamt (z. B. Android-Zeitlupe oder selbst eingestellter Faktor). */
export function uniformSlomo(fileDuration: number, rate: number): SlomoMap {
  return piecewise([{ file: fileDuration, rate }], rate, fileDuration * rate, [0, fileDuration]);
}
