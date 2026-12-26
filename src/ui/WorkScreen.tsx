import type { AppStep } from '../core/types';
import { store } from '../state/store';
import { Icon } from './Icons';
import { AnalyzeStep } from './steps/AnalyzeStep';
import { ClipStep } from './steps/ClipStep';
import { TrackStep } from './steps/TrackStep';

const STEPS: { id: AppStep; num: number; label: string }[] = [
  { id: 'clip', num: 1, label: 'Ausschnitt' },
  { id: 'track', num: 2, label: 'Verfolgen' },
  { id: 'analyze', num: 3, label: 'Diagramme' },
];

export function WorkScreen() {
  const step = store.step.value;
  const hasClip = !!store.clip.value;
  const hasOpened = !!store.opened.value;
  const hasData = store.hasTrackData.value;
  const oberstufe = store.oberstufe.value;

  function canGo(id: AppStep): boolean {
    if (id === 'clip') return hasOpened;
    if (id === 'track') return hasClip;
    return hasClip && hasData;
  }

  function isDone(id: AppStep): boolean {
    if (id === 'clip') return hasClip && step !== 'clip';
    if (id === 'track') return hasData && step === 'analyze';
    return false;
  }

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={() => store.goHome()} aria-label="Zum Start">
          <Icon name="home" size={20} />
          <span>Start</span>
        </button>

        <nav className="step-nav" aria-label="Arbeitsschritte">
          {STEPS.map((s) => {
            const done = isDone(s.id);
            const active = step === s.id;
            return (
              <button
                key={s.id}
                type="button"
                className={`step-pill${active ? ' on' : ''}${done ? ' done' : ''}`}
                disabled={!canGo(s.id)}
                aria-current={active ? 'step' : undefined}
                onClick={() => {
                  if (s.id === 'analyze') store.enterAnalyzeStep();
                  else store.step.value = s.id;
                }}
              >
                <span className="step-num">{done ? <Icon name="check" size={14} /> : s.num}</span>
                <span className="step-txt">{s.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="top-right">
          <button
            type="button"
            className="icon-btn"
            disabled={!store.canUndo.value}
            onClick={() => store.undo()}
            aria-label="Rückgängig"
            title="Rückgängig"
          >
            <Icon name="undo" size={19} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!store.canRedo.value}
            onClick={() => store.redo()}
            aria-label="Wiederholen"
            title="Wiederholen"
          >
            <Icon name="redo" size={19} />
          </button>
          <button
            type="button"
            className={`icon-btn${oberstufe ? ' on' : ''}`}
            onClick={() => (store.oberstufe.value = !oberstufe)}
            aria-pressed={oberstufe}
            title="Oberstufen-Funktionen ein-/ausblenden"
          >
            <Icon name="gradCap" size={19} />
          </button>
        </div>
      </header>

      {step === 'clip' && <ClipStep />}
      {step === 'track' && <TrackStep />}
      {step === 'analyze' && <AnalyzeStep />}
    </>
  );
}
