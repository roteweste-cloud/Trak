/**
 * Sicherer Formel-Parser ohne eval() (für Oberstufe: eigene Fits & Funktionsplotter).
 * Unterstützt deutsches Dezimalkomma, Potenzen (^), implizite Multiplikation (2t, 0,5a t^2)
 * und gängige Funktionen (sin, cos, tan, exp, ln, log, sqrt, abs).
 */

type Ast =
  | { kind: 'num'; val: number }
  | { kind: 'var'; name: string }
  | { kind: 'neg'; arg: Ast }
  | { kind: 'bin'; op: '+' | '-' | '*' | '/' | '^'; left: Ast; right: Ast }
  | { kind: 'call'; fn: string; arg: Ast };

const FUNCS: Record<string, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  sqrt: Math.sqrt,
  abs: Math.abs,
};

const CONSTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

export interface ParsedExpression {
  ok: true;
  variables: string[];
  eval: (env: Record<string, number>) => number;
}

export interface ExpressionError {
  ok: false;
  error: string;
}

type Token =
  | { t: 'num'; v: number }
  | { t: 'id'; v: string }
  | { t: 'op'; v: string };

function tokenize(raw: string): Token[] | string {
  const s = raw.replace(/,/g, '.').replace(/·/g, '*').replace(/−/g, '-');
  const out: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      if (j < s.length && (s[j] === 'e' || s[j] === 'E')) {
        let k = j + 1;
        if (s[k] === '+' || s[k] === '-') k++;
        if (k < s.length && /[0-9]/.test(s[k])) {
          while (k < s.length && /[0-9]/.test(s[k])) k++;
          j = k;
        }
      }
      const num = Number(s.slice(i, j));
      if (!Number.isFinite(num)) return `Ungültige Zahl „${s.slice(i, j)}“`;
      out.push({ t: 'num', v: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < s.length && /[a-zA-Z0-9_]/.test(s[j])) j++;
      out.push({ t: 'id', v: s.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-*/^()'.includes(ch)) {
      out.push({ t: 'op', v: ch });
      i++;
      continue;
    }
    return `Unbekanntes Zeichen „${ch}“`;
  }

  // Implizite Multiplikation einfügen: 2t, 2(x+1), (a)(b), t sin(x)
  const expanded: Token[] = [];
  for (let k = 0; k < out.length; k++) {
    const cur = out[k];
    if (k > 0) {
      const prev = out[k - 1];
      const prevEnds = prev.t === 'num' || (prev.t === 'id' && !FUNCS[prev.v]) || (prev.t === 'op' && prev.v === ')');
      const curStarts = cur.t === 'id' || cur.t === 'num' || (cur.t === 'op' && cur.v === '(');
      if (prevEnds && curStarts) {
        expanded.push({ t: 'op', v: '*' });
      }
    }
    expanded.push(cur);
  }
  return expanded;
}

function evalAst(node: Ast, env: Record<string, number>): number {
  switch (node.kind) {
    case 'num':
      return node.val;
    case 'var':
      return env[node.name] ?? NaN;
    case 'neg':
      return -evalAst(node.arg, env);
    case 'call':
      return FUNCS[node.fn](evalAst(node.arg, env));
    case 'bin': {
      const l = evalAst(node.left, env);
      const r = evalAst(node.right, env);
      switch (node.op) {
        case '+': return l + r;
        case '-': return l - r;
        case '*': return l * r;
        case '/': return l / r;
        case '^': return Math.pow(l, r);
      }
    }
  }
}

export function parseExpression(input: string): ParsedExpression | ExpressionError {
  const trimmed = input.trim().replace(/^[a-zA-Z]\w*\s*(\(\s*[a-zA-Z]\w*\s*\))?\s*=\s*/, '');
  if (!trimmed) return { ok: false, error: 'Bitte eine Formel eingeben.' };
  const toks = tokenize(trimmed);
  if (typeof toks === 'string') return { ok: false, error: toks };
  if (!toks.length) return { ok: false, error: 'Bitte eine Formel eingeben.' };

  let pos = 0;
  const vars = new Set<string>();
  const peek = (): Token | undefined => toks[pos];
  const consume = (): Token => toks[pos++];

  function parseAdd(): Ast {
    let left = parseMul();
    while (peek()?.t === 'op' && (peek()!.v === '+' || peek()!.v === '-')) {
      const op = consume().v as '+' | '-';
      left = { kind: 'bin', op, left, right: parseMul() };
    }
    return left;
  }

  function parseMul(): Ast {
    let left = parsePow();
    while (peek()?.t === 'op' && (peek()!.v === '*' || peek()!.v === '/')) {
      const op = consume().v as '*' | '/';
      left = { kind: 'bin', op, left, right: parsePow() };
    }
    return left;
  }

  function parsePow(): Ast {
    let base = parseUnary();
    if (peek()?.t === 'op' && peek()!.v === '^') {
      consume();
      base = { kind: 'bin', op: '^', left: base, right: parsePow() };
    }
    return base;
  }

  function parseUnary(): Ast {
    if (peek()?.t === 'op' && peek()!.v === '+') {
      consume();
      return parseUnary();
    }
    if (peek()?.t === 'op' && peek()!.v === '-') {
      consume();
      return { kind: 'neg', arg: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary(): Ast {
    const tk = peek();
    if (!tk) throw new Error('Unerwartetes Ende der Formel.');
    if (tk.t === 'num') {
      consume();
      return { kind: 'num', val: tk.v };
    }
    if (tk.t === 'op' && tk.v === '(') {
      consume();
      const inner = parseAdd();
      if (peek()?.t !== 'op' || peek()!.v !== ')') throw new Error('Schließende Klammer ) fehlt.');
      consume();
      return inner;
    }
    if (tk.t === 'id') {
      consume();
      const name = tk.v;
      if (FUNCS[name]) {
        if (peek()?.t !== 'op' || peek()!.v !== '(') throw new Error(`Nach ${name} fehlt eine Klammer (.`);
        consume();
        const arg = parseAdd();
        if (peek()?.t !== 'op' || peek()!.v !== ')') throw new Error(`Schließende Klammer ) nach ${name} fehlt.`);
        consume();
        return { kind: 'call', fn: name, arg };
      }
      if (name in CONSTS) return { kind: 'num', val: CONSTS[name] };
      vars.add(name);
      return { kind: 'var', name };
    }
    throw new Error(`Unerwartetes Zeichen „${tk.v}“.`);
  }

  try {
    const ast = parseAdd();
    if (pos < toks.length) return { ok: false, error: 'Unerwartetes Zeichen am Ende der Formel.' };
    return {
      ok: true,
      variables: Array.from(vars),
      eval: (env) => evalAst(ast, env),
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message || 'Formel nicht verstanden.' };
  }
}
