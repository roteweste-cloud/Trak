// Verschiebung, Drehung und Zoom der Kamera gegenüber dem Referenzbild.
// Koordinaten: Bildpunkte im Analysebild, Mitte des ersten Bildpunkts bei 0,5.

/** x' = a·x − b·y + tx, y' = b·x + a·y + ty (Referenzbild → gefilmtes Bild) */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

export const IDENTITY: Similarity = { a: 1, b: 0, tx: 0, ty: 0 };

export const apply = (s: Similarity, x: number, y: number): [number, number] => [
  s.a * x - s.b * y + s.tx,
  s.b * x + s.a * y + s.ty,
];

export function invert(s: Similarity): Similarity {
  const d = s.a * s.a + s.b * s.b;
  const a = s.a / d;
  const b = -s.b / d;
  return { a, b, tx: -(a * s.tx - b * s.ty), ty: -(b * s.tx + a * s.ty) };
}

/** Größte Verschiebung an den Bildecken */
export function reach(s: Similarity, w: number, h: number): number {
  let r = 0;
  for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]] as const) {
    const [u, v] = apply(s, x, y);
    r = Math.max(r, Math.hypot(u - x, v - y));
  }
  return r;
}
