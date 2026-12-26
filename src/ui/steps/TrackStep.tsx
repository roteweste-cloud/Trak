/**
 * Schritt 2 – Objekt verfolgen („Magie zuerst“):
 * - Zeigt automatisch gefundene bewegte Objekte als pulsierenden Ring
 * - 1 Tipp aufs Objekt (oder Rahmen ziehen) -> sofortiges Multi-Cue-Tracking im Web Worker
 * - Stroboskop-Spur, Filmstreifen-Scrubber (0 ms Latenz), Finger-Lupe zum Korrigieren
 */
import type { Rect, Vec2 } from '../../core/types';
import { formatDe } from '../../physics';
import { store } from '../../state/store';
import { Icon } from '../Icons';
import { openKeypad } from '../components/Keypad';
import { drawPointDot, VideoStage, type StageHandle, type StageTransform } from '../components/VideoStage';

export function TrackStep() {
  const clip = store.clip.value;
  const frame = store.frame.value;
  const tracks = store.tracks.value;
  const activeId = store.activeTrackId.value;
  const proposals = store.proposals.value;
  const progress = store.trackingProgress.value;
  const manual = store.manualMode.value;
  const strobe = store.strobe.value;
  const playing = store.playing.value;
  const oberstufe = store.oberstufe.value;

  if (!clip) return null;

  const activeTrack = tracks.find((t) => t.id === activeId) ?? null;
  const activePoint = activeTrack?.points[frame] ?? null;
  const uncertainCount = activeTrack
    ? activeTrack.points.filter((p) => p && (p.status === 'uncertain' || p.status === 'predicted')).length
    : 0;

  // Aktiver Punkt im aktuellen Bild ist direkt mit der Finger-Lupe verschiebbar!
  const handles: StageHandle[] = [];
  if (!progress && !manual && activeTrack && activePoint && activePoint.status !== 'lost') {
    handles.push({
      id: 'pt',
      pos: { x: activePoint.x, y: activePoint.y },
      color: activePoint.status === 'uncertain' ? '#f59e0b' : activeTrack.color,
    });
  }

  function drawOverlay(ctx: CanvasRenderingContext2D, t: StageTransform): void {
    // 1. Auto-Objektvorschläge (wenn noch kein Track existiert)
    if (tracks.length === 0 && !progress) {
      for (const prop of proposals) {
        const c = t.toScreen(prop.center);
        const r = Math.max(22, (Math.max(prop.box.width, prop.box.height) * t.scale) * 0.58);
        ctx.save();
        ctx.strokeStyle = '#ffd23f';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255, 210, 63, 0.35)';
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r + 5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
        const lbl = 'Antippen zum Verfolgen';
        ctx.font = '700 13px -apple-system, system-ui, sans-serif';
        const tw = ctx.measureText(lbl).width + 18;
        const bx = Math.max(8, Math.min(t.width - tw - 8, c.x - tw * 0.5));
        const by = Math.max(44, c.y - r - 36);
        ctx.fillRect(bx, by, tw, 26);
        ctx.fillStyle = '#ffd23f';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, bx + tw * 0.5, by + 17);
        ctx.restore();
      }
    }

    // 2. Stroboskop-Spuren aller Tracks
    for (const tr of tracks) {
      const pts: { f: number; p: NonNullable<typeof tr.points[number]> }[] = [];
      for (let f = 0; f < tr.points.length; f++) {
        const p = tr.points[f];
        if (p && p.status !== 'lost') pts.push({ f, p });
      }
      if (pts.length > 1) {
        ctx.save();
        ctx.strokeStyle = tr.color + 'aa';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        pts.forEach(({ p }, idx) => {
          const s = t.toScreen(p);
          if (idx === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.stroke();
        ctx.restore();
      }

      const step = Math.max(1, Math.ceil(pts.length / 80));
      pts.forEach(({ f, p }, idx) => {
        const cur = f === frame;
        if (!strobe && !cur) return;
        if (!cur && idx % step !== 0 && p.status !== 'uncertain' && p.status !== 'predicted') return;
        const s = t.toScreen(p);
        drawPointDot(ctx, s, tr.color, p.status, cur ? 7.5 : 4.2, cur);
      });
    }
  }

  function onTapStage(vidPos: Vec2): void {
    if (progress) return;
    if (manual) {
      store.setPointManual(frame, vidPos, true);
      return;
    }

    // Prüfen, ob direkt auf einen Auto-Vorschlag getippt wurde
    if (tracks.length === 0) {
      for (const prop of proposals) {
        const r = Math.max(prop.box.width, prop.box.height) * 0.85 + 24;
        if (Math.hypot(vidPos.x - prop.center.x, vidPos.y - prop.center.y) <= r) {
          void store.trackFromTarget({ box: prop.box }, prop.frame);
          return;
        }
      }
    }

    void store.trackFromTarget({ tap: vidPos }, frame);
  }

  function onBoxDrag(box: Rect): void {
    if (progress || manual) return;
    void store.trackFromTarget({ box }, frame);
  }

  const hint = progress
    ? `Objekt wird verfolgt (${progress.done}/${progress.total}) …`
    : manual
      ? 'Tippe in jedem Bild auf das Objekt (mit Finger-Lupe)'
      : tracks.length === 0
        ? proposals.length > 0
          ? 'Tippe auf das gelb markierte Objekt – oder ziehe selbst einen Rahmen'
          : 'Tippe auf das Objekt oder ziehe einen Rahmen darum'
        : 'Punkt falsch? Ziehe ihn einfach mit der Finger-Lupe zurecht';

  return (
    <div className="work-body">
      <section className="stage-pane">
        <VideoStage
          handles={handles}
          drawOverlay={drawOverlay}
          onTap={onTapStage}
          onBoxDrag={onBoxDrag}
          allowBoxDrag={!manual && !progress}
          loupeOnTouch={manual}
          onHandleDown={() => store.checkpoint()}
          onHandleMove={(_id, pos) => {
            if (activeTrack) store.movePointLive(activeTrack.id, frame, pos);
          }}
          hint={hint}
        />

        <div className="scrubber-bar">
          <button type="button" className="icon-btn" onClick={() => store.togglePlay()} aria-label={playing ? 'Pause' : 'Abspielen'}>
            <Icon name={playing ? 'pause' : 'play'} size={20} />
          </button>
          <button type="button" className="icon-btn" onClick={() => store.stepFrame(-1)} aria-label="1 Bild zurück">
            <Icon name="prev" size={20} />
          </button>
          <div className="scrubber-track">
            <input
              type="range"
              min={0}
              max={Math.max(0, clip.count - 1)}
              value={frame}
              onInput={(e) => store.setFrame(Number((e.currentTarget as HTMLInputElement).value))}
            />
            <div className="scrubber-meta">
              <span>
                Bild {frame + 1} / {clip.count}
              </span>
              <span>t = {formatDe(clip.timesSec[frame] ?? 0, 2)} s</span>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={() => store.stepFrame(1)} aria-label="1 Bild vor">
            <Icon name="next" size={20} />
          </button>
        </div>
      </section>

      <aside className="side-pane">
        <div className="side-scroll">
          <div>
            <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>2 · Objekt verfolgen</h2>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14.5 }}>
              {tracks.length === 0
                ? 'Tippe im Video auf dein Versuchsobjekt. Trak verfolgt es automatisch durch alle Bilder.'
                : 'Super! Prüfe kurz die Spur. Orange Punkte kannst du einfach an die richtige Stelle ziehen.'}
            </p>
          </div>

          {progress && (
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>Verfolge Objekt …</b>
                <span>{Math.round((progress.done / Math.max(1, progress.total)) * 100)} %</span>
              </div>
              <div className="progress-bar">
                <i style={{ width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` }} />
              </div>
              <button type="button" className="btn btn-sm" onClick={() => store.cancelTracking()}>
                <Icon name="stop" size={16} /> Anhalten
              </button>
            </div>
          )}

          {!progress && tracks.length === 0 && proposals.length > 0 && (
            <button
              type="button"
              className="btn btn-accent btn-lg btn-block"
              onClick={() => void store.trackFromTarget({ box: proposals[0].box }, proposals[0].frame)}
            >
              <Icon name="target" size={20} />
              <span>Erkanntes Objekt verfolgen</span>
            </button>
          )}

          {!progress && (
            <div className="row-wrap">
              <button
                type="button"
                className={`btn btn-sm${manual ? ' on' : ''}`}
                onClick={() => (store.manualMode.value = !manual)}
              >
                <Icon name="hand" size={16} /> Von Hand setzen
              </button>
              <button
                type="button"
                className={`btn btn-sm${strobe ? ' on' : ''}`}
                onClick={() => (store.strobe.value = !strobe)}
              >
                <Icon name="sparkles" size={16} /> Stroboskop
              </button>
              {tracks.length > 0 && tracks.length < 2 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    store.activeTrackId.value = null;
                    store.manualMode.value = false;
                    store.notify('Tippe jetzt im Video auf das 2. Objekt.');
                  }}
                >
                  <Icon name="plus" size={16} /> 2. Objekt
                </button>
              )}
            </div>
          )}

          {!progress && uncertainCount > 0 && (
            <div className="warn-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span>
                <b>{uncertainCount} unsichere Punkte</b> (orange) gefunden.
              </span>
              <button type="button" className="btn btn-sm" onClick={() => store.jumpToNextUncertain()}>
                Zum nächsten orangen Punkt
              </button>
            </div>
          )}

          {!progress && activeTrack && activePoint && (
            <button
              type="button"
              className="btn btn-sm btn-block"
              onClick={() => void store.retrackForwardFrom(frame)}
            >
              <Icon name="refresh" size={16} /> Ab Bild {frame + 1} neu verfolgen
            </button>
          )}

          {tracks.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-title">Verfolgte Objekte</div>
              {tracks.map((tr) => {
                const nPts = tr.points.filter((p) => p && p.status !== 'lost').length;
                return (
                  <div
                    key={tr.id}
                    className={`track-item${tr.id === activeId ? ' active' : ''}`}
                    onClick={() => (store.activeTrackId.value = tr.id)}
                  >
                    <span className="dot" style={{ background: tr.color }} />
                    <div className="grow">
                      <b style={{ display: 'block', fontSize: 15 }}>{tr.name}</b>
                      <small style={{ color: 'var(--muted)' }}>{nPts} Messpunkte</small>
                    </div>
                    {oberstufe && (
                      <button
                        type="button"
                        className="chip"
                        onClick={(e) => {
                          e.stopPropagation();
                          openKeypad({
                            title: `Masse von ${tr.name}`,
                            initial: formatDe(tr.massKg, 2),
                            unit: 'kg',
                            presets: [
                              { label: '50 g', value: '0,05' },
                              { label: '100 g', value: '0,1' },
                              { label: '500 g', value: '0,5' },
                              { label: '1 kg', value: '1' },
                            ],
                            onCommit: (val) => {
                              const num = Number(val.replace(',', '.'));
                              if (num > 0) store.updateTrackMeta(tr.id, { massKg: num });
                            },
                          });
                        }}
                      >
                        {formatDe(tr.massKg, 2)} kg
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`${tr.name} löschen`}
                      onClick={(e) => {
                        e.stopPropagation();
                        store.removeTrack(tr.id);
                      }}
                    >
                      <Icon name="trash" size={18} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="side-footer">
          <button
            type="button"
            className="btn btn-primary btn-lg btn-block"
            disabled={!store.hasTrackData.value || !!progress}
            onClick={() => store.enterAnalyzeStep()}
          >
            <span>Weiter: Maßstab & Diagramme</span>
            <Icon name="arrowRight" size={20} />
          </button>
        </div>
      </aside>
    </div>
  );
}
