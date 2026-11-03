// Zeichnet das App-Symbol (wie public/icon.svg) als 1024×1024-PNG ohne Transparenz.
// node scripts/gen-ios-icon.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT = 'ios/Trak/Assets.xcassets/AppIcon.appiconset/icon-1024.png';
const N = 1024;
const SS = 3; // Überabtastung für glatte Kanten
const k = N / 64;

const bg = [0x0f, 0x2a, 0x43];
const dot = [0x5c, 0xc8, 0xff];
const ball = [0xff, 0xb0, 0x20];

// Parabel M10 48 Q32 4 54 48 als Punktfolge, Punkte alle 8 Einheiten Bogenlänge (Strich 2, Lücke 6)
const bez = (t) => ({
  x: (1 - t) ** 2 * 10 + 2 * (1 - t) * t * 32 + t * t * 54,
  y: (1 - t) ** 2 * 48 + 2 * (1 - t) * t * 4 + t * t * 48,
});
const pts = [];
{
  let prev = bez(0);
  let acc = 0;
  pts.push(prev);
  for (let i = 1; i <= 2000; i++) {
    const p = bez(i / 2000);
    acc += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
    if (acc >= 8) {
      pts.push(p);
      acc = 0;
    }
  }
}

function colorAt(x, y) {
  const u = x / k;
  const v = y / k;
  if (Math.hypot(u - 32, v - 22) <= 8) return ball;
  for (const p of pts) if (Math.hypot(u - p.x, v - p.y) <= 1.5) return dot;
  return bg;
}

const raw = Buffer.alloc((N * 3 + 1) * N);
for (let y = 0; y < N; y++) {
  raw[y * (N * 3 + 1)] = 0;
  for (let x = 0; x < N; x++) {
    let r = 0, g = 0, b = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const c = colorAt(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
        r += c[0]; g += c[1]; b += c[2];
      }
    }
    const o = y * (N * 3 + 1) + 1 + x * 3;
    raw[o] = Math.round(r / (SS * SS));
    raw[o + 1] = Math.round(g / (SS * SS));
    raw[o + 2] = Math.round(b / (SS * SS));
  }
}

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8; // 8 Bit
ihdr[9] = 2; // RGB, keine Transparenz (App Store verlangt das)
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png);
console.log(`${OUT}: ${png.length} Byte`);
