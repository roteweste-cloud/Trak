import { useEffect, useRef, useState } from 'preact/hooks';
import { project } from '../state/project';
import { CameraFail, openCamera, measureLiveFps, Recording, stopStream, type CameraInfo } from '../media/camera';
import { Icon } from './Icons';

type Phase = 'init' | 'live' | 'recording' | 'review' | 'error';

const ERRORS: Record<string, string> = {
  denied: 'Die Kamera ist nicht erlaubt. Tippe in der Adressleiste auf das Kamera-Symbol (oder in den Einstellungen unter Safari › Kamera) und erlaube sie für diese Seite.',
  none: 'Ich finde keine Kamera an diesem Gerät.',
  insecure: 'Die Kamera geht nur über eine sichere Verbindung (https). Öffne die Seite über die https-Adresse deiner Lehrkraft.',
  unsupported: 'Dieser Browser kann nicht direkt aufnehmen. Nimm das Video mit der Kamera-App auf und wähle es dann hier aus.',
  busy: 'Die Kamera wird gerade von einer anderen App benutzt. Schließe die andere App und versuche es noch einmal.',
};

export function Record() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const reviewRef = useRef<HTMLVideoElement>(null);
  const infoRef = useRef<CameraInfo | null>(null);
  const recRef = useRef<Recording | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>('init');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<CameraInfo | null>(null);
  const [liveFps, setLiveFps] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [grid, setGrid] = useState(true);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function start(): Promise<void> {
    setPhase('init');
    setError(null);
    try {
      const cam = await openCamera(240);
      infoRef.current = cam;
      setInfo(cam);
      const v = videoRef.current!;
      v.srcObject = cam.stream;
      await v.play().catch(() => undefined);
      setPhase('live');
      void measureLiveFps(v).then((f) => setLiveFps(f));
    } catch (err) {
      const kind = err instanceof CameraFail ? err.kind : 'unsupported';
      setError(ERRORS[kind] ?? ERRORS.unsupported);
      setPhase('error');
    }
  }

  useEffect(() => {
    void start();
    return () => {
      stopStream(infoRef.current?.stream ?? null);
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const t0 = performance.now();
    const id = setInterval(() => setSeconds((performance.now() - t0) / 1000), 200);
    return () => clearInterval(id);
  }, [phase]);

  function beginRecording(): void {
    const cam = infoRef.current;
    if (!cam) return;
    try {
      recRef.current = new Recording(cam.stream);
      setSeconds(0);
      setPhase('recording');
    } catch {
      setError('Die Aufnahme konnte nicht starten. Nimm das Video bitte mit der Kamera-App auf und wähle es hier aus.');
      setPhase('error');
    }
  }

  async function endRecording(): Promise<void> {
    const rec = recRef.current;
    if (!rec) return;
    const b = await rec.stop();
    stopStream(infoRef.current?.stream ?? null);
    setBlob(b);
    setBlobUrl(URL.createObjectURL(b));
    setPhase('review');
  }

  async function useIt(): Promise<void> {
    if (!blob) return;
    setBusy(true);
    setFailed(null);
    const ok = await project.useRecording(blob);
    setBusy(false);
    if (!ok) setFailed(project.error.value);
  }

  function again(): void {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    setBlob(null);
    setBlobUrl(null);
    void start();
  }

  const maxFps = info?.maxFps ?? 0;
  const fpsText = liveFps > 0 ? Math.round(liveFps) : info?.settingsFps ? Math.round(info.settingsFps) : 0;
  const fast = fpsText >= 100;

  return (
    <div className="record">
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={() => { stopStream(infoRef.current?.stream ?? null); project.screen.value = 'start'; }} aria-label="Zurück">
          <Icon name="home" />
          <span className="lbl">Start</span>
        </button>
        <b className="topbar-title">Video aufnehmen</b>
        <button type="button" className={`icon-btn${grid ? ' on' : ''}`} onClick={() => setGrid(!grid)} aria-pressed={grid} aria-label="Raster">
          <Icon name="grid" />
          <span className="lbl">Raster</span>
        </button>
      </header>

      <div className="record-body">
        <div className="viewfinder">
          <video ref={videoRef} className={phase === 'review' ? 'hidden' : ''} autoplay muted playsinline />
          {phase === 'review' && blobUrl && <video ref={reviewRef} src={blobUrl} controls playsinline muted loop autoplay />}
          {grid && phase !== 'review' && phase !== 'error' && (
            <svg className="grid-overlay" viewBox="0 0 30 20" preserveAspectRatio="none" aria-hidden="true">
              <path d="M10 0V20M20 0V20M0 6.67H30M0 13.33H30" />
            </svg>
          )}
          {phase === 'init' && <div className="vf-msg">Kamera wird gestartet …</div>}
          {phase === 'error' && (
            <div className="vf-msg err">
              <Icon name="warn" size={40} />
              <p>{error}</p>
              <button type="button" className="btn btn-primary" onClick={() => void start()}>
                Noch einmal versuchen
              </button>
            </div>
          )}
          {(phase === 'live' || phase === 'recording') && (
            <div className={`fps-badge${fast ? ' fast' : ''}`}>
              {phase === 'recording' && <span className="rec-dot" />}
              {phase === 'recording' ? `${seconds.toFixed(1).replace('.', ',')} s · ` : ''}
              {fpsText ? `${fpsText} Bilder pro Sekunde` : 'Bildrate wird gemessen …'}
            </div>
          )}
        </div>

        <aside className="record-side">
          {phase === 'review' ? (
            <>
              <h2>Aufnahme ansehen</h2>
              <p className="lead">Ist das Objekt die ganze Zeit zu sehen und scharf? Dann benutze die Aufnahme.</p>
              {failed && <div className="error-box">{failed}</div>}
              <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void useIt()}>
                {busy ? 'Wird geöffnet …' : 'Aufnahme benutzen'}
              </button>
              <button type="button" className="btn btn-block" onClick={again}>
                Neu aufnehmen
              </button>
            </>
          ) : (
            <>
              <h2>So gelingt das Video</h2>
              <ul className="tips">
                <li><b>Ruhig halten.</b> Gerät abstützen oder aufstellen. Die Kamera darf sich nicht bewegen.</li>
                <li><b>Von der Seite filmen,</b> gerade auf die Bewegung.</li>
                <li><b>Maßstab ins Bild:</b> z. B. einen Meterstab in die Ebene der Bewegung legen.</li>
                <li><b>Viel Licht</b> macht scharfe Bilder bei schnellen Bewegungen.</li>
              </ul>

              {(phase === 'error' || info) && (
                <div className={`card fps-card${fast ? ' good' : ''}`}>
                  <b>
                    {phase === 'error'
                      ? 'Du kannst auch mit der Kamera-App aufnehmen.'
                      : fast
                        ? 'Dieses Gerät filmt hier schnell.'
                        : 'Hier filmt dieses Gerät nicht schneller als ' + (fpsText || '30') + ' Bilder pro Sekunde.'}
                  </b>
                  {(!fast || phase === 'error') && (
                    <>
                      <p>
                        Für schnelle Bewegungen (Wurf, Fall, Stoß) sind <b>120 Bilder pro Sekunde</b> viel genauer. Auf dem iPad geht das ohne App-Installation mit der <b>Kamera-App</b>:
                      </p>
                      <ol>
                        <li><b>Kamera-App</b> öffnen und <b>Zeitlupe</b> wählen</li>
                        <li><b>1 Sekunde vor dem Versuch starten</b> und <b>1 Sekunde danach</b> weiterfilmen (sonst filmt das iPad am Rand nur 30 B/s)</li>
                        <li>Hier zurück und <b>Zeitlupe wählen</b> tippen</li>
                      </ol>
                      <small>
                        Tipp ohne Rand-Rampe: In Fotos auf <b>Teilen › In Dateien sichern</b> (Unbearbeitetes Original) und hier über <b>Datei auswählen</b> laden – dann erkennt Trak 120 B/s automatisch.
                      </small>
                      <button type="button" className="btn btn-primary btn-block" onClick={() => fileInput.current?.click()}>
                        <Icon name="folder" /> Zeitlupe wählen
                      </button>
                      <input
                        ref={fileInput}
                        className="sr-only"
                        type="file"
                        accept="video/*"
                        onChange={(e) => {
                          const f = (e.currentTarget as HTMLInputElement).files?.[0];
                          if (f) void project.openFile(f, f.name, 'file');
                          (e.currentTarget as HTMLInputElement).value = '';
                        }}
                      />
                    </>
                  )}
                  {maxFps > 0 && <small>Das Gerät meldet höchstens {Math.round(maxFps)} Bilder pro Sekunde.</small>}
                </div>
              )}
            </>
          )}
        </aside>
      </div>

      {(phase === 'live' || phase === 'recording') && (
        <div className="record-bar">
          {phase === 'live' ? (
            <button type="button" className="rec-btn" onClick={beginRecording} aria-label="Aufnahme starten">
              <span />
            </button>
          ) : (
            <button type="button" className="rec-btn on" onClick={() => void endRecording()} aria-label="Aufnahme beenden">
              <span />
            </button>
          )}
          <div className="rec-label">{phase === 'live' ? 'Tippen zum Aufnehmen' : 'Tippen zum Beenden'}</div>
        </div>
      )}
    </div>
  );
}
