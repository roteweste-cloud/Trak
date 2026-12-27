// Zeichnet die Versuche des Prüfstands so, wie eine Tablet-Kamera sie im Klassenzimmer sieht.

import { H, rng, W, type Actor, type Pose, type Scene } from './scenes.ts';

type Ctx = OffscreenCanvasRenderingContext2D;
const PAD = 80;

const canvas = (w: number, h: number, alpha = true): Ctx => new OffscreenCanvas(w, h).getContext('2d', { alpha })!;

/** Feines Rauschen als halbdurchsichtige Kachel */
function noiseTile(size: number, strength: number, seed: number, color: boolean): OffscreenCanvas {
  const c = canvas(size, size);
  const img = c.createImageData(size, size);
  const r = rng(seed);
  for (let p = 0; p < img.data.length; p += 4) {
    const g = Math.sqrt(-2 * Math.log(1 - r() * 0.9999)) * Math.cos(6.2832 * r());
    const v = g > 0 ? 255 : 0;
    img.data[p] = color ? (r() < 0.5 ? 255 : 0) : v;
    img.data[p + 1] = color ? (r() < 0.5 ? 255 : 0) : v;
    img.data[p + 2] = color ? (r() < 0.5 ? 255 : 0) : v;
    img.data[p + 3] = Math.min(255, Math.abs(g) * strength * 2);
  }
  c.putImageData(img, 0, 0);
  return c.canvas;
}

function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number): number => Math.round(Math.max(0, Math.min(255, k > 0 ? v + (255 - v) * k : v * (1 + k))));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function drawActor(c: Ctx, a: Actor, p: Pose, set: Scene['set']): void {
  c.save();
  if (a.shape === 'bob' && set.pivot) {
    c.strokeStyle = '#5b5f68';
    c.lineWidth = 2.2;
    c.beginPath();
    c.moveTo(...set.pivot);
    c.lineTo(p.x, p.y);
    c.stroke();
  }
  c.translate(p.x, p.y);
  if (a.shape === 'cart') {
    c.rotate(p.turn);
    c.fillStyle = '#1d1f24';
    for (const s of [-0.62, 0.62]) {
      c.beginPath();
      c.arc(s * a.r, a.h + 1, 9, 0, 7);
      c.fill();
    }
    c.fillStyle = a.color;
    c.beginPath();
    c.roundRect(-a.r, -a.h, 2 * a.r, 2 * a.h, 5);
    c.fill();
    c.fillStyle = a.accent;
    c.fillRect(-a.r * 0.35, -a.h * 0.6, a.r * 0.5, a.h * 1.1);
    c.fillStyle = shade(a.color, -0.35);
    c.fillRect(-a.r, a.h * 0.62, 2 * a.r, a.h * 0.38);
  } else {
    const g = c.createRadialGradient(-a.r * 0.35, -a.r * 0.4, a.r * 0.1, 0, 0, a.r);
    g.addColorStop(0, a.accent);
    g.addColorStop(0.35, a.color);
    g.addColorStop(1, shade(a.color, -0.35));
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, a.r, 0, 7);
    c.fill();
    if (a.color === '#d8e64a') {
      // Naht des Tennisballs dreht sich mit
      c.rotate(p.turn);
      c.strokeStyle = 'rgba(255,255,255,.85)';
      c.lineWidth = a.r * 0.14;
      c.beginPath();
      c.arc(a.r * 0.9, 0, a.r * 0.85, 2.2, 4.1);
      c.stroke();
    }
  }
  c.restore();
}

export class SceneCamera {
  readonly scene: Scene;
  private back: Ctx;
  private front: Ctx;
  private layer = canvas(W, H);
  private grain: OffscreenCanvas[];
  private r: () => number;
  private skin: string;
  private sleeve: string;
  private shirt: string;

  constructor(scene: Scene) {
    this.scene = scene;
    const r = rng(scene.seed * 31 + scene.id.length * 7 + scene.fps);
    this.r = r;
    this.skin = ['#d9a883', '#b98058', '#8a5a3c', '#e7bd9c'][Math.floor(r() * 4)]!;
    this.sleeve = ['#39465e', '#7c2f38', '#4d6a4c', '#c9c4b8'][Math.floor(r() * 4)]!;
    this.shirt = ['#2f3e58', '#8d2f3a', '#c7a13f', '#58705a'][Math.floor(r() * 4)]!;
    this.back = this.paintRoom();
    this.front = canvas(W + 2 * PAD, H + 2 * PAD);
    if (scene.pole) {
      const { x, y, w, h } = scene.pole;
      const flat = w > h;
      const g = flat ? this.front.createLinearGradient(0, y + PAD, 0, y + h + PAD) : this.front.createLinearGradient(x + PAD, 0, x + w + PAD, 0);
      g.addColorStop(0, '#6e747e');
      g.addColorStop(0.35, '#d5d9df');
      g.addColorStop(1, '#5a5f69');
      this.front.fillStyle = g;
      if (flat) this.front.fillRect(0, y + PAD, W + 2 * PAD, h);
      else this.front.fillRect(x + PAD, 0, w, H + 2 * PAD);
    }
    const s = scene.trouble === 'unscharf' ? 5 : 3;
    this.grain = [0, 1, 2].map((k) => noiseTile(512, s, scene.seed * 5 + k, false)).concat([noiseTile(512, 2, scene.seed + 9, true)]);
    if (scene.trouble === 'blass') this.fade();
  }

  /** Objekt fast in der Farbe dessen, was entlang seiner Bahn am häufigsten dahinter liegt */
  private fade(): void {
    const { scene } = this;
    const seen: number[] = [];
    for (let k = 0; k <= 40; k++) {
      const p = scene.actors[0]!.pose(scene.start + ((scene.stop - scene.start) * k) / 40);
      const d = this.back.getImageData(PAD + Math.round(p.x), PAD + Math.round(p.y), 8, 8).data;
      let v = 0;
      for (let i = 0; i < d.length; i += 4) v += (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
      seen.push(v / (d.length / 4));
    }
    const v = seen.sort((x, y) => x - y)[20]! - 22;
    const hex = (x: number): string => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0');
    for (const a of scene.actors) {
      a.color = `#${hex(v + 6)}${hex(v)}${hex(v - 10)}`;
      a.accent = `#${hex(v + 26)}${hex(v + 22)}${hex(v + 14)}`;
    }
  }

  private paintRoom(): Ctx {
    const { scene, r } = this;
    const w = W + 2 * PAD;
    const h = H + 2 * PAD;
    const c = canvas(w, h, false);
    const base = 165 + 55 * r();
    const wall = c.createLinearGradient(0, 0, w, h);
    wall.addColorStop(0, `rgb(${base + 12},${base + 9},${base})`);
    wall.addColorStop(1, `rgb(${base - 26},${base - 28},${base - 34})`);
    c.fillStyle = wall;
    c.fillRect(0, 0, w, h);
    const rect = (x: number, y: number, rw: number, rh: number, fill: string): void => {
      c.fillStyle = fill;
      c.fillRect(x + PAD, y + PAD, rw, rh);
    };
    // Tafel oder Pinnwand
    if (r() < 0.75) {
      const x = 60 + 500 * r();
      rect(x - 12, 48, 524, 294, '#8d8f94');
      rect(x, 60, 500, 270, r() < 0.5 ? '#2f4a3f' : '#e9ebee');
      c.strokeStyle = 'rgba(200,205,215,.6)';
      c.lineWidth = 3;
      for (let k = 0; k < 7; k++) {
        c.beginPath();
        const y = PAD + 95 + k * 32;
        c.moveTo(x + PAD + 25, y);
        for (let q = 0; q < 9; q++) c.lineTo(x + PAD + 25 + q * (22 + 20 * r()), y + 12 * (r() - 0.5));
        c.stroke();
      }
    }
    // Plakate in kräftigen Farben, Regal mit Büchern
    for (let k = 0; k < 3; k++) {
      const x = 40 + 1080 * r();
      const y = 40 + 330 * r();
      rect(x, y, 90 + 60 * r(), 120 + 40 * r(), `hsl(${360 * r()},${35 + 40 * r()}%,${45 + 30 * r()}%)`);
      c.fillStyle = 'rgba(255,255,255,.8)';
      for (let q = 0; q < 5; q++) c.fillRect(x + PAD + 12, y + PAD + 18 + q * 18, 40 + 30 * r(), 6);
    }
    if (r() < 0.6) {
      const y = 400 + 90 * r();
      const x = r() < 0.5 ? 0 : 900;
      rect(x, y, 380, 14, '#8a6a45');
      for (let k = 0, bx = x + 8; bx < x + 360; k++) {
        const bw = 14 + 20 * r();
        const bh = 60 + 50 * r();
        rect(bx, y - bh, bw - 2, bh, `hsl(${360 * r()},${30 + 45 * r()}%,${30 + 35 * r()}%)`);
        bx += bw;
      }
    }
    // Boden und Tischkanten
    rect(-PAD, 668, w, 200, '#8c8478');
    for (let k = 0; k < 14; k++) rect(-PAD + k * 110, 668, 3, 200, '#79726a');

    const { set } = scene;
    if (set.line) {
      const [x0, y0, x1, y1] = set.line;
      c.save();
      c.translate(PAD + x0, PAD + y0);
      c.rotate(Math.atan2(y1 - y0, x1 - x0));
      const L = Math.hypot(x1 - x0, y1 - y0);
      c.fillStyle = '#b9bec7';
      c.fillRect(-6, 0, L + 12, 16);
      c.fillStyle = '#7c828d';
      c.fillRect(-6, 16, L + 12, 7);
      c.fillStyle = '#3b3f47';
      c.fillRect(L - 6, -46, 12, 46);
      for (let k = 0; k < L; k += 22) c.fillRect(k, 3, 2, k % 110 === 0 ? 10 : 5);
      c.restore();
      for (let k = 0; k < 5; k++) rect(x0 - 20, y0 + 24 + k * 26, 170, 24, `hsl(${200 * r()},35%,${35 + 25 * r()}%)`);
    }
    if (set.table) {
      const [edge, top] = set.table;
      rect(-PAD, top, edge + PAD, 20, '#a37c50');
      rect(edge - 60, top + 20, 22, 640 - top, '#6f747d');
    }
    if (set.pivot) {
      const [x, y] = set.pivot;
      rect(x - 190, y - 12, 380, 12, '#6b7079');
      rect(x - 190, y - 12, 14, 660, '#6b7079');
    }
    if (set.disc) {
      const [x, y, q] = set.disc;
      c.fillStyle = '#5d636e';
      c.beginPath();
      c.arc(x + PAD, y + PAD, q, 0, 7);
      c.fill();
      c.fillStyle = '#737a87';
      c.beginPath();
      c.arc(x + PAD, y + PAD, q - 14, 0, 7);
      c.fill();
    }
    // Meterstab
    const upright = scene.experiment === 'fall' || scene.experiment === 'zweifall';
    for (let k = 0; k < 20; k++) {
      const len = scene.ppm / 20;
      if (upright) rect(1010, 640 - scene.ppm + k * len, 16, len, k & 1 ? '#f4f1e6' : '#c9372c');
      else rect(120 + k * len, 610, len, 14, k & 1 ? '#f4f1e6' : '#c9372c');
    }
    // Putz: feine, ortsfeste Struktur
    const tile = noiseTile(256, 4, scene.seed + 77, false);
    for (let x = 0; x < w; x += 256) for (let y = 0; y < h; y += 256) c.drawImage(tile, x, y);
    // Bildecken etwas dunkler
    const v = c.createRadialGradient(w / 2, h / 2, h * 0.45, w / 2, h / 2, w * 0.62);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,.22)');
    c.fillStyle = v;
    c.fillRect(0, 0, w, h);
    return c;
  }

  /** Verschiebung und Drehung der Kamera (aus der Hand gefilmt) */
  shake(t: number): { dx: number; dy: number; turn: number; zoom: number } {
    if (this.scene.trouble !== 'wackeln') return { dx: 0, dy: 0, turn: 0, zoom: 1 };
    const s = this.scene.seed;
    return {
      dx: 9 * Math.sin(5.1 * t + s) + 4 * Math.sin(13.7 * t + 2 * s) + 1.2 * Math.sin(31 * t),
      dy: 7 * Math.sin(4.3 * t + 1.7 * s) + 3.4 * Math.sin(11.9 * t + s) + 1.1 * Math.sin(37 * t),
      turn: 0.005 * Math.sin(3.7 * t + s) + 0.002 * Math.sin(12.3 * t),
      zoom: 1 + 0.004 * Math.sin(2.1 * t + s),
    };
  }

  /** Ort in der Szene → Ort im gefilmten Bild */
  seen(x: number, y: number, t: number): { x: number; y: number } {
    const s = this.shake(t);
    const px = (x - W / 2) * s.zoom;
    const py = (y - H / 2) * s.zoom;
    return {
      x: W / 2 + px * Math.cos(s.turn) - py * Math.sin(s.turn) + s.dx,
      y: H / 2 + px * Math.sin(s.turn) + py * Math.cos(s.turn) + s.dy,
    };
  }

  /** Mittlere Lage während der Belichtung: Genau das kann ein Tracker bestenfalls messen. */
  truth(k: number, t: number): Pose {
    const a = this.scene.actors[k]!;
    let x = 0;
    let y = 0;
    const n = 16;
    for (let i = 0; i < n; i++) {
      const p = a.pose(t + ((i + 0.5) / n - 0.5) * this.scene.exposure);
      x += p.x / n;
      y += p.y / n;
    }
    return { x, y, turn: a.pose(t).turn };
  }

  private hand(c: Ctx, t: number): void {
    const { scene } = this;
    const a = scene.actors[0]!;
    const hold = a.pose(0);
    const away = Math.max(0, t - scene.start);
    // Finger öffnen sich, dann zieht sich die Hand zurück und bleibt sichtbar in Bewegung
    const open = Math.min(1, away / 0.12);
    const back = away < 0.1 ? 0 : 1 - Math.exp(-(away - 0.1) * 3.2);
    const side = hold.x > 640 ? 1 : -1;
    const x = hold.x + side * (a.r * 0.8 + 26 * open + 190 * back) + 4 * Math.sin(9 * t);
    const y = hold.y - (a.shape === 'cart' ? a.h + 12 : 6) - 60 * back + 18 * Math.sin(3.1 * t) * back;
    c.save();
    c.translate(x, y);
    c.scale(side, 1);
    c.fillStyle = this.sleeve;
    c.beginPath();
    c.moveTo(70, -42);
    c.lineTo(720, -150);
    c.lineTo(720, 60);
    c.lineTo(70, 40);
    c.fill();
    c.fillStyle = this.skin;
    c.beginPath();
    c.ellipse(48, 0, 48, 33, 0.1, 0, 7);
    c.fill();
    for (let f = 0; f < 4; f++) {
      c.save();
      c.translate(10, -20 + f * 12);
      c.rotate((f - 1.5) * 0.12 * (0.4 + open));
      c.beginPath();
      c.ellipse(-14, 0, 27, 7, 0, 0, 7);
      c.fill();
      c.restore();
    }
    c.strokeStyle = shade(this.skin, -0.25);
    c.lineWidth = 2;
    for (let f = 0; f < 3; f++) {
      c.beginPath();
      c.moveTo(-20, -14 + f * 12);
      c.lineTo(22, -13 + f * 11);
      c.stroke();
    }
    c.restore();
  }

  private person(c: Ctx, t: number): void {
    const x = -140 + ((t * 300 + 180 * ((this.scene.seed * 37) % 5)) % 1560);
    const step = Math.sin(t * 7.5);
    c.save();
    c.translate(x, 150 + 5 * Math.abs(step));
    c.fillStyle = '#2b2f39';
    c.save();
    c.translate(0, 330);
    c.rotate(0.28 * step);
    c.fillRect(-52, 0, 48, 260);
    c.restore();
    c.save();
    c.translate(0, 330);
    c.rotate(-0.28 * step);
    c.fillRect(2, 0, 48, 260);
    c.restore();
    c.fillStyle = this.shirt;
    c.beginPath();
    c.roundRect(-78, 70, 156, 280, 40);
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.18)';
    for (let k = 0; k < 6; k++) c.fillRect(-78, 105 + k * 40, 156, 12);
    c.save();
    c.translate(-10, 100);
    c.rotate(-0.4 * step);
    c.fillStyle = shade(this.shirt, -0.2);
    c.fillRect(-20, 0, 40, 190);
    c.fillStyle = this.skin;
    c.beginPath();
    c.arc(0, 205, 22, 0, 7);
    c.fill();
    c.restore();
    c.fillStyle = this.skin;
    c.beginPath();
    c.ellipse(0, 25, 42, 54, 0, 0, 7);
    c.fill();
    c.fillStyle = '#3a2a1e';
    c.beginPath();
    c.ellipse(0, 0, 45, 34, 0, Math.PI, 0);
    c.fill();
    c.restore();
  }

  /** Ein gefilmtes Bild; `t` ist die Mitte der Belichtung. */
  draw(c: Ctx, t: number): void {
    const { scene } = this;
    const s = this.shake(t);
    const place = (q: Ctx): void => q.setTransform(s.zoom * Math.cos(s.turn), s.zoom * Math.sin(s.turn), -s.zoom * Math.sin(s.turn), s.zoom * Math.cos(s.turn), W / 2 + s.dx, H / 2 + s.dy);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    place(c);
    c.translate(-W / 2, -H / 2);
    c.drawImage(this.back.canvas, -PAD, -PAD);
    if (scene.trouble === 'person') this.person(c, t);

    for (const a of scene.actors) {
      const shadow = scene.trouble === 'blass' ? 0.3 : 0.1;
      const p = a.pose(t);
      c.save();
      c.translate(p.x + 16, p.y + 14);
      const g = c.createRadialGradient(0, 0, a.r * 0.4, 0, 0, a.r * 1.5);
      g.addColorStop(0, `rgba(20,20,30,${shadow})`);
      g.addColorStop(1, 'rgba(20,20,30,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, a.r * 1.5, 0, 7);
      c.fill();
      c.restore();
      if (scene.set.disc) {
        // Speichen der Scheibe drehen mit
        const [x, y, q] = scene.set.disc;
        c.save();
        c.translate(x, y);
        c.rotate(p.turn);
        c.fillStyle = 'rgba(60,66,78,.55)';
        for (let k = 0; k < 4; k++) {
          c.rotate(Math.PI / 2);
          c.fillRect(30, -5, q * 0.45, 10);
        }
        c.restore();
      }
      // Bewegungsunschärfe: viele Teilbilder innerhalb der Belichtung mitteln
      const e = scene.exposure;
      const q0 = a.pose(t - e / 2);
      const q1 = a.pose(t + e / 2);
      const n = Math.max(1, Math.min(24, Math.ceil(Math.hypot(q1.x - q0.x, q1.y - q0.y) / 1.5)));
      const L = this.layer;
      L.setTransform(1, 0, 0, 1, 0, 0);
      L.globalAlpha = 1;
      L.globalCompositeOperation = 'source-over';
      L.clearRect(0, 0, W, H);
      place(L);
      L.translate(-W / 2, -H / 2);
      L.globalCompositeOperation = n > 1 ? 'lighter' : 'source-over';
      L.globalAlpha = 1 / n;
      for (let k = 0; k < n; k++) drawActor(L, a, a.pose(t + ((k + 0.5) / n - 0.5) * e), scene.set);
      c.save();
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(L.canvas, 0, 0);
      c.restore();
    }
    if (scene.trouble === 'hand') this.hand(c, t);
    if (scene.pole) c.drawImage(this.front.canvas, -PAD, -PAD);
    c.setTransform(1, 0, 0, 1, 0, 0);

    // Netzflackern (100 Hz) mit zeilenweiser Belichtung: helle und dunkle Streifen, die wandern
    const depth = scene.trouble === 'flackern' ? 0.32 : scene.fps > 100 ? 0.05 : 0.01;
    const blur = Math.abs(Math.sin(Math.PI * 100 * scene.exposure) / (Math.PI * 100 * scene.exposure));
    const readout = scene.fps > 100 ? 0.0075 : 0.016;
    c.globalCompositeOperation = 'multiply';
    const g = c.createLinearGradient(0, 0, 0, H);
    for (let k = 0; k <= 48; k++) {
      const u = k / 48;
      const v = 1 - depth * blur * (0.5 + 0.5 * Math.cos(2 * Math.PI * 100 * (t + u * readout)));
      const q = Math.round(255 * v);
      g.addColorStop(u, `rgb(${q},${q},${Math.round(255 * (1 - (1 - v) * 1.15))})`);
    }
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'source-over';
    for (const tile of [this.grain[Math.floor(this.r() * 3)]!, this.grain[3]!]) {
      const ox = -Math.floor(this.r() * 512);
      const oy = -Math.floor(this.r() * 512);
      for (let x = ox; x < W; x += 512) for (let y = oy; y < H; y += 512) c.drawImage(tile, x, y);
    }
  }
}
