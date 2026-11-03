import { render } from 'preact';
import { App } from './ui/App';
import './ui/theme.css';
import { project } from './state/project';
import * as chartStore from './chart/store';
import { isNative } from './native/bridge';

render(<App />, document.getElementById('app')!);

// Nur für Entwicklung und Tests im Browser
if (import.meta.env.DEV) (window as unknown as { __trak: unknown }).__trak = { project, chartStore };

// Offline nach dem ersten Laden
if ('serviceWorker' in navigator && import.meta.env.PROD && !isNative()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
