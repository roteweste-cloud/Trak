import { useSignal } from '@preact/signals';
import { bodies, film, progress, scale, noScale, say, step, toast, view, type Step } from '../state/app.ts';
import { goTo, revisit } from '../state/measure.ts';
import { canFullscreen, fromHomeScreen, full, isApple, toggleFullscreen } from './fullscreen.ts';
import { Icon } from './components/Icon.tsx';
import { count, giveFeedback, isOptedOut, onLireo, setUsageOptOut } from './lireo.ts';
import { Camera } from './steps/Camera.tsx';
import { Start, Waiting } from './steps/Start.tsx';
import { Work } from './steps/Work.tsx';

const STEPS: { n: Step; icon: string; title: string }[] = [
  { n: 1, icon: 'camera', title: 'Video' },
  { n: 2, icon: 'ruler', title: 'Messen' },
  { n: 3, icon: 'path', title: 'Verfolgen' },
  { n: 4, icon: 'chart', title: 'Auswerten' },
];

export function App() {
  const help = useSignal(false);
  const at = view.value === 'messung' ? step.value : 1;
  const open = (n: Step): boolean =>
    n === 1 || (!!film.value && (n === 2 || (n === 3 && (!!scale.value || noScale.value)) || (n === 4 && bodies.value.length > 0 && !progress.value && (!!scale.value || noScale.value))));
  return (
    <div class="lr-app tk-app">
      <header class="lr-head">
        <div class="lr-head-id">
          <span class="lr-signet">
            <Icon name="path" size={26} />
          </span>
          <span class="lr-head-name">
            <b>Trak</b>
            <small class="lr-hide-small">Videoanalyse</small>
          </span>
        </div>
        <div class="lr-head-center">
          <div class="lr-levels" role="radiogroup" aria-label="Schritt">
            {STEPS.map((s) => (
              <button
                key={s.n}
                type="button"
                role="radio"
                class="lr-level"
                aria-checked={at === s.n}
                disabled={!open(s.n)}
                onClick={() => at !== s.n && (s.n < at && s.n > 1 ? revisit(s.n) : goTo(s.n))}
              >
                <Icon name={s.icon} />
                <span>
                  <b>
                    {s.n} {s.title}
                  </b>
                </span>
              </button>
            ))}
          </div>
        </div>
        <nav class="lr-head-actions" aria-label="Werkzeuge">
          <button type="button" class="lr-btn" aria-label="Hilfe" onClick={() => (help.value = true)}>
            <Icon name="help" />
          </button>
          {!fromHomeScreen && (
            <button
              type="button"
              class="lr-btn"
              data-leaves
              aria-label={full.value ? 'Vollbild beenden' : 'Vollbild'}
              onClick={() => {
                count('vollbild');
                if (!toggleFullscreen()) say(isApple ? 'Teilen → „Zum Home-Bildschirm“: Dann startet Trak immer im Vollbild.' : 'Vollbild geht in diesem Browser nicht.', 5000);
              }}
            >
              <Icon name={full.value ? 'fullscreenExit' : 'fullscreen'} />
            </button>
          )}
        </nav>
      </header>
      {view.value === 'start' && <Start />}
      {view.value === 'warten' && <Waiting />}
      {view.value === 'kamera' && <Camera />}
      {view.value === 'messung' && <Work />}
      {help.value && <Help onClose={() => (help.value = false)} />}
      {toast.value && (
        <div class="lr-toast" role="status">
          {toast.value}
        </div>
      )}
    </div>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  const off = useSignal(isOptedOut());
  return (
    <div class="lr-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section class="lr-dialog tk-help" role="dialog" aria-modal="true" aria-label="Hilfe" data-scroll>
        <h2>So gelingt die Messung</h2>
        <ul>
          <li>
            <Icon name="camera" /> Gerät hinstellen oder anlehnen, nicht in der Hand halten.
          </li>
          <li>
            <Icon name="ruler" /> Lineal oder Meterstab dorthin legen, wo sich das Objekt bewegt.
          </li>
          <li>
            <Icon name="bulb" /> Viel Licht und ein Objekt, das sich farblich vom Hintergrund abhebt.
          </li>
          <li>
            <Icon name="hand" /> Über Video oder Diagramm wischen, um durch die Zeit zu gehen.
          </li>
          {isApple && canFullscreen && !fromHomeScreen && (
            <li>
              <Icon name="share" /> Teilen → „Zum Home-Bildschirm“: Dann startet Trak immer im Vollbild.
            </li>
          )}
        </ul>
        <p class="tk-about">
          Trak {__TRAK_VERSION__} · Deine Videos bleiben auf diesem Gerät.
          {onLireo && ' Gezählt werden nur anonyme Aufrufe.'}
        </p>
        <div class="tk-row is-wrap">
          {onLireo && (
            <button type="button" class="lr-btn" data-leaves onClick={() => (onClose(), giveFeedback())}>
              <Icon name="feedback" /> Rückmeldung
            </button>
          )}
          {onLireo && (
            <button type="button" class="lr-btn is-ghost" data-leaves aria-pressed={!off.value} onClick={() => setUsageOptOut((off.value = !off.value))}>
              Zählen: {off.value ? 'aus' : 'an'}
            </button>
          )}
          <a class="lr-btn is-ghost" data-leaves href="?check">
            Gerät testen
          </a>
        </div>
        <button type="button" class="lr-btn is-icon is-ghost lr-close" aria-label="Schließen" onClick={onClose}>
          <Icon name="close" />
        </button>
      </section>
    </div>
  );
}
