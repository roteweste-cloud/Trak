/** Kalman-Filter mit konstanter Beschleunigung für eine Achse (Ort, Geschwindigkeit, Beschleunigung). */
export class Kalman1D {
  x = [0, 0, 0];
  /** Kovarianz 3×3 zeilenweise. */
  P = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  init(p: number, sigmaP: number, sigmaV: number, sigmaA: number): void {
    this.x = [p, 0, 0];
    this.P = [sigmaP * sigmaP, 0, 0, 0, sigmaV * sigmaV, 0, 0, 0, sigmaA * sigmaA];
  }

  /** q: Spektraldichte des Rucks (Einheit px²/s⁵). */
  predict(dt: number, q: number): void {
    if (dt <= 0) return;
    const [p, v, a] = this.x;
    this.x = [p + v * dt + 0.5 * a * dt * dt, v + a * dt, a];
    const P = this.P;
    // F·P
    const d2 = (dt * dt) / 2;
    const FP = [
      P[0] + dt * P[3] + d2 * P[6], P[1] + dt * P[4] + d2 * P[7], P[2] + dt * P[5] + d2 * P[8],
      P[3] + dt * P[6], P[4] + dt * P[7], P[5] + dt * P[8],
      P[6], P[7], P[8],
    ];
    // (F·P)·Fᵀ
    const n = [
      FP[0] + dt * FP[1] + d2 * FP[2], FP[1] + dt * FP[2], FP[2],
      FP[3] + dt * FP[4] + d2 * FP[5], FP[4] + dt * FP[5], FP[5],
      FP[6] + dt * FP[7] + d2 * FP[8], FP[7] + dt * FP[8], FP[8],
    ];
    const dt2 = dt * dt;
    const dt3 = dt2 * dt;
    const dt4 = dt3 * dt;
    const dt5 = dt4 * dt;
    n[0] += q * (dt5 / 20);
    n[1] += q * (dt4 / 8);
    n[2] += q * (dt3 / 6);
    n[3] += q * (dt4 / 8);
    n[4] += q * (dt3 / 3);
    n[5] += q * (dt2 / 2);
    n[6] += q * (dt3 / 6);
    n[7] += q * (dt2 / 2);
    n[8] += q * dt;
    this.P = n;
  }

  /** Messung des Ortes mit Varianz r. Gibt die Innovation (z − vorhergesagt) und deren Varianz zurück. */
  update(z: number, r: number): { innovation: number; s: number } {
    const P = this.P;
    const s = P[0] + r;
    const innovation = z - this.x[0];
    const k = [P[0] / s, P[3] / s, P[6] / s];
    this.x = [this.x[0] + k[0] * innovation, this.x[1] + k[1] * innovation, this.x[2] + k[2] * innovation];
    const row = [P[0], P[1], P[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) this.P[i * 3 + j] -= k[i] * row[j];
    return { innovation, s };
  }

  get posVar(): number {
    return this.P[0];
  }
}
