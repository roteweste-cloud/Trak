// Vollbild ohne Nachfrage: Der erste Tipp auf einen Knopf schaltet um (früher erlauben es Browser nicht).

import { signal } from '@preact/signals';
import { aiming } from '../state/app.ts';

type FsDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void;
};
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => void };

const doc = document as FsDoc;
const root = document.documentElement as FsEl;

const isOn = (): boolean => !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
export const full = signal(isOn());

export const canFullscreen = !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled) && !!(root.requestFullscreen || root.webkitRequestFullscreen);

export const fromHomeScreen =
  (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;

/** iPad und iPhone: dort hilft das Symbol auf dem Home-Bildschirm */
export const isApple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const touch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1;

/** Wie oft hat der Nutzer das Vollbild selbst verlassen? Ab zwei Mal bleibt Trak draußen. */
let left = 0;
let mine = false;

function enter(): void {
  try {
    const p = root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : (root.webkitRequestFullscreen?.() as unknown);
    (p as Promise<void> | undefined)?.catch?.(() => undefined);
  } catch {
    /* Dann eben ohne */
  }
}

export function toggleFullscreen(): boolean {
  if (!canFullscreen) return false;
  if (isOn()) {
    mine = true;
    left = 2;
    if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => undefined);
    else doc.webkitExitFullscreen?.();
  } else {
    left = 0;
    enter();
  }
  return true;
}

export function watchFullscreen(): void {
  const changed = (): void => {
    const on = isOn();
    if (full.value && !on && !mine) left++;
    mine = false;
    full.value = on;
  };
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);
  if (!canFullscreen || fromHomeScreen || !touch) return;
  document.addEventListener('click', (e) => {
    const b = (e.target as Element | null)?.closest?.('button, [role="button"]');
    // Dateiauswahl und Kamera-App brauchen den Tipp selbst
    if (!b || b.closest('[data-leaves]') || isOn() || left >= 2 || aiming.value) return;
    enter();
  });
}

/** Kein Zusammenziehen, kein Verschieben der Seite: beides beendet in Safari das Vollbild. */
export function calmGestures(): void {
  const no = (e: Event): void => e.preventDefault();
  document.addEventListener('gesturestart', no);
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1 || !(e.target as Element | null)?.closest?.('[data-scroll]')) e.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener('contextmenu', no);
}
