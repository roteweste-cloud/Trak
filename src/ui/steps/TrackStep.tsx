import type { Rect, Track, Vec2 } from '../../core/types';
import { project } from '../../state/project';
import { Icon } from '../Icons';
import { NumField } from '../Keypad';
import { Stage, drawPointMarker, type StageHandle, type ViewApi } from '../Stage';
import { NextButton, Panel, fmt } from './common';
import { parseNumber } from '../../analysis';

const KIND_LABEL = { ball: 'Ball', cart: 'Wagen', point: 'Punkt' } as const;

function corners(b: Rect): Record<string, Vec2> {
  return {
    c0: { x: b.x, y: b.y },
    c1: { x: b.x + b.width, y: b.y },
    c2: { x: b.x + b.width, y: b.y + b.height },
    c3: { x: b.x, y: b.y + b.height },
  };
}

export function TrackStage() {
  const frame = project.frame.value;
  const tracks = project.tracks.value;
  const pend = project.pending.value;
  const running = project.tracking.value;
  const lost = project.lostPrompt.value;
  const manual = project.manualMode.value;
  const strobe = project.strobe.value;
  const activeId = project.activeTrackId.value;
  const tb = project.timeBase.value;

  const handles: StageHandle[] = [];
  if (pend) {
    const cs = corners(pend.box);
    const dirs: Record<string, Vec2> = { c0: { x: -1, y: -1 }, c1: { x: 1, y: -1 }, c2: { x: 1, y: 1 }, c3: { x: -1, y: 1 } };
    for (const [id, pos] of Object.entries(cs)) handles.push({ id, pos, color: '#ffd23f', shape: 'square', offset: { x: dirs[id].x * 16, y: dirs[id].y * 16 } });
  } else if (!running && !manual) {
    const t = tracks.find((x) => x.id === activeId);
    const p = t?.points[frame];
    if (t && p) handles.push({ id: 'pt', pos: { x: p.x, y: p.y }, color: t.color });
  }

  function draw(ctx: CanvasRenderingContext2D, v: ViewApi): void {
    for (const t of tracks) {
      const pts: { f: number; p: NonNullable<Track['points'][number]> }[] = [];
      for (let f = tb.startFrame; f <= tb.endFrame; f++) {
        const p = t.points[f];
        if (p) pts.push({ f, p });
      }
      if (pts.length > 1) {
        ctx.strokeStyle = t.color + '99';
        ctx.lineWidth = 2;
        ctx.beginPath();
        pts.forEach(({ p }, i) => {
          const s = v.toScreen(p);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.stroke();
      }
      const every = Math.max(1, Math.ceil(pts.length / 120));
      pts.forEach(({ f, p }, i) => {
        const cur = f === frame;
        if (!strobe && !cur) return;
        if (!cur && i % every !== 0 && p.status !== 'uncertain' && p.status !== 'predicted') return;
        const s = v.toScreen(p);
        drawPointMarker(ctx, s, t.color, p.status, cur ? 7 : 4, cur);
      });
      // Rahmen um das Objekt im aktuellen Bild
      const cp = t.points[frame];
      if (cp && t.size && !pend) {
        const s = v.toScreen(cp);
        ctx.strokeStyle = t.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(s.x - (t.size.x * v.scale) / 2, s.y - (t.size.y * v.scale) / 2, t.size.x * v.scale, t.size.y * v.scale);
        ctx.setLineDash([]);
      }
    }
    if (pend) {
      const a = v.toScreen({ x: pend.box.x, y: pend.box.y });
      const w = pend.box.width * v.scale;
      const h = pend.box.height * v.scale;
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffd23f';
      ctx.setLineDash([8, 5]);
      ctx.strokeRect(a.x, a.y, w, h);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(a.x + w / 2 - 9, a.y + h / 2);
      ctx.lineTo(a.x + w / 2 + 9, a.y + h / 2);
      ctx.moveTo(a.x + w / 2, a.y + h / 2 - 9);
      ctx.lineTo(a.x + w / 2, a.y + h / 2 + 9);
      ctx.stroke();
    }
    if (lost && lost.frame === frame) {
      const t = tracks.find((x) => x.id === lost.trackId);
      const p = t?.points[frame];
      if (p) {
        const s = v.toScreen(p);
        ctx.strokeStyle = '#ff3b3b';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 22, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  function onHandleMove(id: string, pos: Vec2): void {
    const pd = project.pending.peek();
    if (pd && id.startsWith('c')) {
      const cs = corners(pd.box);
      const opposite = { c0: 'c2', c1: 'c3', c2: 'c0', c3: 'c1' }[id as 'c0']!;
      const fixed = (cs as Record<string, Vec2>)[opposite];
      const x = Math.min(pos.x, fixed.x);
      const y = Math.min(pos.y, fixed.y);
      const width = Math.max(6, Math.abs(pos.x - fixed.x));
      const height = Math.max(6, Math.abs(pos.y - fixed.y));
      project.setPendingBox({ x, y, width, height });
      return;
    }
    if (id === 'pt' && project.activeTrackId.peek()) project.movePoint(project.activeTrackId.peek()!, project.frame.peek(), pos);
  }

  async function onTap(pos: Vec2): Promise<void> {
    if (running) return;
    if (manual) {
      let t = project.activeTrack();
      if (!t) t = project.addTrack('point');
      if (!t) return;
      project.setManualPoint(t.id, project.frame.peek(), pos);
      if (project.frame.peek() < project.timeBase.peek().endFrame) project.stepFrame(1);
      return;
    }
    if (project.lostPrompt.peek()) {
      await project.continueFrom(project.frame.peek(), pos);
      return;
    }
    await project.detectAt(project.frame.peek(), pos);
  }

  return (
    <Stage
      draw={draw}
      handles={handles}
      aim={manual}
      onHandleDown={(id) => {
        if (id === 'pt') project.checkpoint();
      }}
      onHandleMove={onHandleMove}
      onTap={(p) => void onTap(p)}
      hint={
        running
          ? undefined
          : pend
            ? 'Ziehe die gelben Ecken, bis der Rahmen passt'
            : manual
              ? 'Tippe im Bild auf das Objekt'
              : project.lostPrompt.value
                ? 'Tippe auf das Objekt'
                : tracks.length === 0
                  ? 'Tippe auf das Objekt, das du verfolgen willst'
                  : undefined
      }
    />
  );
}

export function TrackPanel() {
  const tracks = project.tracks.value;
  const pend = project.pending.value;
  const running = project.tracking.value;
  const lost = project.lostPrompt.value;
  const manual = project.manualMode.value;
  const msg = project.trackMessage.value;
  const frame = project.frame.value;
  const activeId = project.activeTrackId.value;
  const active = tracks.find((t) => t.id === activeId) ?? null;
  const activePoint = active?.points[frame] ?? null;
  const hasData = tracks.some((t) => t.points.filter(Boolean).length >= 3);

  let lead: string;
  if (running) lead = running.label;
  else if (lost) lead = 'Ich habe das Objekt verloren. Tippe im Bild auf das Objekt, dann mache ich weiter.';
  else if (pend) lead = 'Passt der gelbe Rahmen um das Objekt? Wenn nicht, ziehe die Ecken. Dann starte.';
  else if (manual) lead = 'Tippe in jedem Bild auf das Objekt. Das Bild springt von allein weiter.';
  else if (tracks.length === 0) lead = 'Tippe im Bild auf das Objekt, das du verfolgen willst. Trak findet es dann selbst.';
  else lead = 'Fertig verfolgt. Rote Punkte sind unsicher: Gehe zu dem Bild und ziehe den Punkt an die richtige Stelle.';

  const pct = running ? Math.round(((running.frame - running.from) / Math.max(1, running.to - running.from)) * 100) : 0;

  return (
    <Panel title="3 · Verfolgen" lead={lead}>
      {running && (
        <div className="card progress-card" role="status">
          <div className="progress-label">
            <span>Bild {running.frame + 1}</span>
          </div>
          <div className="progress">
            <i style={{ width: `${Math.max(3, Math.min(100, Math.abs(pct)))}%` }} />
          </div>
          <button type="button" className="btn btn-block" onClick={() => project.stopTracking()}>
            <Icon name="stop" /> Anhalten
          </button>
        </div>
      )}

      {pend && !running && (
        <div className="card">
          <div className="detected">
            <b>Erkannt: {KIND_LABEL[pend.kind]}</b>
            <span>
              {Math.round(pend.box.width)} × {Math.round(pend.box.height)} Pixel
            </span>
          </div>
          {pend.hint && <div className="warn-box">{pend.hint}</div>}
          <button type="button" className="btn btn-primary btn-block big" onClick={() => void project.startTracking()}>
            <Icon name="target" /> Verfolgen starten
          </button>
          <button type="button" className="btn btn-block" onClick={() => project.cancelPending()}>
            Abbrechen
          </button>
        </div>
      )}

      {msg && !pend && !running && <div className="notice">{msg}</div>}

      {!running && !pend && (
        <>
          <div className="row wrap">
            <button type="button" className={`btn${manual ? ' on' : ''}`} onClick={() => (project.manualMode.value = !manual)}>
              <Icon name="hand" /> Von Hand setzen
            </button>
            {tracks.length > 0 && tracks.length < 3 && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  project.activeTrackId.value = null;
                  project.manualMode.value = false;
                  project.trackMessage.value = 'Tippe jetzt auf das nächste Objekt.';
                }}
              >
                <Icon name="plus" /> Weiteres Objekt
              </button>
            )}
          </div>
          {active && activePoint && active.size && (
            <button type="button" className="btn btn-block" onClick={() => void project.retrackFrom(active.id, frame)}>
              Ab diesem Bild neu verfolgen
            </button>
          )}
        </>
      )}

      {tracks.length > 0 && (
        <div className="section-label">Deine Objekte</div>
      )}
      {tracks.map((t) => {
        const n = t.points.filter(Boolean).length;
        const unsure = t.points.filter((p) => p && (p.status === 'uncertain' || p.status === 'predicted')).length;
        return (
          <div key={t.id} className={`track-card${t.id === activeId ? ' active' : ''}`} onClick={() => (project.activeTrackId.value = t.id)}>
            <div className="track-head">
              <span className="dot" style={{ background: t.color }} />
              <b>{t.name}</b>
              <span className="muted">
                {KIND_LABEL[t.kind]} · {n} Punkte{unsure ? ` · ${unsure} unsicher` : ''}
              </span>
              <button
                type="button"
                className="icon-btn small"
                aria-label={`${t.name} löschen`}
                onClick={(e) => {
                  e.stopPropagation();
                  project.removeTrack(t.id);
                }}
              >
                <Icon name="trash" size={20} />
              </button>
            </div>
            <div className="track-tools">
              <NumField
                label="Masse"
                unit="kg"
                value={fmt(t.massKg, 3).replace(/0+$/, '').replace(/,$/, '')}
                hint="Für Energie und Impuls"
                onCommit={(txt) => {
                  const v = parseNumber(txt);
                  if (v > 0) project.updateTrack(t.id, { massKg: v });
                }}
              />
              {n > 3 && !running && (
                <button type="button" className="btn btn-small" onClick={() => void project.verifyTrack(t.id)}>
                  Spur prüfen
                </button>
              )}
              {n > 0 && !running && (
                <button type="button" className="btn btn-small btn-ghost" onClick={() => project.clearTrack(t.id)}>
                  Leeren
                </button>
              )}
            </div>
          </div>
        );
      })}

      <NextButton step="track" next="analyze" label="Weiter: Auswerten" disabled={!hasData || !!running} />
    </Panel>
  );
}
