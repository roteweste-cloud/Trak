import { defaultCalibration, hasScale, metersPerPixel, parseNumber } from '../../analysis';
import type { Calibration, Vec2 } from '../../core/types';
import { project } from '../../state/project';
import { NumField } from '../Keypad';
import { Stage, type StageHandle, type ViewApi } from '../Stage';
import { NextButton, Panel, fmt } from './common';

function axisEnd(cal: Calibration, len: number): Vec2 {
  return { x: cal.origin.x + len * Math.cos(cal.angleRad), y: cal.origin.y - len * Math.sin(cal.angleRad) };
}

export function MeasureStage() {
  const meta = project.meta.value!;
  const cal = project.calibration.value ?? defaultCalibration(meta.width, meta.height);
  const axisLen = Math.min(meta.width, meta.height) * 0.2;

  const handles: StageHandle[] = [
    { id: 'p1', pos: cal.p1, color: '#1c7bff' },
    { id: 'p2', pos: cal.p2, color: '#1c7bff' },
    { id: 'origin', pos: cal.origin, color: '#ffffff', shape: 'diamond' },
    { id: 'axis', pos: axisEnd(cal, axisLen), color: '#ff8a1c', shape: 'square' },
  ];

  function draw(ctx: CanvasRenderingContext2D, v: ViewApi): void {
    const a = v.toScreen(cal.p1);
    const b = v.toScreen(cal.p2);
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#4da3ff';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    // Querstriche an den Enden
    const ang = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
    for (const p of [a, b]) {
      ctx.beginPath();
      ctx.moveTo(p.x - 10 * Math.cos(ang), p.y - 10 * Math.sin(ang));
      ctx.lineTo(p.x + 10 * Math.cos(ang), p.y + 10 * Math.sin(ang));
      ctx.stroke();
    }
    if (cal.lengthM > 0) label(ctx, (a.x + b.x) / 2, (a.y + b.y) / 2 - 18, `${fmt(cal.lengthM, cal.lengthM < 1 ? 2 : 2)} m`, '#4da3ff');

    // Achsenkreuz
    const o = v.toScreen(cal.origin);
    const len = axisLen * v.scale;
    const ex = { x: o.x + len * Math.cos(cal.angleRad) * (cal.flipX ? -1 : 1), y: o.y - len * Math.sin(cal.angleRad) * (cal.flipX ? -1 : 1) };
    const ey = {
      x: o.x + len * Math.sin(cal.angleRad) * (cal.flipY ? -1 : 1),
      y: o.y - len * Math.cos(cal.angleRad) * (cal.flipY ? -1 : 1),
    };
    arrow(ctx, o, ex, '#ff5a4d', 'x');
    arrow(ctx, o, ey, '#35d07a', 'y');
  }

  function arrow(ctx: CanvasRenderingContext2D, from: Vec2, to: Vec2, color: string, name: string): void {
    const ang = Math.atan2(to.y - from.y, to.x - from.x);
    ctx.save();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = 4;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - 14 * Math.cos(ang - 0.4), to.y - 14 * Math.sin(ang - 0.4));
    ctx.lineTo(to.x - 14 * Math.cos(ang + 0.4), to.y - 14 * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
    ctx.font = '700 17px system-ui, sans-serif';
    ctx.fillText(name, to.x + 12 * Math.cos(ang) - 5, to.y + 12 * Math.sin(ang) + 6);
    ctx.restore();
  }

  function label(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color: string): void {
    ctx.save();
    ctx.font = '700 16px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 14;
    ctx.fillStyle = 'rgba(8,16,26,.85)';
    ctx.beginPath();
    const rx = x - w / 2;
    const ry = y - 14;
    const rr = 8;
    ctx.moveTo(rx + rr, ry);
    ctx.arcTo(rx + w, ry, rx + w, ry + 26, rr);
    ctx.arcTo(rx + w, ry + 26, rx, ry + 26, rr);
    ctx.arcTo(rx, ry + 26, rx, ry, rr);
    ctx.arcTo(rx, ry, rx + w, ry, rr);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y + 5);
    ctx.restore();
  }

  function onMove(id: string, pos: Vec2): void {
    const c = project.calibration.peek() ?? cal;
    if (id === 'p1') project.setCalibration({ ...c, p1: pos });
    else if (id === 'p2') project.setCalibration({ ...c, p2: pos });
    else if (id === 'origin') project.setCalibration({ ...c, origin: pos });
    else if (id === 'axis') {
      let ang = Math.atan2(-(pos.y - c.origin.y), pos.x - c.origin.x);
      const deg = (ang * 180) / Math.PI;
      const snap = Math.round(deg / 90) * 90;
      if (Math.abs(deg - snap) < 2.5) ang = (snap * Math.PI) / 180;
      project.setCalibration({ ...c, angleRad: ang });
    }
  }

  return (
    <Stage
      handles={handles}
      draw={draw}
      onHandleDown={() => {
        if (!project.calibration.peek()) project.setCalibration(cal);
        project.checkpoint();
      }}
      onHandleMove={onMove}
      hint="Ziehe die Punkte an die richtigen Stellen"
    />
  );
}

export function MeasurePanel() {
  const meta = project.meta.value!;
  const cal = project.calibration.value ?? defaultCalibration(meta.width, meta.height);
  const set = hasScale(cal);
  const mpp = metersPerPixel(cal);
  const pxDist = Math.hypot(cal.p2.x - cal.p1.x, cal.p2.y - cal.p1.y);
  const deg = (cal.angleRad * 180) / Math.PI;

  function update(patch: Partial<Calibration>): void {
    project.checkpoint();
    project.setCalibration({ ...cal, ...patch });
  }

  return (
    <Panel title="2 · Messen" lead="Damit aus Bildpunkten Meter werden, braucht Trak einen Maßstab und ein Achsenkreuz.">
      <div className="section-label">
        <span className="num blue">A</span> Maßstab
      </div>
      <p className="hint">
        Ziehe die zwei <b className="c-blue">blauen Punkte</b> auf die Enden von etwas, dessen Länge du kennst (z. B. ein Meterstab).
      </p>
      <NumField
        label="So lang ist die blaue Strecke"
        unit="m"
        value={cal.lengthM > 0 ? fmt(cal.lengthM, 3).replace(/0+$/, '').replace(/,$/, '') : ''}
        placeholder="Länge eintippen"
        onCommit={(t) => {
          const v = parseNumber(t);
          if (v > 0) update({ lengthM: v });
        }}
      />
      <div className="chips">
        {[0.1, 0.25, 0.5, 1, 2].map((l) => (
          <button key={l} type="button" className={`chip${Math.abs(cal.lengthM - l) < 1e-9 ? ' on' : ''}`} onClick={() => update({ lengthM: l })}>
            {fmt(l, l < 1 ? 2 : 0)} m
          </button>
        ))}
      </div>
      <div className={`scale-info${set ? ' ok' : ''}`}>
        {set ? (
          <>
            <b>{fmt(pxDist, 0)} Pixel = {fmt(cal.lengthM, 3)} m</b>
            <span>1 Pixel ≈ {fmt(mpp * 1000, 2)} mm</span>
          </>
        ) : (
          <span>Noch kein Maßstab. Ohne Maßstab bekommst du Werte in Pixeln.</span>
        )}
      </div>

      <div className="section-label">
        <span className="num orange">B</span> Achsenkreuz
      </div>
      <p className="hint">
        Ziehe das <b>weiße Kreuz</b> dorthin, wo x und y null sein sollen (z. B. Startpunkt). Mit dem <b className="c-orange">orangen Punkt</b> drehst du die Achsen, z. B. für eine schiefe Ebene.
      </p>
      <div className="row wrap">
        <button type="button" className="btn" onClick={() => update({ angleRad: 0 })} disabled={Math.abs(deg) < 0.05}>
          Achsen gerade ({fmt(deg, 1)}°)
        </button>
        <button type="button" className={`btn${cal.flipY ? ' on' : ''}`} onClick={() => update({ flipY: !cal.flipY })}>
          y umdrehen
        </button>
        <button type="button" className={`btn${cal.flipX ? ' on' : ''}`} onClick={() => update({ flipX: !cal.flipX })}>
          x umdrehen
        </button>
      </div>

      <NextButton step="measure" next="track" label="Weiter: Objekt verfolgen" />
      {!set && <div className="hint center">Du kannst auch ohne Maßstab weitermachen.</div>}
    </Panel>
  );
}
