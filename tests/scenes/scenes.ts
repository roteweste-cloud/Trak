// Versuche mit bekannter Physik für den Prüfstand. Alle Längen in Bildpunkten bei 1280×720.

export const W = 1280;
export const H = 720;
export const G = 9.81;

export type Experiment = 'rampe' | 'fall' | 'wurf' | 'pendel' | 'kreis' | 'stoss' | 'zweifall' | 'kreuz';
export type Trouble = 'flackern' | 'wackeln' | 'unscharf' | 'hand' | 'person' | 'verdeckt' | 'blass' | 'ruhe' | 'normal';

export interface Pose {
  x: number;
  y: number;
  /** Drehung im Bogenmaß */
  turn: number;
}

export interface Actor {
  shape: 'ball' | 'cart' | 'bob' | 'puck';
  /** Radius oder halbe Breite */
  r: number;
  /** halbe Höhe (Wagen) */
  h: number;
  color: string;
  accent: string;
  pose(t: number): Pose;
}

export interface Scene {
  id: string;
  seed: number;
  experiment: Experiment;
  trouble: Trouble;
  fps: number;
  duration: number;
  /** Loslassen */
  start: number;
  /** Ende der auswertbaren Bewegung (Aufprall, Bildrand, Clipende) */
  stop: number;
  ppm: number;
  exposure: number;
  actors: Actor[];
  /** feste Teile: Bahn, Tisch, Drehpunkt … */
  set: { angle?: number; line?: [number, number, number, number]; pivot?: [number, number]; floor?: number; table?: [number, number]; disc?: [number, number, number] };
  pole?: { x: number; y: number; w: number; h: number };
  truth: { g?: number; a?: number; period?: number };
}

export function rng(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BALLS = [
  ['#d8e64a', '#f4f7c8'], // Tennisball
  ['#c8322b', '#f0a59f'],
  ['#e8792b', '#ffd2ac'],
  ['#2f5fc4', '#a9c1f2'],
  ['#3a3d44', '#b9bfc9'], // Stahlkugel
  ['#f2f0ea', '#ffffff'], // Tischtennisball
] as const;
const CARTS = [
  ['#2c62b8', '#dfe8f7'],
  ['#c23a34', '#f6dcda'],
  ['#e0b02c', '#4b3b10'],
  ['#3b8f58', '#dff2e5'],
  ['#4a4d55', '#e7e9ee'],
] as const;

type Motion = (t: number) => Pose;

/** Senkrecht fallender Ball mit Aufprall; t ab dem Loslassen */
function bouncing(x: number, y0: number, floor: number, ppm: number, e: number, vx = 0, vy = 0): { at: Motion; hit: number } {
  const h = (floor - y0) / ppm;
  const tHit = (-vy + Math.sqrt(vy * vy + 2 * G * h)) / G;
  return {
    hit: tHit,
    at: (t) => {
      if (t <= 0) return { x, y: y0, turn: 0 };
      if (t < tHit) return { x: x + vx * t * ppm, y: y0 + (vy * t + 0.5 * G * t * t) * ppm, turn: t * vx * 6 };
      let v = (vy + G * tHit) * e;
      let u = t - tHit;
      let px = x + vx * tHit * ppm;
      const ux = vx * 0.75;
      for (let k = 0; k < 6; k++) {
        const air = (2 * v) / G;
        if (u < air) return { x: px + ux * u * ppm, y: floor - (v * u - 0.5 * G * u * u) * ppm, turn: t * vx * 6 };
        px += ux * air * ppm;
        u -= air;
        v *= e;
      }
      return { x: px + ux * u * ppm, y: floor, turn: t * vx * 6 };
    },
  };
}

function pendulum(length: number, amp: number, damping: number, seconds: number): { angle: (t: number) => number; period: number } {
  const dt = 1 / 2000;
  const n = Math.ceil(seconds / dt) + 2;
  const a = new Float64Array(n);
  let th = amp;
  let w = 0;
  a[0] = th;
  let cross = 0;
  let quarter = 0;
  for (let i = 1; i < n; i++) {
    const f = (q: number, v: number): number => (-G / length) * Math.sin(q) - damping * v;
    const k1 = f(th, w);
    const k2 = f(th + (dt / 2) * w, w + (dt / 2) * k1);
    const thm = th + dt * w + (dt * dt * (k1 + k2)) / 4;
    const k4 = f(thm, w + dt * k2);
    w += (dt * (k1 + 2 * k2 + k4)) / 4;
    if (th > 0 !== thm > 0 && ++cross === 1) quarter = (i - 1 + th / (th - thm)) * dt;
    th = thm;
    a[i] = th;
  }
  return {
    angle: (t) => {
      if (t <= 0) return amp;
      const p = Math.min(t / dt, n - 2);
      const i = Math.floor(p);
      return a[i]! + (a[i + 1]! - a[i]!) * (p - i);
    },
    period: 4 * quarter,
  };
}

export function buildScene(experiment: Experiment, trouble: Trouble, fps: number, seed: number): Scene {
  const r = rng(seed * 7919 + experiment.length * 101 + trouble.charCodeAt(1) * 13 + fps);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const mix = (a: number, b: number): number => a + (b - a) * r();
  const fast = fps >= 100;
  const rest = trouble === 'ruhe' ? (fast ? 1.0 : 2.3) : trouble === 'hand' ? 0.45 : mix(0.15, 0.3);
  const scene: Scene = {
    id: `${experiment}-${trouble}-${fps}-${seed}`,
    seed,
    experiment,
    trouble,
    fps,
    duration: 0,
    start: rest,
    stop: 0,
    ppm: 0,
    exposure: trouble === 'unscharf' ? (fast ? 1 / 125 : 1 / 34) : trouble === 'flackern' ? (fast ? 1 / 240 : 1 / 60) : fast ? 1 / 240 : 1 / 100,
    actors: [],
    set: {},
    truth: {},
  };
  const held = (m: Motion): Motion => (t) => m(t - scene.start);
  const ball = (radius: number, m: Motion): Actor => {
    const [color, accent] = pick(BALLS);
    return { shape: 'ball', r: radius, h: radius, color, accent, pose: held(m) };
  };

  if (experiment === 'rampe' || experiment === 'stoss') {
    const angle = experiment === 'stoss' ? 0 : mix(0.07, 0.2);
    const len = 1040;
    const cx = 640;
    const cy = mix(400, 470);
    const x0 = cx - (len / 2) * Math.cos(angle);
    const y0 = cy - (len / 2) * Math.sin(angle);
    scene.ppm = mix(470, 620);
    scene.set = { angle, line: [x0, y0, cx + (len / 2) * Math.cos(angle), cy + (len / 2) * Math.sin(angle)] };
    const half = 0.075 * scene.ppm;
    const height = 0.032 * scene.ppm;
    const lift = height + 10;
    const on = (s: number): Pose => ({
      x: x0 + s * Math.cos(angle) + lift * Math.sin(angle),
      y: y0 + s * Math.sin(angle) - lift * Math.cos(angle),
      turn: angle,
    });
    if (experiment === 'rampe') {
      const a = mix(0.55, 1.7);
      const s0 = 70 + half;
      const s1 = len - half - 12;
      const T = Math.sqrt((2 * (s1 - s0)) / scene.ppm / a);
      const [color, accent] = pick(CARTS);
      scene.actors = [
        {
          shape: 'cart',
          r: half,
          h: height,
          color,
          accent,
          pose: held((t) => {
            if (t <= 0) return on(s0);
            if (t < T) return on(s0 + 0.5 * a * t * t * scene.ppm);
            // leichter Rückprall am Puffer, dann bergab zurück
            const v = 0.3 * a * T;
            let u = t - T;
            let vv = v;
            for (let k = 0; k < 5; k++) {
              const back = (2 * vv) / a;
              if (u < back) return on(s1 - (vv * u - 0.5 * a * u * u) * scene.ppm);
              u -= back;
              vv *= 0.3;
            }
            return on(s1);
          }),
        },
      ];
      scene.truth = { a };
      scene.stop = rest + T;
      scene.duration = rest + T + 0.35;
      if (fast && scene.duration > 2) scene.duration = Math.max(2, rest + 1.2);
    } else {
      // Zwei Wagen: der linke rollt auf den rechten, der erst ruht (oder langsam entgegenkommt)
      const v1 = mix(0.9, 1.4);
      const v2 = r() < 0.5 ? 0 : -mix(0.3, 0.6);
      const s1 = 60 + half;
      const s2 = v2 === 0 ? 560 : 760;
      const hit = (s2 - s1 - 2 * half) / scene.ppm / (v1 - v2);
      const m2 = mix(0.8, 1.6);
      const u1 = (v1 * (1 - m2) + 2 * m2 * v2) / (1 + m2);
      const u2 = (v2 * (m2 - 1) + 2 * v1) / (1 + m2);
      scene.start = 0;
      scene.actors = [CARTS[0], CARTS[1 + Math.floor(r() * 3)]!].map((c, k) => ({
        shape: 'cart' as const,
        r: half,
        h: height,
        color: c[0],
        accent: c[1],
        pose: (t: number) => {
          const s = k === 0 ? s1 : s2;
          const v = k === 0 ? v1 : v2;
          const u = k === 0 ? u1 : u2;
          return on(s + (t < hit ? v * t : v * hit + u * (t - hit)) * scene.ppm);
        },
      }));
      scene.stop = scene.duration = Math.min(hit + 0.7, fast ? 1.7 : 2.4);
    }
  } else if (experiment === 'fall' || experiment === 'zweifall') {
    scene.ppm = mix(320, 400);
    const floor = 655;
    scene.set = { floor };
    const radius = mix(0.02, 0.036) * scene.ppm;
    const m = bouncing(mix(500, 780), mix(70, 110), floor - radius, scene.ppm, mix(0.55, 0.78));
    scene.actors = [ball(radius, m.at)];
    if (experiment === 'zweifall') {
      const r2 = mix(0.02, 0.036) * scene.ppm;
      const p = m.at(0);
      const b = bouncing(p.x + mix(110, 170), p.y + mix(-10, 30), floor - r2, scene.ppm, mix(0.55, 0.78));
      const [color, accent] = BALLS[(BALLS.findIndex((c) => c[0] === scene.actors[0]!.color) + 2) % BALLS.length]!;
      scene.actors.push({ shape: 'ball', r: r2, h: r2, color, accent, pose: held(b.at) });
    }
    scene.truth = { g: G };
    scene.stop = rest + m.hit;
    scene.duration = rest + m.hit + (fast ? 0.25 : 0.7);
  } else if (experiment === 'wurf' || experiment === 'kreuz') {
    const flat = experiment === 'wurf' && r() < 0.5;
    scene.ppm = flat ? mix(400, 480) : mix(330, 400);
    const floor = 660;
    const radius = mix(0.022, 0.036) * scene.ppm;
    if (flat) {
      // rollt über den Tisch und fällt an der Kante
      const v = mix(1.4, 2.3);
      const top = mix(200, 260);
      const edge = mix(330, 420);
      scene.set = { floor, table: [edge, top] };
      const m = bouncing(edge, top - radius, floor - radius, scene.ppm, 0.6, v, 0);
      const x0 = 110;
      const roll = (edge - x0) / scene.ppm / v;
      scene.actors = [
        ball(radius, (t) =>
          t <= 0
            ? { x: x0, y: top - radius, turn: 0 }
            : t < roll
              ? { x: x0 + v * t * scene.ppm, y: top - radius, turn: (v * t * scene.ppm) / radius }
              : m.at(t - roll),
        ),
      ];
      scene.start = rest;
      scene.stop = rest + roll + m.hit;
      scene.duration = scene.stop + 0.2;
    } else {
      const v = mix(3.9, 4.5);
      const al = mix(0.85, 1.08);
      scene.set = { floor };
      const m = bouncing(130, 500, floor - radius, scene.ppm, 0.6, v * Math.cos(al), -v * Math.sin(al));
      scene.actors = [ball(radius, m.at)];
      scene.stop = rest + m.hit;
      if (experiment === 'kreuz') {
        const n = bouncing(1150, 500, floor - radius, scene.ppm, 0.6, -v * Math.cos(al), -v * Math.sin(al));
        const [color, accent] = BALLS[(BALLS.findIndex((c) => c[0] === scene.actors[0]!.color) + 2) % BALLS.length]!;
        scene.actors.push({ shape: 'ball', r: radius, h: radius, color, accent, pose: held((t) => n.at(t - 0.03)) });
      }
      scene.duration = scene.stop + 0.15;
    }
    scene.truth = { g: G };
  } else if (experiment === 'pendel') {
    const length = mix(0.6, 0.85);
    scene.ppm = 480 / length;
    const px = 640;
    const py = 70;
    const amp = mix(0.22, 0.5) * (r() < 0.5 ? -1 : 1);
    const travel = fast ? 1.45 : 2.7;
    const p = pendulum(length, amp, 0.03, travel + 0.5);
    const radius = mix(0.024, 0.036) * scene.ppm;
    const [color, accent] = pick(BALLS);
    scene.set = { pivot: [px, py] };
    scene.actors = [
      {
        shape: 'bob',
        r: radius,
        h: radius,
        color,
        accent,
        pose: held((t) => {
          const th = p.angle(t);
          return { x: px + length * scene.ppm * Math.sin(th), y: py + length * scene.ppm * Math.cos(th), turn: th };
        }),
      },
    ];
    scene.truth = { period: p.period };
    scene.stop = scene.duration = rest + travel;
  } else {
    // Scheibe mit Klötzchen, dreht schon beim Start der Aufnahme
    scene.ppm = 1000;
    const radius = mix(200, 260);
    const omega = 2 * Math.PI * mix(0.65, 1.1) * (r() < 0.5 ? -1 : 1);
    const phase = r() * 6.28;
    const [color, accent] = pick(BALLS.slice(0, 4));
    scene.set = { disc: [640, 360, radius + 50] };
    const t0 = trouble === 'ruhe' ? rest : 0;
    scene.start = t0;
    scene.actors = [
      {
        shape: 'puck',
        r: mix(19, 27),
        h: 20,
        color,
        accent,
        pose: (t) => {
          // bei „Ruhe“ steht die Scheibe erst und läuft dann in 0,3 s hoch
          const u = Math.max(0, t - t0);
          const s = trouble === 'ruhe' ? (u < 0.3 ? (u * u) / 0.6 : u - 0.15) : u;
          const a = phase + omega * s;
          return { x: 640 + radius * Math.cos(a), y: 360 + radius * Math.sin(a), turn: a };
        },
      },
    ];
    scene.truth = { period: Math.abs((2 * Math.PI) / omega) };
    scene.stop = scene.duration = t0 + (fast ? 1.4 : 2.5);
  }

  if (trouble === 'verdeckt') {
    // Stativstange vor der Bahn, etwa auf halber Strecke
    const main = scene.actors[0]!;
    const mid = main.pose(scene.start + (scene.stop - scene.start) * (experiment === 'pendel' ? 0.23 : 0.62));
    const upright = experiment === 'rampe' || experiment === 'pendel' || experiment === 'kreis' || Math.abs(main.pose(scene.stop).x - main.pose(scene.start).x) > 200;
    const thick = Math.max(26, main.r * (main.shape === 'cart' ? 1.1 : 2.6));
    scene.pole = upright ? { x: mid.x - thick / 2, y: 0, w: thick, h: H } : { x: 0, y: mid.y - thick / 2, w: W, h: thick };
  }
  return scene;
}

export const EXPERIMENTS: Experiment[] = ['rampe', 'fall', 'wurf', 'pendel'];
export const TROUBLES: Trouble[] = ['flackern', 'wackeln', 'unscharf', 'hand', 'person', 'verdeckt', 'blass', 'ruhe'];

/** Die Szenen des Prüfstands: 4 Versuchsarten × 8 Störungen × 2 Bildraten; Kreis zählt zum Pendel. */
export function benchScenes(seed = 1): Scene[] {
  const out: Scene[] = [];
  for (const fps of [30, 120])
    for (const e of EXPERIMENTS)
      TROUBLES.forEach((t, k) => {
        const circle = e === 'pendel' && (k + (fps === 30 ? 0 : 1)) % 3 === 2;
        out.push(buildScene(circle ? 'kreis' : e, t, fps, seed));
      });
  return out;
}

/** Zwei Objekte: Stoß, zwei fallende Bälle, sich kreuzende Würfe */
export function pairScenes(seed = 1): Scene[] {
  return [30, 120].flatMap((fps) =>
    (['stoss', 'zweifall', 'kreuz'] as const).map((e) => buildScene(e, 'normal', fps, seed)),
  );
}
