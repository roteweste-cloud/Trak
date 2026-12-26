import { frameTime } from '../analysis';
import { project } from '../state/project';
import { Icon } from './Icons';

const SPEEDS: [number, string][] = [
  [1, '1×'],
  [0.5, '½'],
  [0.25, '¼'],
  [0.125, '⅛'],
];

export function Timeline() {
  const meta = project.meta.value;
  if (!meta) return null;
  const f = project.frame.value;
  const tb = project.timeBase.value;
  const playing = project.playing.value;
  const t = frameTime(meta, tb, f);
  const n = meta.frameCount;
  const pct = (i: number) => `${(i / Math.max(1, n - 1)) * 100}%`;
  const showRampZones = meta.origin === 'file' && meta.nominalFps <= 31 && tb.timeScale > 1.5;

  return (
    <div className="timeline">
      <div className="scrub">
        {showRampZones && (
          <>
            <div className="scrub-ramp" style={{ left: '0%', width: '15%' }} title="Mögliche iPad-Zeitlupenrampe (Anfang)" />
            <div className="scrub-ramp" style={{ left: '85%', width: '15%' }} title="Mögliche iPad-Zeitlupenrampe (Ende)" />
          </>
        )}
        <div className="scrub-range" style={{ left: pct(tb.startFrame), width: `calc(${pct(tb.endFrame)} - ${pct(tb.startFrame)})` }} />
        <div className="scrub-zero" style={{ left: pct(tb.zeroFrame) }} title="t = 0" />
        <input
          type="range"
          min={0}
          max={n - 1}
          step={1}
          value={f}
          aria-label="Bild wählen"
          onInput={(e) => project.setFrame(Number((e.currentTarget as HTMLInputElement).value))}
        />
      </div>
      <div className="transport">
        <button type="button" className="tbtn" aria-label="Zum Anfang" onClick={() => project.setFrame(tb.startFrame)}>
          <Icon name="first" />
        </button>
        <button type="button" className="tbtn big" aria-label="Ein Bild zurück" onClick={() => project.stepFrame(-1)}>
          <Icon name="back" size={28} />
        </button>
        <button type="button" className="tbtn play" aria-label={playing ? 'Pause' : 'Abspielen'} onClick={() => project.togglePlay()}>
          <Icon name={playing ? 'pause' : 'play'} size={30} />
        </button>
        <button type="button" className="tbtn big" aria-label="Ein Bild vor" onClick={() => project.stepFrame(1)}>
          <Icon name="forward" size={28} />
        </button>
        <button type="button" className="tbtn" aria-label="Zum Ende" onClick={() => project.setFrame(tb.endFrame)}>
          <Icon name="last" />
        </button>
        <div className="readout" aria-live="off">
          <b>t = {t.toFixed(3).replace('.', ',')} s</b>
          <span>
            Bild {f + 1} von {n}
          </span>
        </div>
        <div className="speeds" role="group" aria-label="Tempo">
          {SPEEDS.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={`chip${project.speed.value === v ? ' on' : ''}`}
              onClick={() => (project.speed.value = v)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
