import { useRef } from 'preact/hooks';
import { isCameraSupported } from '../media';
import { store } from '../state/store';
import { Icon } from './Icons';

export function StartScreen() {
  const fileRef = useRef<HTMLInputElement>(null);
  const saved = store.savedSession.value;
  const oberstufe = store.oberstufe.value;
  const err = store.error.value;
  const canRecord = isCameraSupported();

  function onFilePicked(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    if (f) void store.openVideoFile(f, f.name, 'file');
    input.value = '';
  }

  return (
    <div className="start-screen">
      <div className="start-wrap">
        <header className="brand-bar">
          <div className="brand">
            <img src="./icon.svg" alt="" width={54} height={54} style={{ borderRadius: 14 }} />
            <div>
              <h1>Trak</h1>
              <p>Videoanalyse für Physik · Klasse 10</p>
            </div>
          </div>
          <button
            type="button"
            className={`oberstufe-pill${oberstufe ? ' on' : ''}`}
            aria-pressed={oberstufe}
            onClick={() => (store.oberstufe.value = !oberstufe)}
            title="Zusätzliche Oberstufen-Werkzeuge (Sinus-Fit, Energie, Impuls, eigene Formeln)"
          >
            <Icon name="gradCap" size={18} />
            <span>Oberstufe {oberstufe ? 'an' : 'aus'}</span>
          </button>
        </header>

        {err && (
          <div className="error-box" role="alert">
            <span>{err}</span>
            <button type="button" className="btn btn-sm" onClick={() => (store.error.value = null)}>
              OK
            </button>
          </div>
        )}

        <button
          type="button"
          className="hero-record"
          onClick={() => {
            if (canRecord) store.screen.value = 'record';
            else fileRef.current?.click();
          }}
        >
          <div className="hero-icon">
            <Icon name="camera" size={38} />
          </div>
          <div className="hero-text">
            <b>Video aufnehmen</b>
            <span>
              {canRecord
                ? 'Direkt hier im Browser filmen – ohne die App zu verlassen'
                : 'Kamera über Dateiauswahl starten oder Video wählen'}
            </span>
          </div>
        </button>

        <div className="start-secondary">
          <button type="button" className="action-card" onClick={() => fileRef.current?.click()}>
            <div className="ac-ic">
              <Icon name="folder" size={24} />
            </div>
            <div>
              <b>Video laden</b>
              <small>Aus Fotos oder Dateien (auch iPad-Zeitlupe)</small>
            </div>
          </button>

          {saved ? (
            <button type="button" className="action-card" onClick={() => void store.resumeSaved()}>
              <div className="ac-ic" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>
                <Icon name="chart" size={24} />
              </div>
              <div>
                <b>Letzte Messung fortsetzen</b>
                <small>
                  {saved.title} ·{' '}
                  {new Date(saved.savedAt).toLocaleString('de-DE', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </small>
              </div>
            </button>
          ) : (
            <div className="action-card" style={{ cursor: 'default' }}>
              <div className="ac-ic" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                <Icon name="sparkles" size={24} />
              </div>
              <div>
                <b>3 einfache Schritte</b>
                <small>1. Filmen → 2. Objekt antippen → 3. Diagramme</small>
              </div>
            </div>
          )}
        </div>

        <input
          ref={fileRef}
          className="sr-only"
          type="file"
          accept="video/*"
          aria-label="Video aus Fotos oder Dateien wählen"
          onChange={onFilePicked}
        />

        <section className="card demo-strip" aria-label="Beispiele zum Ausprobieren">
          <div className="demo-strip-head">
            <b>Direkt ausprobieren (Beispiel-Versuche)</b>
            <span>Kein Video nötig</span>
          </div>
          <div className="demo-grid">
            <button type="button" className="demo-btn" onClick={() => void store.openDemo('fall')}>
              <b>Freier Fall</b>
              <small>Fallender Tennisball (g ≈ 9,8 m/s²)</small>
            </button>
            <button type="button" className="demo-btn" onClick={() => void store.openDemo('rampe')}>
              <b>Schiefe Ebene</b>
              <small>Beschleunigter Wagen auf Rampe</small>
            </button>
            <button type="button" className="demo-btn" onClick={() => void store.openDemo('wurf')}>
              <b>Schräger Wurf</b>
              <small>2D-Wurfparabel (x-y & t-y)</small>
            </button>
          </div>
        </section>

        <footer className="start-foot">
          100 % lokal auf diesem iPad · Videos werden niemals hochgeladen · Funktioniert auch offline
        </footer>
      </div>
    </div>
  );
}
