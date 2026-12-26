import { useRef, useState } from 'preact/hooks';
import { project } from '../state/project';
import { recorderSupported } from '../media';
import { isNative } from '../native/bridge';
import { Icon } from './Icons';

export function Start() {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const loading = project.loading.value;
  const error = project.error.value;
  const saved = project.savedMeasurement.value;
  const native = isNative();
  const canRecord = native || recorderSupported();
  const isIpadWeb =
    !native &&
    (/iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  function onDrop(e: DragEvent): void {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) void project.openFile(file, file.name, 'file');
  }

  return (
    <div
      className={`start${dragging ? ' drop-active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <header className="start-head">
        <div className="logo" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="52" height="52">
            <rect width="64" height="64" rx="14" fill="#0f2a43" />
            <path d="M10 48 Q32 4 54 48" fill="none" stroke="#5cc8ff" stroke-width="3" stroke-dasharray="2 6" stroke-linecap="round" />
            <circle cx="32" cy="22" r="8" fill="#ffb020" />
          </svg>
        </div>
        <div>
          <h1>Trak</h1>
          <p>Bewegungen im Video messen</p>
        </div>
      </header>

      <main className="start-main">
        <button type="button" className="tile tile-record" onClick={() => (native ? void project.nativeGet('record') : (project.screen.value = 'record'))}>
          <span className="tile-icon">
            <Icon name="record" size={56} />
          </span>
          <span className="tile-title">Video aufnehmen</span>
          <span className="tile-sub">
            {native
              ? 'Mit der Kamera des iPads, bis zu 240 Bilder pro Sekunde'
              : isIpadWeb
                ? 'Direkt im Browser (für langsame Bewegungen, max. 30/60 B/s)'
                : canRecord
                  ? 'Mit der Kamera dieses Geräts, so schnell wie das Gerät es kann'
                  : 'Zeitlupe mit der Kamera-App aufnehmen und hier wählen'}
          </span>
        </button>

        <button type="button" className="tile tile-open" onClick={() => (native ? void project.nativeGet('pickVideo') : input.current?.click())}>
          <span className="tile-icon">
            <Icon name="folder" size={56} />
          </span>
          <span className="tile-title">Video wählen</span>
          <span className="tile-sub">
            {isIpadWeb
              ? 'Empfohlen für 120 B/s: Zeitlupe aus Fotos oder Dateien (oder hierher ziehen)'
              : 'Aus Fotos, z. B. eine Zeitlupe (volle Bildrate)'}
          </span>
        </button>
        <input
          ref={input}
          className="sr-only"
          type="file"
          accept="video/*"
          aria-label="Videodatei wählen"
          onChange={(e) => {
            const file = (e.currentTarget as HTMLInputElement).files?.[0];
            if (file) void project.openFile(file, file.name, 'file');
            (e.currentTarget as HTMLInputElement).value = '';
          }}
        />
      </main>

      {loading && (
        <div className="card progress-card" role="status">
          <div className="progress-label">
            <span>{loading.label}</span>
            <span>{Math.round(loading.fraction * 100)} %</span>
          </div>
          <div className="progress">
            <i style={{ width: `${Math.round(loading.fraction * 100)}%` }} />
          </div>
        </div>
      )}

      {error && (
        <div className="error-box" role="alert">
          {error}
          <button type="button" className="btn btn-small" onClick={() => (project.error.value = null)}>
            Verstanden
          </button>
        </div>
      )}

      <section className="start-more" aria-label="Weiteres">
        {saved && (
          <button type="button" className="row-btn" onClick={() => void project.openSaved(saved)}>
            <Icon name="chart" />
            <span>
              <b>Letzte Messung fortsetzen</b>
              <small>
                {saved.videoName} · {new Date(saved.savedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}
              </small>
            </span>
          </button>
        )}
        {native && (
          <button type="button" className="row-btn" onClick={() => void project.nativeGet('pickFile')}>
            <Icon name="folder" />
            <span>
              <b>Aus Dateien wählen</b>
              <small>Video aus der Dateien-App oder von iCloud</small>
            </span>
          </button>
        )}
        <div className="row-btn static">
          <Icon name="play" />
          <span>
            <b>Beispiel ausprobieren</b>
            <small>Kein Video zur Hand? Hier ist eins.</small>
          </span>
          <button type="button" className="btn btn-small" onClick={() => void project.openDemo('wurf')}>
            Ball werfen
          </button>
          <button type="button" className="btn btn-small" onClick={() => void project.openDemo('wagen')}>
            Wagen bremst
          </button>
        </div>
        <button type="button" className="row-btn" onClick={() => (project.screen.value = 'check')}>
          <Icon name="info" />
          <span>
            <b>Geräte-Check</b>
            <small>Wie schnell filmt dieses Gerät?</small>
          </span>
        </button>
      </section>
      <footer className="start-foot">Deine Videos bleiben auf diesem Gerät. Es wird nichts hochgeladen.</footer>
    </div>
  );
}
