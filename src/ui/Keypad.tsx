/**
 * Eigene Tastenfelder statt der iOS-Tastatur: Die System-Tastatur würde auf dem iPad das halbe
 * Diagramm verdecken und kennt weder Dezimalkomma-Regeln noch Formelzeichen.
 */
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { parseExpression, parseNumber } from '../analysis';
import { Icon } from './Icons';

export interface KeypadRequest {
  title: string;
  initial: string;
  mode: 'number' | 'formula';
  unit?: string;
  /** Hinweis unter der Eingabe */
  hint?: string;
  /** Namen, die als Tasten angeboten werden (Formelmodus) */
  vars?: string[];
  /** Gibt eine Fehlermeldung zurück oder null */
  validate?: (text: string) => string | null;
  onCommit: (text: string) => void;
}

const request = signal<KeypadRequest | null>(null);

export function openKeypad(r: KeypadRequest): void {
  request.value = r;
}

export function defaultValidate(mode: 'number' | 'formula'): (t: string) => string | null {
  if (mode === 'number') return (t) => (Number.isNaN(parseNumber(t)) ? 'Bitte eine Zahl eingeben, z. B. 1,5' : null);
  return (t) => {
    const p = parseExpression(t);
    return p.ok ? null : p.error;
  };
}

const FUNCS = ['sin(', 'cos(', 'tan(', 'sqrt(', 'ln(', 'exp(', 'abs('];

export function KeypadHost() {
  const r = request.value;
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [letters, setLetters] = useState(false);

  useEffect(() => {
    if (r) {
      setText(r.initial);
      setError(null);
      setLetters(false);
    }
  }, [r]);

  useEffect(() => {
    if (!r) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') close();
      else if (e.key === 'Backspace') {
        e.preventDefault();
        setText((t) => t.slice(0, -1));
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        add(e.key === '.' && r.mode === 'number' ? ',' : e.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!r) return null;
  const req = r;

  function add(s: string): void {
    setError(null);
    setText((t) => t + s);
  }
  function close(): void {
    request.value = null;
  }
  function commit(): void {
    const v = (req.validate ?? defaultValidate(req.mode))(text);
    if (v) {
      setError(v);
      return;
    }
    close();
    req.onCommit(text);
  }

  const key = (label: string, onClick: () => void, cls = '', aria?: string) => (
    <button type="button" className={`key ${cls}`} onClick={onClick} aria-label={aria}>
      {label}
    </button>
  );

  const numberKeys = (
    <div className="keys keys-4">
      {['7', '8', '9'].map((k) => key(k, () => add(k)))}
      {key('⌫', () => setText((t) => t.slice(0, -1)), 'key-fn', 'Löschen')}
      {['4', '5', '6'].map((k) => key(k, () => add(k)))}
      {key('C', () => setText(''), 'key-fn', 'Alles löschen')}
      {['1', '2', '3'].map((k) => key(k, () => add(k)))}
      {key('±', () => setText((t) => (t.startsWith('-') ? t.slice(1) : '-' + t)), 'key-fn', 'Vorzeichen')}
      {key('0', () => add('0'))}
      {key(',', () => add(','))}
      {key('E', () => add('e'), 'key-fn', '10-er-Potenz')}
      {key('OK', commit, 'key-ok')}
    </div>
  );

  const vars = Array.from(new Set(['x', ...(req.vars ?? [])]));
  const abc = 'abcdefghijklmnopqrstuvwxyz'.split('');
  const formulaKeys = (
    <>
      <div className="keys keys-row">
        {vars.map((v) => key(v, () => add(v), 'key-var'))}
        {key('abc', () => setLetters((l) => !l), letters ? 'key-fn on' : 'key-fn')}
      </div>
      {letters && <div className="keys keys-letters">{abc.map((c) => key(c, () => add(c), 'key-var'))}</div>}
      <div className="keys keys-row">
        {FUNCS.map((f) => key(f.replace('sqrt', '√').replace('(', ''), () => add(f), 'key-fn small'))}
        {key('π', () => add('pi'), 'key-fn')}
      </div>
      <div className="keys keys-5">
        {['7', '8', '9', '(', ')'].map((k) => key(k, () => add(k)))}
        {['4', '5', '6', '+', '−'].map((k) => key(k, () => add(k === '−' ? '-' : k), k === '+' || k === '−' ? 'key-op' : ''))}
        {['1', '2', '3', '·', '÷'].map((k) => key(k, () => add(k === '·' ? '*' : k === '÷' ? '/' : k), k === '·' || k === '÷' ? 'key-op' : ''))}
        {['0', ',', '^', ';', '⌫'].map((k) =>
          k === '⌫' ? key(k, () => setText((t) => t.slice(0, -1)), 'key-fn', 'Löschen') : key(k, () => add(k), k === '^' || k === ';' ? 'key-op' : ''),
        )}
      </div>
      <div className="keys keys-2">
        {key('Alles löschen', () => setText(''), 'key-fn')}
        {key('OK', commit, 'key-ok')}
      </div>
    </>
  );

  return (
    <div className="sheet-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="sheet" role="dialog" aria-label={req.title}>
        <div className="sheet-head">
          <b>{req.title}</b>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <div className={`sheet-display${error ? ' bad' : ''}`}>
          <span className="sheet-text">{text || <i>leer</i>}</span>
          {req.unit && <span className="sheet-unit">{req.unit}</span>}
        </div>
        <div className="sheet-msg">{error ?? req.hint ?? ' '}</div>
        {req.mode === 'number' ? numberKeys : formulaKeys}
      </div>
    </div>
  );
}

/** Eingabefeld, das das Tastenfeld öffnet. */
export function NumField(props: {
  label: string;
  value: string;
  unit?: string;
  placeholder?: string;
  mode?: 'number' | 'formula';
  vars?: string[];
  hint?: string;
  validate?: (t: string) => string | null;
  onCommit: (t: string) => void;
  wide?: boolean;
}) {
  const mode = props.mode ?? 'number';
  return (
    <div className={`field${props.wide ? ' field-wide' : ''}`}>
      <span className="field-label">{props.label}</span>
      <button
        type="button"
        className="field-input"
        onClick={() =>
          openKeypad({
            title: props.label,
            initial: props.value,
            mode,
            unit: props.unit,
            vars: props.vars,
            hint: props.hint,
            validate: props.validate,
            onCommit: props.onCommit,
          })
        }
      >
        <span className={props.value ? '' : 'ph'}>{props.value || props.placeholder || '–'}</span>
        {props.unit && <em>{props.unit}</em>}
      </button>
    </div>
  );
}
