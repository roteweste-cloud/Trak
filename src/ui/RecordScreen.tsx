import { useEffect, useRef, useState } from 'preact/hooks';
import {
  CameraError,
  CameraRecorder,
  openCamera,
  pickNextCameraTarget,
  startLiveFpsMonitor,
  stopCamera,
  type CameraFacing,
  type CameraQualityMode,
  type CameraSession,
} from '../media';
import { formatDe } from '../physics';
import { store } from '../state/store';
import { Icon } from './Icons';

type Phase = 'init' | 'live' | 'recording' | 'error';

const ERROR_MSG: Record<string, string> = {
  denied:
    'Die Kamera wurde blockiert. Tippe links in der Adressleiste auf das Schloss-/Kamera-Symbol (in Safari auf „aA“ → Website-Einstellungen) und erlaube die Kamera.',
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
  const stopMonitorRef = useRef<(() => void) | null>(null);

  const [phase, setPhase] = useState<Phase>('init');
  const [errMsg, setErrMsg] = useState<string>('');
  const [grid, setGrid] = useState(true);
  const [mode, setMode] = useState<CameraQualityMode>('maxfps');
  const [facing, setFacing] = useState<CameraFacing>('environment');
  const [camCount, setCamCount] = useState(1);
  const [camRes, setCamRes] = useState('');
  const [settingsFps, setSettingsFps] = useState(0);
  const [liveFps, setLiveFps] = useState(0);
  const [maxFps, setMaxFps] = useState(0);
  const [sec, setSec] = useState(0);

  function teardownStream(): void {
    stopMonitorRef.current?.();
    stopMonitorRef.current = null;
    stopCamera(sessionRef.current?.stream ?? null);
    sessionRef.current = null;
  }

  async function initCamera(opts?: {
    facing?: CameraFacing;
    deviceId?: string;
    strictFacing?: boolean;
    mode?: CameraQualityMode;
  }): Promise<void> {
    teardownStream();
    setPhase('init');
    setErrMsg('');
    setLiveFps(0);

    const nextMode = opts?.mode ?? mode;
    const nextFacing = opts?.facing ?? facing;

    try {
      const cam = await openCamera({
        facing: nextFacing,
        deviceId: opts?.deviceId,
        strictFacing: opts?.strictFacing,
        mode: nextMode,
      });
      sessionRef.current = cam;
      setFacing(cam.facing);
      setCamCount(Math.max(1, cam.devices.length));
      setCamRes(`${cam.width}×${cam.height}`);
      setSettingsFps(Math.round(cam.settingsFps));
      setMaxFps(Math.round(cam.maxFps));

      const v = videoRef.current;
      if (v) {
        v.srcObject = cam.stream;
        await v.play().catch(() => undefined);
        stopMonitorRef.current = startLiveFpsMonitor(v, (measured) => {
          setLiveFps(Math.round(measured));
        });
      }
      setPhase('live');
    } catch (e) {
      const k = e instanceof CameraError ? e.kind : 'unsupported';
      setErrMsg(ERROR_MSG[k] ?? ERROR_MSG.unsupported);
      setPhase('error');
    }
  }

  useEffect(() => {
    void initCamera({ facing: 'environment', mode: 'maxfps' });
    return () => teardownStream();
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const t0 = performance.now();
    const id = setInterval(() => {
      setSec((performance.now() - t0) / 1000);
    }, 100);
    return () => clearInterval(id);
  }, [phase]);

  function switchCamera(): void {
    if (phase !== 'live') return;
    const cur = sessionRef.current;
    if (!cur) return;
    const target = pickNextCameraTarget(cur);
    void initCamera({ ...target, mode });
  }

  function toggleQualityMode(): void {
    if (phase !== 'live') return;
    const nextMode: CameraQualityMode = mode === 'maxfps' ? 'hd' : 'maxfps';
    setMode(nextMode);
    const cur = sessionRef.current;
    void initCamera({
      deviceId: cur?.deviceId || undefined,
      facing: cur?.facing ?? facing,
      mode: nextMode,
    });
  }

  function startRec(): void {
    const s = sessionRef.current;
    if (!s) return;
    try {
      recRef.current = new CameraRecorder(s.stream, Math.max(liveFps, settingsFps, 30));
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
    teardownStream();
    const stamp = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    await store.openVideoFile(blob, `Aufnahme ${stamp}`, 'camera');
  }

  function close(): void {
    teardownStream();
    store.screen.value = 'start';
  }

  // Echt gemessene FPS bevorzugen; solange Messung anläuft, Track-Setting zeigen
  const shownFps = liveFps > 0 ? liveFps : settingsFps;
  const lowLightDrop = phase === 'live' && liveFps > 0 && liveFps < 22;
  const highFps = shownFps >= 50;
  // Auf iPad/iOS erlaubt Safari vor `enumerateDevices`-Labels manchmal nur 1 Eintrag,
  // daher den Umschalter auf Touch-Geräten immer anbieten; auf Desktop ab >= 2 Kameras (oder immer als Versuch)
  const showSwitch = camCount >= 2 || navigator.maxTouchPoints > 1;

  return (
    <div className="record-screen">
      <header className="record-top">
        <button type="button" className="icon-btn" onClick={close}>
          <Icon name="close" />
          <span>Abbrechen</span>
        </button>

        <div className="row" style={{ gap: 6 }}>
          <b style={{ fontSize: 15 }}>
            {facing === 'user' ? 'Frontkamera' : 'Hauptkamera'}
          </b>
          <button
            type="button"
            className={`icon-btn${mode === 'maxfps' ? ' on' : ''}`}
            style={{
              minHeight: 34,
              padding: '0 10px',
              background: mode === 'maxfps' ? 'rgba(56, 189, 248, 0.22)' : 'rgba(255,255,255,0.1)',
              color: mode === 'maxfps' ? '#7dd3fc' : '#e2e8f0',
              fontSize: 13,
            }}
            disabled={phase !== 'live'}
            onClick={toggleQualityMode}
            title="Max. FPS bevorzugt höchste Bildrate (auch 480p/720p); HD bevorzugt 720p"
          >
            <Icon name="zap" size={15} />
            <span>{mode === 'maxfps' ? 'Max. FPS' : 'HD'}</span>
          </button>
        </div>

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
        {phase === 'init' && <div className="rec-badge">Kamera wird optimiert …</div>}
        {(phase === 'live' || phase === 'recording') && (
          <div
            className="rec-badge"
            style={
              lowLightDrop
                ? { background: 'rgba(180, 83, 9, 0.92)' }
                : highFps
                  ? { background: 'rgba(5, 150, 105, 0.88)' }
                  : undefined
            }
          >
            {phase === 'recording' && <span className="rec-dot" />}
            {phase === 'recording' ? `${formatDe(sec, 1)} s` : 'Bereit'}
            {shownFps > 0 && ` · ${shownFps} B/s`}
            {camRes && ` · ${camRes}`}
            {maxFps > shownFps + 10 && liveFps > 0 && ` (Kamera bis ${maxFps})`}
          </div>
        )}
        {lowLightDrop && (
          <div className="rec-tip" style={{ background: 'rgba(180, 83, 9, 0.94)' }}>
            Wenig Licht drosselt die Kamera auf {liveFps} B/s – bitte heller beleuchten!
          </div>
        )}
        {phase === 'live' && !lowLightDrop && (
          <div className="rec-tip">
            Ruhig halten · Viel Licht = hohe Bildrate · Für 120 B/s am iPad: Zeitlupe aus „Fotos“ laden
          </div>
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
            style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', borderColor: 'transparent', minWidth: 96 }}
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

          {showSwitch ? (
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', borderColor: 'transparent', minWidth: 96 }}
              onClick={switchCamera}
              disabled={phase === 'recording'}
              aria-label="Kamera wechseln (Front / Hauptkamera)"
            >
              <Icon name="switchCam" size={18} /> Wechseln
            </button>
          ) : (
            <div style={{ width: 96, textAlign: 'center', fontSize: 13, color: '#cbd5e1' }}>
              {phase === 'recording' ? 'Stoppen' : 'Start'}
            </div>
          )}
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
            teardownStream();
            void store.openVideoFile(f, f.name, 'file');
          }
          (e.currentTarget as HTMLInputElement).value = '';
        }}
      />
    </div>
  );
}
