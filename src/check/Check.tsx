// lireo.de/trak/?check – zwei Minuten an einem Gerät, danach ein Text zum Weitergeben. Gesendet wird nichts.

import { signal } from '@preact/signals';
import { useRef } from 'preact/hooks';
import { cameraProblem } from '../camera/live-recorder.ts';
import { hasSlomoCamera, markWaiting, openSlomoCamera } from '../camera/slomo-link.ts';
import { Icon } from '../ui/components/Icon.tsx';
import { aboutDevice, checkCamera, checkFile } from './device.ts';

const KEY = 'trak3.check';
type Parts = Partial<Record<'tempo' | 'kamera' | 'slomo' | 'link', string[]>>;
/** Der Wechsel in die Kamera-App kann die Seite aus dem Speicher werfen */
const load = (): Parts => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Parts;
  } catch {
    return {};
  }
};
const parts = signal<Parts>(load());
const busy = signal('');
const copied = signal(false);

function keep(k: keyof Parts, lines: string[]): void {
  parts.value = { ...parts.value, [k]: lines };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(parts.value));
  } catch {
    /* dann eben nur bis zum Neuladen */
  }
}

async function run(k: keyof Parts, job: () => Promise<string[]>): Promise<void> {
  if (busy.value) return;
  busy.value = 'Einen Moment';
  try {
    keep(k, await job());
  } catch (e) {
    const err = e as Error;
    keep(k, [`Fehler: ${err.name} ${err.message}`, ...(k === 'kamera' ? [cameraProblem(e)] : [])]);
  }
  busy.value = '';
}

const tell = (s: string): void => void (busy.value = s);

export function Check() {
  const video = useRef<HTMLVideoElement>(null);
  const p = parts.value;
  const text = [
    ...aboutDevice(),
    ...(p.tempo ? ['', '— Tempo mit Beispielvideo (120 Bilder/s) —', ...p.tempo] : []),
    ...(p.kamera ? ['', '— Direkt filmen —', ...p.kamera] : []),
    ...(p.link ? ['', '— Kamera-App öffnen —', ...p.link] : []),
    ...(p.slomo ? ['', '— Slo-Mo-Video —', ...p.slomo] : []),
  ].join('\n');
  const done = (k: keyof Parts) => (p[k] ? <Icon name="check" /> : null);
  return (
    <div class="lr-app tk-app">
      <main class="tk-check" data-scroll>
        <h1>Geräte-Check</h1>
        <p>Tippe die Knöpfe der Reihe nach an. Trak sendet nichts, den Text unten gibst du selbst weiter.</p>
        <div class="tk-row is-wrap">
          <button
            type="button"
            class="lr-btn is-primary"
            disabled={!!busy.value}
            onClick={() => void run('tempo', async () => checkFile(await (await fetch('./beispiele/fall.mp4')).blob(), 'beispiel', tell))}
          >
            1 Tempo testen {done('tempo')}
          </button>
          <button type="button" class="lr-btn is-primary" disabled={!!busy.value} onClick={() => void run('kamera', () => checkCamera(video.current!, tell))}>
            2 Kamera testen {done('kamera')}
          </button>
          {hasSlomoCamera() && (
            <button
              type="button"
              class="lr-btn is-primary"
              data-leaves
              disabled={!!busy.value}
              onClick={() =>
                void run('link', async () => {
                  const ok = await openSlomoCamera();
                  markWaiting(false);
                  return [ok ? 'Trak wurde verlassen (Kamera-App in Slo-Mo offen? Bitte dazuschreiben)' : 'Nach 3 s nichts passiert'];
                })
              }
            >
              3 Slo-Mo-Kamera öffnen, 3 s filmen {done('link')}
            </button>
          )}
          <label class="lr-btn is-primary" data-leaves>
            <input
              type="file"
              class="lr-sr"
              accept="video/*"
              multiple
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                if (f) void run('slomo', () => checkFile(f, 'slomo', tell));
              }}
            />
            {hasSlomoCamera() ? '4 Slo-Mo-Video holen' : '3 Video wählen'} {done('slomo')}
          </label>
        </div>
        <p class="tk-check-busy" role="status">
          {busy.value && `${busy.value} …`}
        </p>
        <video ref={video} class="tk-check-video" muted playsInline hidden={!busy.value} />
        <pre>{text}</pre>
        <button
          type="button"
          class="lr-btn is-primary"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => (copied.value = true),
              () => (copied.value = false),
            )
          }
        >
          <Icon name={copied.value ? 'check' : 'save'} /> {copied.value ? 'Kopiert' : 'Text kopieren'}
        </button>
      </main>
    </div>
  );
}
