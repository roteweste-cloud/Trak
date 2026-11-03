import { useEffect } from 'preact/hooks';
import { project } from '../state/project';
import { DeviceCheck } from './DeviceCheck';
import { KeypadHost } from './Keypad';
import { Record } from './Record';
import { Start } from './Start';
import { Work } from './Work';

export function App() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (project.screen.value !== 'work') return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'range' && (el as HTMLInputElement).type !== 'checkbox')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) project.redo();
        else project.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        project.redo();
      } else if (e.key === ' ' && el?.tagName !== 'BUTTON') {
        e.preventDefault();
        project.togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        project.stepFrame(e.shiftKey ? -10 : -1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        project.stepFrame(e.shiftKey ? 10 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const screen = project.screen.value;
  const loading = project.loading.value;
  return (
    <div className="app">
      {screen === 'start' && <Start />}
      {screen === 'record' && <Record />}
      {screen === 'check' && <DeviceCheck />}
      {screen === 'work' && <Work />}
      {loading && screen !== 'start' && (
        <div className="overlay" role="status">
          <div className="card">
            <b>{loading.label}</b>
            <div className="progress">
              <i style={{ width: `${Math.round(loading.fraction * 100)}%` }} />
            </div>
          </div>
        </div>
      )}
      <KeypadHost />
    </div>
  );
}
