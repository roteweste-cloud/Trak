import { useEffect, useRef, useState } from 'preact/hooks';
import {
  CameraError,
  CameraRecorder,
  measurePreviewFps,
  openRearCamera,
  stopCamera,
  type CameraSession,
} from '../media';
import { formatDe } from '../physics';
import { store } from '../state/store';
import { Icon } from './Icons';

type Phase = 'init' | 'live' | 'recording' | 'error';

const ERROR_MSG: Record<string, string> = {
  denied:
    'Die Kamera wurde blockiert. Tippe in Safari links in der Adressleiste auf „aA“ → Website-Einstellungen → Kamera: Erlauben.',
  none: 'An diesem Gerät wurde keine Kamera gefunden.',
  insecure: 'Für die Kamera wird eine sichere https-Verbindung benötigt.',
  busy: 'Die Kamera wird gerade von einer anderen App genutzt.',
  unsupported: 'Direktaufnahme wird in diesem Browser nicht unterstützt. Du kannst ein Video aus „Fotos“ laden.',
};

export function RecordScreen() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef<CameraSession | null>(null);
  const recRef = useRef<CameraRecorder | null>(null);

  const [phase, setPhase] = useState<Phase>('init');
  const [errMsg, setErrMsg] = useState<string>('');
  const [grid, setGrid] = useState(true);
  const [fps, setFps] = useState(0);
  const [sec, setSec] = useState(0);

  async function initCamera(): Promise<void> {
    setPhase('init');
    setErrMsg('');
    try {
      const cam = await openRearCamera();
      sessionRef.current = cam;
      const v = videoRef.current!;
      v.srcObject = cam.stream;
      await v.play().catch(() => undefined);
      setPhase('live');
      setFps(Math.round(cam.settingsFps));
      void measurePreviewFps(v, 900).then((real) => {
        if (real > 5) setFps(Math.round(real));
      });
    } catch (e) {
      const k = e instanceof CameraError ? e.kind : 'unsupported';
      setErrMsg(ERROR_MSG[k] ?? ERROR_MSG.unsupported);
      setPhase('error');
    }
  }

  useEffect(() => {
    void initCamera();
    return () => {
      stopCamera(sessionRef.current?.stream ?? null);
    };
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const t0 = performance.now();
    const id = setInterval(() => {
      setSec((performance.now() - t0) / 1000);
    }, 100);
    return () => clearInterval(id);
  }, [phase]);

  function startRec(): void {
    const s = sessionRef.current;
    if (!s) return;
    try {
      recRef.current = new CameraRecorder(s.stream);
      setSec(0);
      setPhase('recording');
    } catch {
      setErrMsg('Die Aufnahme konnte nicht gestartet werden. Bitte wähle stattdessen ein Video aus „Fotos“.');
      setPhase('error');
    }
  }

  async function stopRec(): Promise<void> {
    const rec = recRef.current;
    if (!rec) return;
    const blob = await rec.stop();
    stopCamera(sessionRef.current?.stream ?? null);
    sessionRef.current = null;
    const stamp = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    await store.openVideoFile(blob, `Aufnahme ${stamp}`, 'camera');
  }

  function close(): void {
    stopCamera(sessionRef.current?.stream ?? null);
    store.screen.value = 'start';
  }

  return (
    <div className="record-screen">
      <header className="record-top">
        <button type="button" className="icon-btn" onClick={close}>
          <Icon name="close" />
          <span>Abbrechen</span>
        </button>
        <b>Video aufnehmen</b>
        <button
          type="button"
          className={`icon-btn${grid ? ' on' : ''}`}
          onClick={() => setGrid(!grid)}
          aria-pressed={grid}
        >
          <Icon name="grid" />
          <span>Raster</span>
        </button>
      </header>

      <div className="record-stage">
        {phase !== 'error' && <video ref={videoRef} autoPlay muted playsInline />}
        {grid && (phase === 'live' || phase === 'recording') && (
          <svg className="rec-grid" viewBox="0 0 30 20" preserveAspectRatio="none" aria-hidden="true">
            <path d="M10 0V20M20 0V20M0 6.67H30M0 13.33H30" />
          </svg>
        )}
        {phase === 'init' && <div className="rec-badge">Kamera wird gestartet …</div>}
        {(phase === 'live' || phase === 'recording') && (
          <div className="rec-badge">
            {phase === 'recording' && <span className="rec-dot" />}
            {phase === 'recording' ? `${formatDe(sec, 1)} s` : 'Bereit'}
            {fps > 0 && ` · ${fps} B/s`}
          </div>
        )}
        {phase === 'live' && (
          <div className="rec-tip">iPad ruhig anlehnen · Meterstab ins Bild · kurz filmen (2–6 s)</div>
        )}
        {phase === 'recording' && sec > 10 && (
          <div className="rec-tip" style={{ background: 'rgba(217,119,6,0.9)' }}>
            Tipp: Kurze Clips (2–6 s) werden besonders schnell ausgewertet!
          </div>
        )}
        {phase === 'error' && (
          <div className="rec-error">
            <Icon name="warn" size={44} />
            <p>{errMsg}</p>
            <div className="row-wrap" style={{ justifyContent: 'center' }}>
              <button type="button" className="btn btn-primary" onClick={() => void initCamera()}>
                Noch einmal versuchen
              </button>
              <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                <Icon name="folder" size={18} /> Video aus Fotos laden
              </button>
            </div>
          </div>
        )}
      </div>

      {(phase === 'live' || phase === 'recording') && (
        <div className="rec-controls">
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', borderColor: 'transparent' }}
            onClick={() => fileRef.current?.click()}
            disabled={phase === 'recording'}
          >
            <Icon name="folder" size={18} /> Fotos
          </button>

          <button
            type="button"
            className={`shutter${phase === 'recording' ? ' recording' : ''}`}
            aria-label={phase === 'recording' ? 'Aufnahme beenden' : 'Aufnahme starten'}
            onClick={() => (phase === 'recording' ? void stopRec() : startRec())}
          >
            <span />
          </button>

          <div style={{ width: 84, textAlign: 'center', fontSize: 13, color: '#cbd5e1' }}>
            {phase === 'recording' ? 'Tippen zum Stoppen' : 'Start'}
          </div>
        </div>
      )}

      <input
        ref={fileRef}
        className="sr-only"
        type="file"
        accept="video/*"
        onChange={(e) => {
          const f = (e.currentTarget as HTMLInputElement).files?.[0];
          if (f) {
            stopCamera(sessionRef.current?.stream ?? null);
            void store.openVideoFile(f, f.name, 'file');
          }
          (e.currentTarget as HTMLInputElement).value = '';
        }}
      />
    </div>
  );
}
