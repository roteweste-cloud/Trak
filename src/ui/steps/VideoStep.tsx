import { project, formatSeconds } from '../../state/project';
import { NumField } from '../Keypad';
import { Stage } from '../Stage';
import { NextButton, Panel, fmt } from './common';
import { parseNumber } from '../../analysis';
import type { ViewApi } from '../Stage';

export function VideoStage() {
  const grid = project.gridOverlay.value;
  return (
    <Stage
      draw={(ctx, v: ViewApi) => {
        if (!grid) return;
        ctx.strokeStyle = 'rgba(255,255,255,.35)';
        ctx.lineWidth = 1;
        const a = v.toScreen({ x: 0, y: 0 });
        const b = v.toScreen({ x: project.meta.peek()!.width, y: project.meta.peek()!.height });
        for (let i = 1; i < 3; i++) {
          const x = a.x + ((b.x - a.x) * i) / 3;
          const y = a.y + ((b.y - a.y) * i) / 3;
          ctx.beginPath();
          ctx.moveTo(x, a.y);
          ctx.lineTo(x, b.y);
          ctx.moveTo(a.x, y);
          ctx.lineTo(b.x, y);
          ctx.stroke();
        }
      }}
    />
  );
}

const PRESETS: [string, number][] = [
  ['Normal', 1],
  ['Zeitlupe 120 B/s (4×)', 4],
  ['Zeitlupe 240 B/s (8×)', 8],
];

export function VideoPanel() {
  const meta = project.meta.value;
  const tb = project.timeBase.value;
  const warn = project.sourceWarning.value;
  const notice = project.notice.value;
  if (!meta) return null;
  const realFps = meta.nominalFps * tb.timeScale;
  const isNativeHfr = meta.nominalFps >= 75;
  const maybeSlowMo = meta.origin === 'file' && meta.nominalFps <= 31 && tb.timeScale === 1;
  const isExportedSlowMo = meta.origin === 'file' && meta.nominalFps <= 31 && tb.timeScale > 1.5;
  const rampStart = Math.round(meta.frameCount * 0.15);
  const rampEnd = Math.round(meta.frameCount * 0.85);
  const touchesRamp = isExportedSlowMo && (tb.startFrame < rampStart || tb.endFrame > rampEnd);
  const rangeSec = (meta.timestamps[tb.endFrame] - meta.timestamps[tb.startFrame]) / tb.timeScale;
  const rangeFrames = Math.max(0, tb.endFrame - tb.startFrame + 1);

  return (
    <Panel title="1 · Video prüfen" lead="Stimmen die Bilder pro Sekunde? Wähle dann, welcher Teil des Videos ausgewertet wird.">
      {notice && <div className="notice">{notice}</div>}
      <div className="meta-grid">
        <div>
          <b>
            {meta.width} × {meta.height}
          </b>
          <span>Bildgröße</span>
        </div>
        <div>
          <b>{fmt(meta.nominalFps, 1)}</b>
          <span>Bilder/s im Video</span>
        </div>
        <div>
          <b>{meta.frameCount}</b>
          <span>Bilder</span>
        </div>
        <div>
          <b>{formatSeconds(meta.durationSec, 2)} s</b>
          <span>Länge im Video</span>
        </div>
      </div>

      {meta.isVariableFrameRate && (
        <div className="info-box">
          Die Bildabstände schwanken ein wenig (normal bei Handy-Videos). Trak benutzt für jedes Bild die echte Zeit, das macht die Messung genauer.
        </div>
      )}
      {warn && <div className="warn-box">{warn}</div>}

      {isNativeHfr && (
        <div className="good-box">
          <b>Echte {fmt(meta.nominalFps, 0)} Bilder pro Sekunde erkannt!</b> Die Zeitachse stimmt direkt – du musst keine Zeitlupe umstellen.
          {meta.slowMo?.hadElstRamp ? ' (Die iPad-Zeitlupenrampe wird für die Zeitmessung automatisch ignoriert.)' : ''}
        </div>
      )}

      {maybeSlowMo && (
        <div className="warn-box strong">
          <b>Hast du in Zeitlupe gefilmt?</b> Dieses Video hat nur {fmt(meta.nominalFps, 0)} Bilder pro Sekunde. Eine iPad-Zeitlupe aus „Fotos“ wird so
          gespeichert. Wähle unten <b>Zeitlupe 120 B/s (4×)</b>, sonst stimmen alle Zeiten nicht.
        </div>
      )}

      {touchesRamp && (
        <div className="warn-box">
          <b>Achtung Zeitlupen-Anfang/-Ende:</b> Bei Standard-Zeitlupen aus „Fotos“ laufen die ersten und letzten ca. 15 % nur mit normalem Tempo (30 B/s).
          Lege deinen Ausschnitt in den langsamen Mittelteil (oder ziehe die Zeitlupe in „Fotos › Bearbeiten“ ganz auf).
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-small" onClick={() => project.setRange(rampStart, rampEnd)}>
              Mittelteil (15 %–85 %) vorwählen
            </button>
          </div>
        </div>
      )}

      <div className="section-label">Wie schnell wurde gefilmt?</div>
      <div className="chips" role="group" aria-label="Zeitlupe">
        {PRESETS.map(([label, f]) => (
          <button key={f} type="button" className={`chip big${Math.abs(tb.timeScale - f) < 0.01 ? ' on' : ''}`} onClick={() => project.setTimeScale(f)}>
            {label}
          </button>
        ))}
      </div>
      <NumField
        label="Echte Aufnahme-Bildrate"
        unit="Bilder/s"
        value={fmt(realFps, 1).replace(/,0$/, '')}
        hint="Zeitlupe vom iPad: meist 120 oder 240"
        onCommit={(t) => {
          const v = parseNumber(t);
          if (v > 0) project.setTimeScale(v / meta.nominalFps);
        }}
      />
      <div className="hint">
        {Math.abs(tb.timeScale - 1) < 0.01
          ? 'Das Video zeigt die Bewegung so schnell, wie sie war.'
          : tb.timeScale > 1
            ? `Zeitlupe: Die Wirklichkeit war ${fmt(tb.timeScale, 1)}-mal schneller als das Video.`
            : `Zeitraffer: Die Wirklichkeit war ${fmt(1 / tb.timeScale, 1)}-mal langsamer als das Video.`}
      </div>

      <div className="section-label">Welcher Teil wird ausgewertet?</div>
      <div className="range-box">
        <div>
          Von Bild <b>{tb.startFrame + 1}</b> bis Bild <b>{tb.endFrame + 1}</b> <span className="muted">({meta.frameCount} insgesamt)</span>
        </div>
        <div className="hint">
          Echte Messdauer im Ausschnitt: <b>{formatSeconds(rangeSec, 2)} s</b> ({rangeFrames} Bilder bei {fmt(realFps, 0)} B/s)
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={() => project.setRangeStart(project.frame.value)}>
            Beginn hier
          </button>
          <button type="button" className="btn" onClick={() => project.setRangeEnd(project.frame.value)}>
            Ende hier
          </button>
        </div>
        <div className="hint">Springe im Video zum Anfang der Bewegung und tippe „Beginn hier“. Dort ist t = 0.</div>
      </div>

      <label className="check-row">
        <input type="checkbox" checked={project.gridOverlay.value} onChange={(e) => (project.gridOverlay.value = (e.currentTarget as HTMLInputElement).checked)} />
        <span>Raster im Bild zeigen</span>
      </label>

      <NextButton step="video" next="measure" label="Weiter: Maßstab festlegen" />
    </Panel>
  );
}
