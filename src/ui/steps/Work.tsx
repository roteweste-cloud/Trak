// Messen, Verfolgen, Auswerten: Die Videobühne bleibt stehen, nur die Leiste und die Diagramme wechseln.

import { useSignal } from '@preact/signals';
import {
  askSlomo,
  bodies,
  charts,
  deep,
  ends,
  film,
  finding,
  motion,
  noScale,
  playing,
  pointing,
  progress,
  scale,
  scaleKept,
  showFit,
  showSlope,
  step,
} from '../../state/app.ts';
import { answerSlomo, confirm, pause, play, setScale } from '../../state/measure.ts';
import { fmt, parseNumber } from '../../core/format.ts';
import { ChartCard } from '../components/ChartCard.tsx';
import { Icon } from '../components/Icon.tsx';
import { DIGITS, KeyBar, typeDigit } from '../components/KeyBar.tsx';
import { VideoStage } from '../components/VideoStage.tsx';
import { EntryBar, entry, More, toggleDeep } from '../more/More.tsx';
import { chartsNow } from '../series.ts';
import { hasSlomoCamera } from '../../camera/slomo-link.ts';
import { filmLive, filmSlomo } from './Start.tsx';
import { takeFile } from '../files.ts';

export function Work() {
  return (
    <main class="tk-work" data-step={step.value} data-deep={step.value === 4 && deep.value ? (pointing.value ? 'zeigen' : '') : undefined}>
      <div class="tk-split">
        <div class="tk-left" style={film.value ? { '--shape': `${film.value.w} / ${film.value.h}` } : undefined}>
          <VideoStage />
          {step.value === 4 && deep.value && <More />}
        </div>
        {step.value === 4 && <Charts />}
      </div>
      {step.value === 2 && <ScaleBar />}
      {step.value === 3 && <TrackBar />}
      {step.value === 4 && <ChartBar />}
    </main>
  );
}

function Busy() {
  const p = progress.value;
  if (!p) return null;
  return (
    <div class="tk-busy" role="status">
      <span>{p.text} …</span>
      <progress max={1} value={p.share} />
    </div>
  );
}

const LENGTHS: [string, number][] = [
  ['1 m', 1],
  ['50 cm', 0.5],
  ['30 cm', 0.3],
];

function ScaleBar() {
  const own = useSignal<string | null>(null);
  const unit = useSignal<'cm' | 'm'>('cm');
  if (!film.value)
    return (
      <footer class="tk-bar">
        <Busy />
      </footer>
    );
  if (askSlomo.value)
    return (
      <footer class="tk-bar">
        <p class="tk-say is-ask">Ist das Video in Zeitlupe aufgenommen?</p>
        <button type="button" class="lr-btn" onClick={() => answerSlomo(120)}>
          Ja, Slo-Mo (120)
        </button>
        <button type="button" class="lr-btn" onClick={() => answerSlomo(240)}>
          Ja, Slo-Mo (240)
        </button>
        <button type="button" class="lr-btn is-primary tk-main" onClick={() => answerSlomo(1)}>
          Nein, normal
        </button>
      </footer>
    );
  const n = ends.value.length;
  if (own.value !== null) {
    const v = parseNumber(own.value);
    return (
      <footer class="tk-bar is-keys">
        <div class="lr-input tk-own" aria-live="polite">
          <output class="lr-num">{own.value || '0'}</output>
          <button type="button" class="lr-btn is-ghost" aria-label={`Einheit ${unit.value}, antippen zum Wechseln`} onClick={() => (unit.value = unit.value === 'cm' ? 'm' : 'cm')}>
            {unit.value}
          </button>
        </div>
        <KeyBar keys={DIGITS} onKey={(k) => (own.value = typeDigit(own.value!, k))} onBack={() => (own.value = own.value ? own.value.slice(0, -1) : null)} />
        <button type="button" class="lr-btn is-primary tk-main" disabled={!v || v <= 0} onClick={() => setScale(v! * (unit.value === 'cm' ? 0.01 : 1))}>
          <Icon name="check" /> Fertig
        </button>
      </footer>
    );
  }
  return (
    <footer class="tk-bar">
      {n < 2 ? (
        <>
          <button type="button" class="lr-btn is-ghost" onClick={() => (noScale.value = true)}>
            Ohne Maßstab
          </button>
          <p class="tk-say is-ask">
            {n === 0 ? (film.value.source === 'beispiel' ? 'Der rot-weiße Stab ist 1 m lang: Tippe auf ein Ende' : 'Tippe auf ein Ende einer bekannten Länge, zum Beispiel eines Lineals') : 'Und jetzt auf das andere Ende'}
          </p>
        </>
      ) : (
        <>
          <button type="button" class="lr-btn is-ghost" onClick={() => (ends.value = [])}>
            <Icon name="undo" /> Neu setzen
          </button>
          <p class="tk-say is-ask">Wie lang ist das?</p>
          {LENGTHS.map(([text, m]) => (
            <button key={text} type="button" class="lr-btn is-primary tk-main tk-length" onClick={() => setScale(m)}>
              {text}
            </button>
          ))}
          <button type="button" class="lr-btn tk-main tk-length" onClick={() => (own.value = '')}>
            Andere …
          </button>
        </>
      )}
    </footer>
  );
}

function TrackBar() {
  if (progress.value)
    return (
      <footer class="tk-bar">
        <Busy />
      </footer>
    );
  const found = bodies.value.length > 0;
  return (
    <footer class="tk-bar">
      <PlayButton />
      <p class="tk-say is-ask">
        {finding.value === 'nichts' || !found ? 'Tippe auf das Objekt, das du messen willst' : 'Passt das? Sonst tippe auf das richtige Objekt'}
      </p>
      <button type="button" class="lr-btn is-primary tk-main" disabled={!found} onClick={confirm}>
        <Icon name="check" /> Passt
      </button>
    </footer>
  );
}

export function PlayButton() {
  const on = playing.value;
  return (
    <button type="button" class="lr-btn is-icon" aria-label={on ? 'Pause' : 'Abspielen'} onClick={() => (on ? pause() : void play())}>
      <Icon name={on ? 'pause' : 'play'} />
    </button>
  );
}

function Charts() {
  const m = motion.value;
  if (!m) return <section class="lr-card tk-none">Zu wenige Messpunkte für ein Diagramm. Tippe oben auf „Verfolgen“ und wähle das Objekt.</section>;
  const two = chartsNow();
  return (
    <div class="tk-charts">
      {([0, 1] as const).map((i) => (
        <ChartCard key={i} series={two[i]} where={i} onPick={(s) => (charts.value = i === 0 ? [[s], two[1]] : [two[0], [s]])} />
      ))}
    </div>
  );
}

function ChartBar() {
  if (entry.value) return <EntryBar />;
  const kept = scaleKept.value && scale.value && !deep.value;
  return (
    <footer class="tk-bar">
      <PlayButton />
      <button type="button" class="lr-btn" aria-pressed={showSlope.value} onClick={() => (showSlope.value = !showSlope.value)}>
        <Icon name="slope" /> <span class="tk-word">Steigung</span>
      </button>
      <button type="button" class="lr-btn" aria-pressed={showFit.value} onClick={() => (showFit.value = !showFit.value)}>
        <Icon name="curve" /> <span class="tk-word">Ausgleich</span>
      </button>
      <button type="button" class="lr-btn" aria-pressed={deep.value} onClick={toggleDeep}>
        <Icon name="sliders" /> <span class="tk-word">Genauer auswerten</span>
      </button>
      <p class="tk-say">{kept ? `Maßstab übernommen: ${fmt(scale.value!.metres * 100, 0)} cm` : ''}</p>
      <Next />
    </footer>
  );
}

/** Nächster Versuch auf demselben Weg wie der letzte */
function Next() {
  const source = film.value?.source;
  const text = (
    <>
      Nächster Versuch <Icon name="forward" />
    </>
  );
  if (source === 'direkt')
    return (
      <button type="button" class="lr-btn is-primary tk-main" onClick={filmLive}>
        {text}
      </button>
    );
  if (source === 'slomo' && hasSlomoCamera())
    return (
      <button type="button" class="lr-btn is-primary tk-main" data-leaves onClick={filmSlomo}>
        {text}
      </button>
    );
  return (
    <label class="lr-btn is-primary tk-main" data-leaves>
      <input type="file" class="lr-sr" accept="video/*" multiple onChange={(e) => takeFile(e, 'datei')} />
      {text}
    </label>
  );
}
