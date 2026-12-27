// Prüfvideo, in dem jedes Bild seine Nummer als Muster aus 10 großen Feldern trägt (9 Bit und eine Prüfstelle).

export const FRAMES = 160;
const COLS = 5;

const bitsOf = (i: number): number[] => {
  const v = i + 1;
  const bits = Array.from({ length: 9 }, (_, k) => (v >> k) & 1);
  return [...bits, bits.reduce((a, b) => a ^ b, 1)];
};

export function drawNumber(c: OffscreenCanvasRenderingContext2D, w: number, h: number, i: number): void {
  for (const [k, on] of bitsOf(i).entries()) {
    c.fillStyle = on ? '#e8e8e8' : '#181818';
    c.fillRect(((k % COLS) * w) / COLS, k < COLS ? 0 : h / 2, w / COLS, h / 2);
  }
  // Etwas Rauschen, damit zwei Bilder nie gleich sind
  c.fillStyle = 'rgba(128,128,128,.25)';
  for (let q = 0; q < 200; q++) c.fillRect(Math.random() * w, Math.random() * h, 5, 5);
}

/** Bildnummer aus einem (verkleinerten) Bild; -1, wenn die Prüfstelle nicht passt */
export function readNumber(img: ImageData): number {
  const bits = Array.from({ length: 10 }, (_, k) => {
    const x = Math.floor(((k % COLS) + 0.5) * (img.width / COLS));
    const y = Math.floor((k < COLS ? 0.25 : 0.75) * img.height);
    let s = 0;
    for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) s += img.data[((y + j) * img.width + x + i) * 4 + 1]!;
    return s / 81 > 128 ? 1 : 0;
  });
  let v = 0;
  for (let k = 0; k < 9; k++) v |= bits[k]! << k;
  return bitsOf(v - 1)[9] === bits[9] && v > 0 ? v - 1 : -1;
}
