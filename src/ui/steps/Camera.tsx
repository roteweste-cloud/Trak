// Direkt filmen: Start, Versuch, Stopp, fertig.

import { useEffect, useRef, useState } from 'preact/hooks';
import { cameraProblem, LiveCamera, type Facing } from '../../camera/live-recorder.ts';
import { fmt } from '../../core/format.ts';
import { view } from '../../state/app.ts';
import { begin } from '../../state/measure.ts';
import { Icon } from '../components/Icon.tsx';

/** Danach stoppt die Aufnahme von selbst. */
const LONGEST = 20;

export function Camera() {
  const video = useRef<HTMLVideoElement>(null);
  const cam = useRef<LiveCamera | null>(null);
  const [facing, setFacing] = useState<Facing>('environment');
  const [state, setState] = useState<'oeffnet' | 'bereit' | 'laeuft' | 'fertig'>('oeffnet');
  const [problem, setProblem] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [time, setTime] = useState(0);
  const started = useRef(0);

  useEffect(() => {
    let gone = false;
    setState('oeffnet');
    setProblem(null);
    setFps(0);
    LiveCamera.open(video.current!, facing)
      .then(async (c) => {
        if (gone) return c.close();
        cam.current = c;
        setState('bereit');
        const f = await c.measure(video.current!);
        if (!gone) setFps(Math.round(f));
      })
      .catch((e) => !gone && setProblem(cameraProblem(e)));
    return () => {
      gone = true;
      cam.current?.close();
      cam.current = null;
    };
  }, [facing]);

  useEffect(() => {
    if (state !== 'laeuft') return;
    const id = setInterval(() => {
      const t = (performance.now() - started.current) / 1000;
      setTime(t);
      if (t > LONGEST) void finish();
    }, 100);
    return () => clearInterval(id);
  }, [state]);

  const start = (): void => {
    try {
      cam.current!.start();
      started.current = performance.now();
      setTime(0);
      setState('laeuft');
    } catch {
      setProblem('Die Aufnahme startet hier nicht. Nimm „Video wählen“.');
    }
  };
  const finish = async (): Promise<void> => {
    if (!cam.current) return;
    setState('fertig');
    try {
      const r = await cam.current.stop();
      cam.current.close();
      cam.current = null;
      await begin(r.file, 'direkt');
    } catch {
      setProblem('Die Aufnahme ist fehlgeschlagen. Versuche es noch einmal.');
    }
  };

  const running = state === 'laeuft';
  return (
    <main class="tk-work">
      <div class="lr-stage tk-video">
        <video ref={video} playsInline muted data-front={facing === 'user' ? '' : undefined} />
        {problem && (
          <div class="lr-empty">
            <h2>{problem}</h2>
          </div>
        )}
        {running && (
          <span class="lr-badge tk-rec lr-num">
            <i /> {fmt(time, 1)} s
          </span>
        )}
        {!running && fps > 0 && <span class="lr-badge tk-fps lr-num">{fps} Bilder/s</span>}
      </div>
      <footer class="tk-bar">
        <button type="button" class="lr-btn" onClick={() => (view.value = 'start')} disabled={state === 'fertig'}>
          <Icon name="back" /> Zurück
        </button>
        {!running && (
          <button type="button" class="lr-btn is-icon" aria-label="Kamera wechseln" onClick={() => setFacing(facing === 'user' ? 'environment' : 'user')}>
            <Icon name="swap" />
          </button>
        )}
        <p class="tk-say">{running ? 'Jetzt den Versuch zeigen' : 'Gerät ruhig hinstellen, Lineal oder bekannte Länge mit ins Bild'}</p>
        {running ? (
          <button type="button" class="lr-btn tk-main is-stop" onClick={() => void finish()}>
            <i class="tk-stop" /> Stopp
          </button>
        ) : (
          <button type="button" class="lr-btn is-primary tk-main" disabled={state !== 'bereit' || !!problem} onClick={start}>
            <i class="tk-dot" /> {state === 'fertig' ? 'Moment …' : 'Start'}
          </button>
        )}
      </footer>
    </main>
  );
}
