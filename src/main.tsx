import { render } from 'preact';
import './lireo-theme.css';
import './ui/app.css';
import { isWaiting } from './camera/slomo-link.ts';
import { view } from './state/app.ts';
import { findSaved } from './state/measure.ts';
import { App } from './ui/App.tsx';
import { calmGestures, watchFullscreen } from './ui/fullscreen.ts';
import { resumable } from './ui/steps/Start.tsx';

calmGestures();
watchFullscreen();
render(<App />, document.getElementById('app')!);

if (isWaiting()) view.value = 'warten';
void findSaved().then((s) => {
  if (!s) return;
  resumable.value = s;
  // Das iPad hat die Seite aus dem Speicher geworfen: an derselben Stelle weiter
  if (s.fresh && view.value === 'start') void s.open();
});
