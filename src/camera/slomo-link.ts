// Öffnet die Kamera-App von iPad und iPhone direkt im Slo-Mo-Modus.
//
// Safari darf „camera:“-Adressen nicht selbst aufrufen, die vorinstallierte App „Kurzbefehle“ schon: Sie bekommt
// einen Aufruf ohne Kurzbefehl, scheitert daran und öffnet die Adresse, die für Fehler vorgesehen ist.

const CAMERA = 'camera://configuration?capturemode=slomo&capturedevice=back&trak=1';
export const SLOMO_LINK = `shortcuts://x-callback-url/run-shortcut?x-error=${encodeURIComponent(CAMERA)}`;

const WAITING = 'trak3.wartet';

/** iPad (meldet sich als Mac mit Touch) oder iPhone? Nur dort gibt es die Kamera-App mit Slo-Mo. */
export function hasSlomoCamera(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean {
  return /iPad|iPhone|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

/**
 * Wechselt zur Kamera. Ergebnis false: Nach drei Sekunden ist Trak immer noch zu sehen, der Wechsel hat also
 * nicht geklappt und die Oberfläche zeigt die Bildanleitung.
 */
export function openSlomoCamera(): Promise<boolean> {
  markWaiting(true);
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      document.removeEventListener('visibilitychange', left);
      window.removeEventListener('pagehide', leftPage);
      clearTimeout(timer);
      resolve(ok);
    };
    const left = (): void => {
      if (document.hidden) done(true);
    };
    const leftPage = (): void => done(true);
    const timer = setTimeout(() => done(false), 3000);
    document.addEventListener('visibilitychange', left);
    window.addEventListener('pagehide', leftPage);
    window.location.href = SLOMO_LINK;
  });
}

/** Merkt über ein Neuladen hinweg, dass gleich ein Slo-Mo-Video kommt. */
export function markWaiting(on: boolean): void {
  try {
    if (on) localStorage.setItem(WAITING, String(Date.now()));
    else localStorage.removeItem(WAITING);
  } catch {
    /* Ohne Speicher zeigt Trak einfach die Startseite. */
  }
}

export function isWaiting(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(WAITING));
    return at > 0 && now - at < 30 * 60_000;
  } catch {
    return false;
  }
}
