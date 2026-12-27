// Eigene Funktionen: liest Formeln wie „A·t^2 + B·t + C“ oder „A sin(B t + C)“. Bewusst ohne eval.

export const PARAMETERS = ['A', 'B', 'C', 'D'] as const;
export type Parameter = (typeof PARAMETERS)[number];

export interface Formula {
  text: string;
  /** vorkommende Parameter in der Reihenfolge A … D */
  uses: Parameter[];
  at(t: number, p: readonly number[]): number;
}

type Node = (t: number, p: readonly number[]) => number;

const FUNCTIONS: Record<string, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  exp: Math.exp,
  '√': Math.sqrt,
};

/** Zerlegt in Zahlen, Namen und Zeichen; null bei etwas Unbekanntem */
function split(text: string): string[] | null {
  const out: string[] = [];
  const s = text.replace(/,/g, '.').replace(/[·×]/g, '*').replace(/[−–]/g, '-').replace(/²/g, '^2').replace(/³/g, '^3').replace(/:/g, '/');
  const part = /\s*(\d+(?:\.\d*)?|\.\d+|sin|cos|exp|√|π|pi|e|[A-Dt]|[-+*/^()])/y;
  while (part.lastIndex < s.length) {
    if (/^\s*$/.test(s.slice(part.lastIndex))) break;
    const m = part.exec(s);
    if (!m) return null;
    out.push(m[1]!);
  }
  return out;
}

/** Schreibt fehlende Malpunkte aus: „Acos(Bt)“ → „A·cos(B·t)“ */
export function writeOut(text: string): string {
  const pretty = text.replace(/\*/g, '·').replace(/(sin|cos|exp|√)/g, ' $1').replace(/\s+/g, ' ').trim();
  return pretty
    .replace(/([\dA-Dtπe)²³])\s*(?=(?:sin|cos|exp|√|[A-Dtπ(]))/g, '$1·')
    .replace(/([A-Dtπ)²³])\s*(?=\d)/g, '$1·')
    .replace(/\s*([-+])\s*/g, ' $1 ')
    .replace(/·\s+/g, '·')
    .replace(/(^|[(^·/]) - /g, '$1−')
    .replace(/ - /g, ' − ')
    .trim();
}

export function parseFormula(text: string): Formula | string {
  const parts = split(text);
  if (!parts) return 'Dieses Zeichen kennt Trak nicht.';
  if (!parts.length) return 'Gib eine Formel mit t ein.';
  const uses = new Set<Parameter>();
  let i = 0;
  let problem = '';
  const peek = (): string | undefined => parts[i];
  const fail = (why: string): Node => {
    problem ||= why;
    return () => NaN;
  };

  const sum = (): Node => {
    let a = product();
    while (peek() === '+' || peek() === '-') {
      const op = parts[i++];
      const l = a;
      const r = product();
      a = op === '+' ? (t, p) => l(t, p) + r(t, p) : (t, p) => l(t, p) - r(t, p);
    }
    return a;
  };
  const product = (): Node => {
    let a = sign();
    for (;;) {
      const next = peek();
      if (next === '*' || next === '/') {
        i++;
        const l = a;
        const r = sign();
        a = next === '*' ? (t, p) => l(t, p) * r(t, p) : (t, p) => l(t, p) / r(t, p);
      } else if (next !== undefined && !/^[-+*/^)]$/.test(next)) {
        // „A t“ und „2(t+1)“: Malpunkt darf fehlen
        const l = a;
        const r = power();
        a = (t, p) => l(t, p) * r(t, p);
      } else return a;
    }
  };
  const sign = (): Node => {
    if (peek() === '-') {
      i++;
      const v = sign();
      return (t, p) => -v(t, p);
    }
    if (peek() === '+') i++;
    return power();
  };
  const power = (): Node => {
    const base = atom();
    if (peek() !== '^') return base;
    i++;
    const e = peek() === '-' ? sign() : power();
    return (t, p) => base(t, p) ** e(t, p);
  };
  const atom = (): Node => {
    const x = parts[i++];
    if (x === undefined) return fail('Hier fehlt noch etwas.');
    if (/^[\d.]/.test(x)) {
      const v = Number(x);
      return () => v;
    }
    if (x === 't') return (t) => t;
    if (x === 'π' || x === 'pi') return () => Math.PI;
    if (x === 'e') return () => Math.E;
    const k = PARAMETERS.indexOf(x as Parameter);
    if (k >= 0) {
      uses.add(x as Parameter);
      return (_t, p) => p[k] ?? 0;
    }
    const f = FUNCTIONS[x];
    if (f) {
      if (peek() !== '(') {
        const v = atom();
        return (t, p) => f(v(t, p));
      }
      const v = atom();
      return (t, p) => f(v(t, p));
    }
    if (x === '(') {
      const v = sum();
      // Eine offene Klammer am Ende schließt Trak selbst
      if (peek() === ')') i++;
      else if (peek() !== undefined) return fail('Eine Klammer ist nicht geschlossen.');
      return v;
    }
    return fail(`„${x === '*' ? '·' : x}“ passt hier nicht.`);
  };

  const node = sum();
  if (!problem && i < parts.length) problem = `„${parts[i] === ')' ? ')' : parts[i]}“ passt hier nicht.`;
  if (problem) return problem;
  return { text, uses: PARAMETERS.filter((q) => uses.has(q)), at: node };
}
