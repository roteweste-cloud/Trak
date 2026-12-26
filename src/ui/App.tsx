import { store } from '../state/store';
import { KeypadModal } from './components/Keypad';
import { RecordScreen } from './RecordScreen';
import { StartScreen } from './StartScreen';
import { WorkScreen } from './WorkScreen';

export function App() {
  const screen = store.screen.value;
  const busy = store.busy.value;
  const toast = store.toast.value;

  return (
    <div className="app-root">
      {screen === 'start' && <StartScreen />}
      {screen === 'record' && <RecordScreen />}
      {screen === 'work' && <WorkScreen />}

      <KeypadModal />

      {busy && (
        <div className="busy-backdrop" role="status" aria-live="polite">
          <div className="busy-card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <b>{busy.label}</b>
              <span>{Math.round(busy.fraction * 100)} %</span>
            </div>
            <div className="progress-bar">
              <i style={{ width: `${Math.max(4, Math.min(100, Math.round(busy.fraction * 100)))}%` }} />
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
