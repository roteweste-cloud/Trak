// Flache Tastenleiste statt Systemtastatur. Safari warnt im Vollbild vor „gefälschten Tastaturen“, wenn Tipper
// weit übereinander liegen, deshalb höchstens zwei niedrige Reihen.

import { Icon } from './Icon.tsx';

export function KeyBar({ keys, onKey, onBack }: { keys: string[]; onKey: (k: string) => void; onBack: () => void }) {
  return (
    <div class="tk-keys" role="group" aria-label="Tasten">
      {keys.map((k) => (
        <button key={k} type="button" class="lr-btn tk-key" onClick={() => onKey(k)}>
          {k}
        </button>
      ))}
      <button type="button" class="lr-btn tk-key" aria-label="Letztes Zeichen löschen" onClick={onBack}>
        <Icon name="back" />
      </button>
    </div>
  );
}

export const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ','];

/** Hängt ein Zeichen an eine Zahl an; nur ein Komma, höchstens sechs Zeichen */
export function typeDigit(s: string, k: string): string {
  if (k === ',' && s.includes(',')) return s;
  if (k === ',' && !s) return '0,';
  return s.length >= 6 ? s : s === '0' && k !== ',' ? k : s + k;
}
