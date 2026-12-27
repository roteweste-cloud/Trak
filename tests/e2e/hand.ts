// Bedient Trak wie ein Finger und zählt mit.

import type { Page } from 'playwright-core';

export class Hand {
  taps = 0;
  readonly page: Page;
  constructor(page: Page) {
    this.page = page;
    page.setDefaultTimeout(8000);
  }
  async button(name: string | RegExp): Promise<void> {
    this.taps++;
    await this.page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name }).tap();
  }
  /** Tipp auf eine Stelle der Szene (1280×720) */
  async scene(x: number, y: number): Promise<void> {
    this.taps++;
    const b = (await this.page.locator('.tk-video').boundingBox())!;
    const k = Math.min(b.width / 1280, b.height / 720);
    await this.page.touchscreen.tap(b.x + (b.width - 1280 * k) / 2 + x * k, b.y + (b.height - 720 * k) / 2 + y * k);
    await this.page.waitForTimeout(60);
  }
  async ready(): Promise<void> {
    await this.page.waitForFunction(() => document.querySelector('.tk-still canvas'), null, { timeout: 20000 });
  }
  async scale(ppm: number, x = 150, y = 640): Promise<void> {
    await this.scene(x, y);
    await this.scene(x + ppm, y);
    await this.button('1 m');
  }
  /** Der senkrechte Meterstab in den Fallszenen */
  async stick(ppm: number): Promise<void> {
    await this.scene(1018, 640);
    await this.scene(1018, 640 - ppm);
    await this.button('1 m');
  }
  /** Wartet auf die Diagramme; bestätigt die Bahn, falls Trak fragt. Ergebnis: Wurde gefragt? */
  async charts(ms = 40000): Promise<boolean> {
    const which = await this.page.waitForFunction(
      () => (document.querySelector('.tk-charts') ? 'da' : [...document.querySelectorAll('button')].some((b) => b.textContent!.trim() === 'Passt' && !b.disabled) ? 'frage' : ''),
      null,
      { timeout: ms },
    );
    if ((await which.jsonValue()) === 'da') return false;
    await this.button('Passt');
    await this.page.locator('.tk-charts').waitFor();
    return true;
  }
  /** Wert aus einer Ausgleichskurve, z. B. a im v-t-Diagramm */
  async fit(chart: string): Promise<number> {
    const text = await this.page.locator(`section[aria-label="${chart}-Diagramm"] .is-fit b`).textContent({ timeout: 3000 });
    return Number(/= ([−\d,]+)/.exec(text ?? '')?.[1]?.replace('−', '-').replace(',', '.'));
  }
}
