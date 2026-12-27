import { signal } from '@preact/signals';
import { hasSlomoCamera, markWaiting, openSlomoCamera } from '../../camera/slomo-link.ts';
import { canRecord } from '../../camera/live-recorder.ts';
import { film, view } from '../../state/app.ts';
import { rememberView, reopen, type Resumable } from '../../state/measure.ts';
import { Icon } from '../components/Icon.tsx';
import { takeFile } from '../files.ts';
import { EXAMPLES, openExample } from '../examples.ts';
import { canFullscreen, fromHomeScreen, isApple } from '../fullscreen.ts';

export const resumable = signal<Resumable | null>(null);
/** Kamera-App ließ sich nicht öffnen: Bildanleitung zeigen */
export const slomoFailed = signal(false);

/** Auswahl der Beispielvideos ist offen */
export const examplesOpen = signal(false);

const HINT = 'trak3.home-hinweis';
const seenHint = (): boolean => {
  try {
    if (localStorage.getItem(HINT)) return true;
    localStorage.setItem(HINT, '1');
    return false;
  } catch {
    return true;
  }
};
/** Einmal, beim ersten Besuch auf iPad oder iPhone */
const homeHint = signal(isApple && !fromHomeScreen && !seenHint());

export function filmLive(): void {
  rememberView();
  view.value = 'kamera';
}

export function filmSlomo(): void {
  rememberView();
  slomoFailed.value = false;
  view.value = 'warten';
  void openSlomoCamera().then((ok) => (slomoFailed.value = !ok));
}

export function Start() {
  const slomo = hasSlomoCamera();
  if (examplesOpen.value) return <Examples />;
  return (
    <main class="tk-start">
      <h1>Bewegung filmen, Trak zeichnet das Diagramm</h1>
      <div class="tk-ways">
        {canRecord() && (
          <button type="button" class="tk-way" onClick={filmLive}>
            <span class="tk-way-icon">
              <Icon name="camera" size={44} />
            </span>
            <b>Direkt filmen</b>
            <small>Wagen, Pendel, einfacher Fall und Wurf</small>
          </button>
        )}
        {slomo && (
          <button type="button" class="tk-way" data-leaves onClick={filmSlomo}>
            <span class="tk-way-icon">
              <Icon name="slomo" size={44} />
            </span>
            <b>Slo-Mo filmen</b>
            <small>Schnelle Bewegungen, viermal so viele Messpunkte</small>
          </button>
        )}
        {!slomo && <FileWay big={!slomo} />}
      </div>
      <div class="tk-also">
        {slomo && <FileWay big={false} />}
        <button type="button" class="lr-btn" onClick={() => (examplesOpen.value = true)}>
          <Icon name="play" /> Beispiel
        </button>
        {(film.value || resumable.value) && (
          <button
            type="button"
            class="lr-btn"
            onClick={() => {
              if (film.value) reopen();
              else void resumable.value!.open();
            }}
          >
            <Icon name="chart" /> Letzte Messung
          </button>
        )}
      </div>
      {homeHint.value && (
        <div class="lr-card tk-home-hint" role="note">
          <Icon name="share" size={28} />
          <p>
            Tipp: „Teilen“ → „Zum Home-Bildschirm“. Dann startet Trak {canFullscreen ? 'sofort im Vollbild' : 'ohne Browserleiste'} und auch ohne Internet.
          </p>
          <button type="button" class="lr-btn" data-leaves onClick={() => (homeHint.value = false)}>
            Verstanden
          </button>
        </div>
      )}
    </main>
  );
}

function Examples() {
  return (
    <main class="tk-start">
      <h1>Beispiel wählen</h1>
      <div class="tk-examples">
        {EXAMPLES.map((e) => (
          <button
            key={e.name}
            type="button"
            onClick={() => {
              examplesOpen.value = false;
              void openExample(e.name);
            }}
          >
            <img src={`./beispiele/${e.name}.jpg`} alt="" width={480} height={270} />
            <b>{e.title}</b>
          </button>
        ))}
      </div>
      <div class="tk-also">
        <button type="button" class="lr-btn" onClick={() => (examplesOpen.value = false)}>
          <Icon name="back" /> Zurück
        </button>
      </div>
    </main>
  );
}

function FileWay({ big }: { big: boolean }) {
  return (
    <label class={big ? 'tk-way' : 'lr-btn'} data-leaves>
      <input type="file" class="lr-sr" accept="video/*" multiple onChange={(e) => takeFile(e, 'datei')} />
      {big ? (
        <>
          <span class="tk-way-icon">
            <Icon name="gallery" size={44} />
          </span>
          <b>Video wählen</b>
          <small>Vom Handy oder Tablet, am besten in Zeitlupe gefilmt</small>
        </>
      ) : (
        <>
          <Icon name="gallery" /> Video wählen
        </>
      )}
    </label>
  );
}

/** Zurück aus der Kamera-App: Das Video liegt in der Fotomediathek. */
export function Waiting() {
  return (
    <main class="tk-start">
      <h1>{slomoFailed.value ? 'So filmst du in Slo-Mo' : 'Video aufgenommen?'}</h1>
      {slomoFailed.value ? (
        <ol class="tk-guide">
          <li>
            <Icon name="home" size={40} />
            <b>Home-Bildschirm öffnen</b>
          </li>
          <li>
            <Icon name="camera" size={40} />
            <b>Kamera lange antippen, dann „Slo-Mo aufnehmen“</b>
          </li>
          <li>
            <Icon name="slomo" size={40} />
            <b>1 s warten, Versuch, 1 s warten</b>
          </li>
          <li>
            <Icon name="back" size={40} />
            <b>Zurück zu Trak</b>
          </li>
        </ol>
      ) : (
        <p class="tk-lead">Beim Filmen: 1 Sekunde warten, Versuch zeigen, noch 1 Sekunde warten.</p>
      )}
      <div class="tk-ways">
        <label class="tk-way is-main" data-leaves>
          <input type="file" class="lr-sr" accept="video/*" multiple onChange={(e) => takeFile(e, 'slomo')} />
          <span class="tk-way-icon">
            <Icon name="gallery" size={44} />
          </span>
          <b>Video holen</b>
          <small>Fotomediathek → neuestes Video → Hinzufügen</small>
        </label>
      </div>
      <div class="tk-also">
        <button type="button" class="lr-btn" data-leaves onClick={filmSlomo}>
          <Icon name="slomo" /> Kamera öffnen
        </button>
        <button
          type="button"
          class="lr-btn is-ghost"
          onClick={() => {
            markWaiting(false);
            view.value = 'start';
          }}
        >
          Abbrechen
        </button>
      </div>
    </main>
  );
}
