/**
 * 2D-Beschleunigungs-Kalman-Filter (als zwei entkoppelte 3-Zustands-Filter [p, v, a]).
 * Nutzt echte variable Zeitschritte dt aus der Videodatei – sagt gleichförmige Bewegungen,
 * freien Fall und Parabelwürfe präzise voraus.
 */

export class Kalman1DA {
  /** Zustand [Position, Geschwindigkeit, Beschleunigung]. */
  x0 = 0;
  x1 = 0;
  x2 = 0;
  /** Symmetrische 3×3-Kovarianzmatrix (flach gespeichert). */
  p00 = 1; p01 = 0; p02 = 0;
  p11 = 1; p12 = 0;
  p22 = 1;

  init(pos: number, posVar: number, velVar: number, accVar: number): void {
    this.x0 = pos;
    this.x1 = 0;
    this.x2 = 0;
    this.p00 = posVar; this.p01 = 0; this.p02 = 0;
    this.p11 = velVar; this.p12 = 0;
    this.p22 = accVar;
  }

  /** Vorhersage um dt > 0 Sekunden mit Ruck-Varianz q (in px²/s⁶). */
  predict(dt: number, q: number): void {
    const dt2 = dt * dt;
    const h = 0.5 * dt2;

    // x' = F * x
    this.x0 = this.x0 + this.x1 * dt + this.x2 * h;
    this.x1 = this.x1 + this.x2 * dt;

    // P' = F P F^T + Q (konstante Ruck-Störung)
    const f00 = this.p00 + this.p01 * dt + this.p02 * h;
    const f01 = this.p01 + this.p11 * dt + this.p12 * h;
    const f02 = this.p02 + this.p12 * dt + this.p22 * h;

    const f10 = this.p01 + this.p02 * dt;
    const f11 = this.p11 + this.p12 * dt;
    const f12 = this.p12 + this.p22 * dt;

    const dt3 = dt2 * dt;
    const dt4 = dt2 * dt2;
    const dt5 = dt4 * dt;
    const dt6 = dt3 * dt3;

    this.p00 = f00 + f01 * dt + f02 * h + (q * dt6) / 36;
    this.p01 = f01 + f02 * dt + (q * dt5) / 12;
    this.p02 = f02 + (q * dt4) / 6;
    this.p11 = f11 + f12 * dt + (q * dt4) / 4;
    this.p12 = f12 + (q * dt3) / 2;
    this.p22 = this.p22 + q * dt2;
    void f10;
  }

  /** Mahalanobis-Innovation für eine Messung z mit Messvarianz r. */
  innovationSq(z: number, r: number): number {
    const innov = z - this.x0;
    const s = this.p00 + r;
    return s > 1e-9 ? (innov * innov) / s : 0;
  }

  /** Mess-Update mit Position z und Messvarianz r. */
  update(z: number, r: number): void {
    const innov = z - this.x0;
    const s = this.p00 + r;
    if (s <= 1e-12) return;
    const k0 = this.p00 / s;
    const k1 = this.p01 / s;
    const k2 = this.p02 / s;

    this.x0 += k0 * innov;
    this.x1 += k1 * innov;
    this.x2 += k2 * innov;

    const p00 = this.p00;
    const p01 = this.p01;
    const p02 = this.p02;
    this.p00 = (1 - k0) * p00;
    this.p01 = (1 - k0) * p01;
    this.p02 = (1 - k0) * p02;
    this.p11 = Math.max(1e-6, this.p11 - k1 * p01);
    this.p12 = this.p12 - k1 * p02;
    this.p22 = Math.max(1e-6, this.p22 - k2 * p02);
  }
}
