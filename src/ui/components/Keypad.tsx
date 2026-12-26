/**
 * Eigenes Touch-Tastenfeld für iPad Air 2: verhindert, dass die iPadOS-Bildschirmtastatur
 * die halbe App verdeckt. Unterstützt Zahlen (mit Komma & Schnell-Einheiten) sowie Formeln.
 */
import { signal } from '@preact/signals';
import { Icon } from '../Icons';

export interface KeypadRequest {
  title: string;
  initial: string;
  unit?: string;
  mode?: 'number' | 'formula';
  presets?: { label: string; value: string }[];
  onCommit: (value: string) => void;
}

const activeReq = signal<KeypadRequest | null>(null);
const draft = signal<string>('');

export function openKeypad(req: KeypadRequest): void {
  draft.value = req.initial;
  activeReq.value = req;
}

export function KeypadModal() {
  const req = activeReq.value;
  if (!req) return null;
  const isFormula = req.mode === 'formula';

  const append = (s: string) => {
    draft.value = draft.value + s;
  };
  const back = () => {
    draft.value = draft.value.slice(0, -1);
  };
  const commit = () => {
    const val = draft.value.trim();
    const fn = req.onCommit;
    activeReq.value = null;
    if (val) fn(val);
  };

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) activeReq.value = null;
      }}
    >
      <div className="modal-card" role="dialog" aria-label={req.title}>
        <div className="row">
          <b className="grow" style={{ fontSize: 18 }}>
            {req.title}
          </b>
          <button type="button" className="icon-btn" onClick={() => (activeReq.value = null)} aria-label="Schließen">
            <Icon name="close" />
          </button>
        </div>

        <div className="keypad-display">
          <span>{draft.value || '0'}</span>
          {req.unit && <span style={{ fontSize: 16, color: 'var(--muted)' }}>{req.unit}</span>}
        </div>

        {req.presets && req.presets.length > 0 && (
          <div className="chips">
            {req.presets.map((p) => (
              <button
                key={p.label}
                type="button"
                className="chip"
                onClick={() => {
                  const fn = req.onCommit;
                  activeReq.value = null;
                  fn(p.value);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        {isFormula && (
          <div className="chips">
            {['t', 'x', 'a', 'b', 'c', '^', '(', ')', 'sin(', 'exp('].map((tok) => (
              <button key={tok} type="button" className="chip" onClick={() => append(tok)}>
                {tok}
              </button>
            ))}
          </div>
        )}

        <div className="keypad-grid">
          {['7', '8', '9', '⌫', '4', '5', '6', 'C', '1', '2', '3', isFormula ? '+' : '−', ',', '0', isFormula ? '*' : '00', 'OK'].map(
            (k) => (
              <button
                key={k}
                type="button"
                className={`kp-key${k === 'OK' ? ' ok' : ''}`}
                onClick={() => {
                  if (k === '⌫') back();
                  else if (k === 'C') draft.value = '';
                  else if (k === 'OK') commit();
                  else if (k === '−') {
                    if (isFormula) append('-');
                    else draft.value = draft.value.startsWith('-') ? draft.value.slice(1) : '-' + draft.value;
                  } else append(k);
                }}
              >
                {k}
              </button>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
