import { useEffect, useRef, useState } from 'preact/hooks';
import { project } from '../state/project';
import { probeCameraRealFps, pickMimeType, CameraFail } from '../media/camera';
import { WebCodecsSource } from '../media/webcodecs-source';
import { Icon } from './Icons';
import { call, isNative, type NativeCapabilities } from '../native/bridge';

interface Row {
  label: string;
  value: string;
  ok: boolean | null;
}

export function DeviceCheck() {
  const [rows, setRows] = useState<Row[]>([]);
  const [cam, setCam] = useState<{ state: 'idle' | 'busy' | 'done' | 'fail'; text: string }>({ state: 'idle', text: '' });
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const v = document.createElement('video') as HTMLVideoElement & { requestVideoFrameCallback?: unknown };
    const mime = pickMimeType();
    setRows([
      { label: 'Sichere Verbindung (für die Kamera nötig)', value: window.isSecureContext ? 'ja' : 'nein', ok: window.isSecureContext },
      { label: 'Kamera im Browser', value: typeof navigator.mediaDevices !== 'undefined' && 'getUserMedia' in navigator.mediaDevices ? 'ja' : 'nein', ok: typeof navigator.mediaDevices !== 'undefined' && 'getUserMedia' in navigator.mediaDevices },
      { label: 'Aufnehmen im Browser', value: typeof MediaRecorder !== 'undefined' ? (mime ?? 'ja') : 'nein', ok: typeof MediaRecorder !== 'undefined' },
      { label: 'Bildgenaues Springen (requestVideoFrameCallback)', value: 'requestVideoFrameCallback' in v ? 'ja' : 'nein (Zeiten können ungenau sein)', ok: 'requestVideoFrameCallback' in v },
      {
        label: 'Schneller Video-Decoder (WebCodecs)',
        value: WebCodecsSource.isSupported()
          ? 'ja (Hardware-Dekodierung aktiv)'
          : 'nein (Safari 15 – Trak nutzt Zeitlupen-Spezialmodus)',
        ok: WebCodecsSource.isSupported() ? true : null,
      },
      { label: 'Speichern auf dem Gerät (IndexedDB)', value: 'indexedDB' in window ? 'ja' : 'nein', ok: 'indexedDB' in window },
      { label: 'Rechenkerne', value: String(navigator.hardwareConcurrency ?? '?'), ok: null },
      { label: 'Arbeitsspeicher', value: nav.deviceMemory ? `${nav.deviceMemory} GB` : 'unbekannt (Safari verrät das nicht)', ok: null },
      { label: 'Bildschirm', value: `${window.innerWidth} × ${window.innerHeight} (Faktor ${window.devicePixelRatio})`, ok: null },
      { label: 'Browser', value: navigator.userAgent.replace(/\s*\(.*?\)\s*/, ' ').slice(0, 90), ok: null },
    ]);
    if (isNative()) {
      void call<NativeCapabilities>('capabilities')
        .then((c) => {
          const best = c.bestMode ? `${c.bestMode.width} × ${c.bestMode.height} mit ${c.bestMode.fps} Bildern pro Sekunde` : '–';
          const fps = Array.from(new Set((c.modes ?? []).map((m) => m.fps))).sort((a, b) => a - b).join(', ');
          setRows((r) => [
            { label: 'Kamera der App', value: c.camera ? `höchstens ${c.maxFps} Bilder pro Sekunde` : 'keine Kamera', ok: !!c.camera },
            { label: 'Beste Einstellung', value: best, ok: (c.maxFps ?? 0) >= 100 ? true : null },
            { label: 'Mögliche Bildraten', value: fps || '–', ok: null },
            ...r,
          ]);
        })
        .catch(() => undefined);
    }
  }, []);

  async function testCamera(): Promise<void> {
    setCam({ state: 'busy', text: 'Kamera wird getestet (720p & 480p inkl. Kurzaufnahme) …' });
    try {
      const results = await probeCameraRealFps(videoRef.current!, 240);
      const lines = results.map(
        (r) =>
          `${r.width} × ${r.height}: gemeldet max. ${r.maxFps ? Math.round(r.maxFps) : '?'} · eingestellt ${r.settingsFps ? Math.round(r.settingsFps) : '?'} · Vorschau ${r.previewFps ? Math.round(r.previewFps) : '?'} · echte Aufnahme ${r.recordedFps ? Math.round(r.recordedFps) : '?'} B/s`,
      );
      setCam({ state: 'done', text: lines.join('  |  ') });
    } catch (err) {
      setCam({ state: 'fail', text: err instanceof CameraFail ? `Kamera nicht nutzbar (${err.kind}).` : 'Kamera nicht nutzbar.' });
    }
  }

  return (
    <div className="check">
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={() => (project.screen.value = 'start')} aria-label="Zurück">
          <Icon name="home" />
          <span className="lbl">Start</span>
        </button>
        <b className="topbar-title">Geräte-Check</b>
        <span />
      </header>
      <main className="check-body">
        <p className="lead">
          Hier siehst du, was dieses Gerät kann. Am wichtigsten ist die Bildrate der Kamera: Je mehr Bilder pro Sekunde, desto genauer die Messung schneller Bewegungen.
        </p>
        <div className="card" hidden={isNative()}>
          <button type="button" className="btn btn-primary" disabled={cam.state === 'busy'} onClick={() => void testCamera()}>
            <Icon name="camera" /> Kamera testen
          </button>
          {cam.text && <p className={cam.state === 'fail' ? 'bad' : ''}>{cam.text}</p>}
          <video ref={videoRef} className="hidden" muted playsinline />
          <small>
            Browser-Kameras sind oft auf 30 oder 60 Bilder pro Sekunde begrenzt. Die Zeitlupe der Kamera-App (120 oder 240) bekommst du über „Video wählen“.
          </small>
        </div>
        <table className="check-table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <th>{r.label}</th>
                <td className={r.ok === null ? '' : r.ok ? 'good' : 'bad'}>{r.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </main>
    </div>
  );
}
