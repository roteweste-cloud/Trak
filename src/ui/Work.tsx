import { project, STEPS, type StepId } from '../state/project';
import { Icon } from './Icons';
import { Timeline } from './Timeline';
import { AnalysisPanel, AnalyzeStage, chartsOnly } from './steps/AnalyzeStep';
import { MeasurePanel, MeasureStage } from './steps/MeasureStep';
import { TrackPanel, TrackStage } from './steps/TrackStep';
import { VideoPanel, VideoStage } from './steps/VideoStep';

function StepStage(props: { step: StepId }) {
  switch (props.step) {
    case 'video':
      return <VideoStage />;
    case 'measure':
      return <MeasureStage />;
    case 'track':
      return <TrackStage />;
    default:
      return <AnalyzeStage />;
  }
}

function StepPanel(props: { step: StepId }) {
  switch (props.step) {
    case 'video':
      return <VideoPanel />;
    case 'measure':
      return <MeasurePanel />;
    case 'track':
      return <TrackPanel />;
    default:
      return <AnalysisPanel />;
  }
}

export function Work() {
  const step = project.step.value;
  const meta = project.meta.value;
  if (!meta) return null;

  return (
    <div className={`work step-${step}${step === 'analyze' && chartsOnly.value ? ' charts-only' : ''}`}>
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={() => project.goHome()} aria-label="Zum Start">
          <Icon name="home" />
          <span className="lbl">Start</span>
        </button>
        <b className="topbar-title">{meta.name}</b>
        <div className="top-actions">
          <button type="button" className="icon-btn" disabled={!project.canUndo.value} onClick={() => project.undo()} aria-label="Rückgängig">
            <Icon name="undo" />
            <span className="lbl">Zurück</span>
          </button>
          <button type="button" className="icon-btn" disabled={!project.canRedo.value} onClick={() => project.redo()} aria-label="Wiederholen">
            <Icon name="redo" />
            <span className="lbl">Wieder</span>
          </button>
        </div>
      </header>

      <nav className="stepbar" aria-label="Arbeitsschritte">
        {STEPS.map((s, i) => {
          const done = project.stepDone(s.id) && s.id !== step;
          return (
            <button
              key={s.id}
              type="button"
              className={`step${s.id === step ? ' on' : ''}${done ? ' done' : ''}`}
              aria-current={s.id === step ? 'step' : undefined}
              onClick={() => (project.step.value = s.id)}
            >
              <span className="step-num">{done ? <Icon name="check" size={18} /> : i + 1}</span>
              <span className="step-label">{s.label}</span>
            </button>
          );
        })}
      </nav>

      <main className="workspace">
        <section className="stage-col" aria-label="Video">
          <StepStage step={step} />
          <Timeline />
        </section>
        <aside className="panel" aria-label="Werkzeuge">
          <StepPanel step={step} />
        </aside>
      </main>
    </div>
  );
}
