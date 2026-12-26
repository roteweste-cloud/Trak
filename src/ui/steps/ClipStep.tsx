/**
 * Schritt 1 – Ausschnitt wählen (vor der einmaligen Frame-Extraktion):
 * Schüler schieben Beginn und Ende direkt auf die eigentliche Bewegung (z. B. 1–4 s),
 * damit die Extraktion blitzschnell läuft und im Diagramm genau der Versuch startet.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatDe } from '../../physics';
import { store } from '../../state/store';
import { Icon } from '../Icons';

export function ClipStep() {
  const opened = store.opened.value;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  const startF = store.trimStart.value;
  const endF = store.trimEnd.value;
  const timeScale = store.timeScale.value;

  const info = opened?.info;
  const total = info?.timestamps.length ?? 0;

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !info) return;
    const onTime = () => {
      if (v.currentTime >= info.timestamps[endF] + 0.02) {
        v.pause();
        setPlaying(false);
      }
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [info, endF]);

  if (!opened || !info) {
    return (
      <div className="work-body" style={{ alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: 'center' }}>
          <p>Kein Rohvideo zum Zuschneiden geöffnet (bei Demos ist der Ausschnitt bereits fertig).</p>
          <button type="button" className="btn btn-primary" onClick={() => (store.step.value = 'track')}>
            Weiter zu Verfolgen
          </button>
        </div>
      </div>
    );
  }

  const seekPreview = (frameIdx: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    setPlaying(false);
    v.currentTime = info.timestamps[Math.max(0, Math.min(total - 1, frameIdx))];
  };

  const setStart = (f: number) => {
    const clamped = Math.max(0, Math.min(f, endF - 2));
    store.trimStart.value = clamped;
    seekPreview(clamped);
  };

  const setEnd = (f: number) => {
    const clamped = Math.min(total - 1, Math.max(f, startF + 2));
    store.trimEnd.value = clamped;
    seekPreview(clamped);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) {
      v.pause();
      setPlaying(false);
    } else {
      v.currentTime = info.timestamps[startF];
      void v.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  const clipFrames = endF - startF + 1;
  const clipDurReal = (info.timestamps[endF] - info.timestamps[startF]) / timeScale;
  const realFps = info.fps * timeScale;

  return (
    <div className="work-body">
      <section className="stage-pane">
        <div className="stage-canvas-wrap">
          <video ref={videoRef} src={opened.previewUrl} playsInline muted preload="auto" />
          <div className="stage-hint">Schneide auf die eigentliche Bewegung zu</div>
        </div>

        <div className="trim-bar">
          <div className="trim-sliders">
            <div className="trim-row start">
              <label>Beginn</label>
              <button type="button" className="icon-btn" onClick={() => setStart(startF - 1)} aria-label="Beginn 1 Bild zurück">
                <Icon name="prev" size={18} />
              </button>
              <input
                type="range"
                min={0}
                max={Math.max(0, total - 3)}
                value={startF}
                onInput={(e) => setStart(Number((e.currentTarget as HTMLInputElement).value))}
              />
              <button type="button" className="icon-btn" onClick={() => setStart(startF + 1)} aria-label="Beginn 1 Bild vor">
                <Icon name="next" size={18} />
              </button>
              <span style={{ width: 52, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {formatDe(info.timestamps[startF] / timeScale, 2)} s
              </span>
            </div>

            <div className="trim-row end">
              <label>Ende</label>
              <button type="button" className="icon-btn" onClick={() => setEnd(endF - 1)} aria-label="Ende 1 Bild zurück">
                <Icon name="prev" size={18} />
              </button>
              <input
                type="range"
                min={Math.min(total - 1, 2)}
                max={Math.max(2, total - 1)}
                value={endF}
                onInput={(e) => setEnd(Number((e.currentTarget as HTMLInputElement).value))}
              />
              <button type="button" className="icon-btn" onClick={() => setEnd(endF + 1)} aria-label="Ende 1 Bild vor">
                <Icon name="next" size={18} />
              </button>
              <span style={{ width: 52, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {formatDe(info.timestamps[endF] / timeScale, 2)} s
              </span>
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="btn btn-sm" style={{ background: '#1e293b', color: '#fff', borderColor: 'transparent' }} onClick={togglePlay}>
              <Icon name={playing ? 'pause' : 'play'} size={16} />
              <span>{playing ? 'Pause' : 'Ausschnitt abspielen'}</span>
            </button>
            <span style={{ fontSize: 13.5, color: '#cbd5e1' }}>
              {clipFrames} Bilder · {formatDe(clipDurReal, 2)} s ({formatDe(realFps, 0)} B/s)
            </span>
          </div>
        </div>
      </section>

      <aside className="side-pane">
        <div className="side-scroll">
          <div>
            <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>1 · Ausschnitt wählen</h2>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14.5 }}>
              Schiebe <b>Beginn</b> kurz vor den Start und <b>Ende</b> kurz nach dem Ende der Bewegung.
            </p>
          </div>

          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 14px' }}>
            <div>
              <div className="section-title">Messdauer</div>
              <b style={{ fontSize: 19 }}>{formatDe(clipDurReal, 2)} s</b>
            </div>
            <div>
              <div className="section-title">Bilder</div>
              <b style={{ fontSize: 19 }}>{clipFrames}</b>
            </div>
            <div>
              <div className="section-title">Rate</div>
              <b style={{ fontSize: 19 }}>{formatDe(realFps, 0)} B/s</b>
            </div>
          </div>

          {info.maybeExportedSlowMo && (
            <div className="warn-box">
              <b>War das eine iPad-Zeitlupe?</b>
              <div style={{ margin: '4px 0 8px' }}>
                Videos aus „Fotos“ kommen oft als 30-B/s-Zeitlupe an:
              </div>
              <div className="chips">
                <button
                  type="button"
                  className={`chip${timeScale === 1 ? ' on' : ''}`}
                  onClick={() => (store.timeScale.value = 1)}
                >
                  Normal (30 B/s)
                </button>
                <button
                  type="button"
                  className={`chip${timeScale === 4 ? ' on' : ''}`}
                  onClick={() => (store.timeScale.value = 4)}
                >
                  Zeitlupe 120 B/s (4×)
                </button>
                <button
                  type="button"
                  className={`chip${timeScale === 8 ? ' on' : ''}`}
                  onClick={() => (store.timeScale.value = 8)}
                >
                  Zeitlupe 240 B/s (8×)
                </button>
              </div>
            </div>
          )}

          {info.warning && <div className="warn-box">{info.warning}</div>}

          {clipFrames > 240 && (
            <div className="info-box">
              Dein Ausschnitt ist lang ({clipFrames} Bilder). Trak wählt automatisch gleichmäßig 240 Bilder aus – noch besser ist ein kürzerer Ausschnitt.
            </div>
          )}
        </div>

        <div className="side-footer">
          <button
            type="button"
            className="btn btn-primary btn-lg btn-block"
            onClick={() => void store.confirmTrimAndExtract()}
          >
            <span>Weiter: Objekt verfolgen</span>
            <Icon name="arrowRight" size={20} />
          </button>
        </div>
      </aside>
    </div>
  );
}
