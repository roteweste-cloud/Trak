import { render } from 'preact';
import './lireo-theme.css';
import './ui/app.css';
import { isWaiting } from './camera/slomo-link.ts';
import { view } from './state/app.ts';
import { findSaved } from './state/measure.ts';
import { App } from './ui/App.tsx';
import { calmGestures, watchFullscreen } from './ui/fullscreen.ts';
import { connect } from './ui/lireo.ts';
import { resumable } from './ui/steps/Start.tsx';

const root = document.getElementById('app')!;
calmGestures();

if (/[?&]check\b/.test(location.search)) {
  // Seite für den Geräte-Check, nur auf Wunsch geladen
  void import('./check/Check.tsx').then(({ Check }) => render(<Check />, root));
} else {
  watchFullscreen();
  render(<App />, root);
  if (isWaiting()) view.value = 'warten';
  void findSaved().then((s) => {
    if (!s) return;
    resumable.value = s;
    // Das iPad hat die Seite aus dem Speicher geworfen: an derselben Stelle weiter
    if (s.fresh && view.value === 'start') void s.open();
  });
  connect();
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => undefined));
}
