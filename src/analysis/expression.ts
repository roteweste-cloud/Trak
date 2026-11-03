/**
 * Formelparser für eigene Spalten, Plot-Funktion und eigene Fits.
 *
 * Schreibweise wie im Unterricht: Dezimalkomma (0,5), Potenz mit ^, Funktionsargumente mit ;
 * (max(a;b)). Mal darf entfallen: 2t, 3(x+1), a t.
 */

export type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] };

export type ParseResult =
  | { ok: true; ast: Node; variables: string[] }
  | { ok: false; error: string };

const CONSTANTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E };

const FUNCTIONS: Record<string, { arity: number; f: (...a: number[]) => number }> = {
  sin: { arity: 1, f: Math.sin },
  cos: { arity: 1, f: Math.cos },
  tan: { arity: 1, f: Math.tan },
  asin: { arity: 1, f: Math.asin },
  acos: { arity: 1, f: Math.acos },
  atan: { arity: 1, f: Math.atan },
  atan2: { arity: 2, f: Math.atan2 },
  sinh: { arity: 1, f: Math.sinh },
  cosh: { arity: 1, f: Math.cosh },
  tanh: { arity: 1, f: Math.tanh },
  sqrt: { arity: 1, f: Math.sqrt },
  exp: { arity: 1, f: Math.exp },
  ln: { arity: 1, f: Math.log },
  log: { arity: 1, f: Math.log10 },
  abs: { arity: 1, f: Math.abs },
  sign: { arity: 1, f: Math.sign },
  floor: { arity: 1, f: Math.floor },
  ceil: { arity: 1, f: Math.ceil },
  min: { arity: 2, f: Math.min },
  max: { arity: 2, f: Math.max },
};

type Token =
  | { t: 'num'; v: number; pos: number }
  | { t: 'id'; v: string; pos: number }
  | { t: 'op'; v: string; pos: number };

class ParseError extends Error {}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n') {
      i++;
      continue;
    }
    if ((c >= '0' && c <= '9') || c === ',' || c === '.') {
      const start = i;
      let seenSep = false;
      while (i < src.length) {
        const d = src[i];
        if (d >= '0' && d <= '9') i++;
        else if ((d === ',' || d === '.') && !seenSep) {
          seenSep = true;
          i++;
        } else break;
      }
      // Exponent: 1e-3 (nur wenn eine Ziffer folgt, sonst ist e die Eulersche Zahl)
      if ((src[i] === 'e' || src[i] === 'E') && /^[+-]?\d/.test(src.slice(i + 1))) {
        i++;
        if (src[i] === '+' || src[i] === '-') i++;
        while (i < src.length && src[i] >= '0' && src[i] <= '9') i++;
      }
      const text = src.slice(start, i).replace(',', '.');
      const v = Number(text);
      if (!Number.isFinite(v)) throw new ParseError(`Die Zahl „${src.slice(start, i)}“ ist ungültig.`);
      out.push({ t: 'num', v, pos: start });
      continue;
    }
    if (/[\p{L}_]/u.test(c)) {
      const start = i;
      i++;
      while (i < src.length && /[\p{L}\p{N}_]/u.test(src[i])) i++;
      out.push({ t: 'id', v: src.slice(start, i), pos: start });
      continue;
    }
    if ('+-*/^();·×÷−'.includes(c)) {
      const map: Record<string, string> = { '·': '*', '×': '*', '÷': '/', '−': '-' };
      out.push({ t: 'op', v: map[c] ?? c, pos: i });
      i++;
      continue;
    }
    throw new ParseError(`Das Zeichen „${c}“ verstehe ich nicht.`);
  }
  return out;
}

class Parser {
  private p = 0;
  readonly vars = new Set<string>();
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.p];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return !!t && t.t === 'op' && t.v === v;
  }

  parse(): Node {
    if (this.tokens.length === 0) throw new ParseError('Die Formel ist leer.');
    const n = this.sum();
    const t = this.peek();
    if (t) throw new ParseError(t.t === 'op' && t.v === ')' ? 'Zu viele schließende Klammern.' : `Unerwartet: „${t.v}“.`);
    return n;
  }

  private sum(): Node {
    let a = this.product();
    for (;;) {
      if (this.isOp('+')) {
        this.p++;
        a = { k: 'bin', op: '+', a, b: this.product() };
      } else if (this.isOp('-')) {
        this.p++;
        a = { k: 'bin', op: '-', a, b: this.product() };
      } else return a;
    }
  }

  private startsFactor(): boolean {
    const t = this.peek();
    if (!t) return false;
    if (t.t === 'num' || t.t === 'id') return true;
    return t.t === 'op' && t.v === '(';
  }

  private product(): Node {
    let a = this.unary();
    for (;;) {
      if (this.isOp('*')) {
        this.p++;
        a = { k: 'bin', op: '*', a, b: this.unary() };
      } else if (this.isOp('/')) {
        this.p++;
        a = { k: 'bin', op: '/', a, b: this.unary() };
      } else if (this.startsFactor()) {
        // Mal weggelassen: 2t, 3(x+1), a t
        a = { k: 'bin', op: '*', a, b: this.unary() };
      } else return a;
    }
  }

  private unary(): Node {
    if (this.isOp('-')) {
      this.p++;
      return { k: 'neg', a: this.unary() };
    }
    if (this.isOp('+')) {
      this.p++;
      return this.unary();
    }
    return this.power();
  }

  private power(): Node {
    const base = this.atom();
    if (this.isOp('^')) {
      this.p++;
      // rechtsassoziativ, Exponent darf ein Vorzeichen haben: t^-2
      const exp = this.isOp('-') ? (this.p++, { k: 'neg', a: this.power() } as Node) : this.power();
      return { k: 'bin', op: '^', a: base, b: exp };
    }
    return base;
  }

  private atom(): Node {
    const t = this.peek();
    if (!t) throw new ParseError('Die Formel endet zu früh.');
    if (t.t === 'num') {
      this.p++;
      return { k: 'num', v: t.v };
    }
    if (t.t === 'id') {
      this.p++;
      const lower = t.v.toLowerCase();
      if (this.isOp('(') && FUNCTIONS[lower]) {
        this.p++;
        const args: Node[] = [];
        if (!this.isOp(')')) {
          args.push(this.sum());
          while (this.isOp(';')) {
            this.p++;
            args.push(this.sum());
          }
        }
        if (!this.isOp(')')) throw new ParseError(`Bei ${t.v}( fehlt die schließende Klammer.`);
        this.p++;
        const spec = FUNCTIONS[lower];
        if (args.length !== spec.arity) {
          throw new ParseError(
            spec.arity === 2
              ? `${t.v} braucht zwei Werte, getrennt mit Semikolon, z. B. ${t.v}(a;b).`
              : `${t.v} braucht genau einen Wert.`,
          );
        }
        return { k: 'call', fn: lower, args };
      }
      if (lower in CONSTANTS && !this.isOp('(')) return { k: 'num', v: CONSTANTS[lower] };
      if (FUNCTIONS[lower] && !this.isOp('(')) throw new ParseError(`Nach ${t.v} fehlt die Klammer, z. B. ${t.v}(x).`);
      this.vars.add(t.v);
      return { k: 'var', name: t.v };
    }
    if (t.v === '(') {
      this.p++;
      const n = this.sum();
      if (!this.isOp(')')) throw new ParseError('Eine Klammer wird nicht geschlossen.');
      this.p++;
      return n;
    }
    throw new ParseError(`Unerwartet: „${t.v}“.`);
  }
}

export function parseExpression(src: string): ParseResult {
  try {
    const parser = new Parser(tokenize(src));
    const ast = parser.parse();
    return { ok: true, ast, variables: [...parser.vars] };
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, error: err.message };
    throw err;
  }
}

export type CompiledFn = (values: ArrayLike<number>) => number;

/** Übersetzt den Baum in eine Funktion. `order` legt fest, welche Variable an welcher Stelle steht. */
export function compileExpression(ast: Node, order: string[]): CompiledFn {
  const index = new Map(order.map((n, i) => [n, i] as const));
  const build = (n: Node): CompiledFn => {
    switch (n.k) {
      case 'num': {
        const v = n.v;
        return () => v;
      }
      case 'var': {
        const i = index.get(n.name);
        if (i === undefined) return () => NaN;
        return (a) => a[i];
      }
      case 'neg': {
        const f = build(n.a);
        return (a) => -f(a);
      }
      case 'bin': {
        const f = build(n.a);
        const g = build(n.b);
        switch (n.op) {
          case '+':
            return (a) => f(a) + g(a);
          case '-':
            return (a) => f(a) - g(a);
          case '*':
            return (a) => f(a) * g(a);
          case '/':
            return (a) => f(a) / g(a);
          default:
            return (a) => Math.pow(f(a), g(a));
        }
      }
      case 'call': {
        const fn = FUNCTIONS[n.fn].f;
        const args = n.args.map(build);
        if (args.length === 1) {
          const f = args[0];
          return (a) => fn(f(a));
        }
        const [f, g] = args;
        return (a) => fn(f(a), g(a));
      }
    }
  };
  return build(ast);
}

/** Kurzform: Formel → Funktion mit benannten Variablen. */
export function compileFormula(
  src: string,
  order: string[],
): { ok: true; fn: CompiledFn; variables: string[] } | { ok: false; error: string } {
  const parsed = parseExpression(src);
  if (!parsed.ok) return parsed;
  const unknown = parsed.variables.filter((v) => !order.includes(v));
  void unknown;
  return { ok: true, fn: compileExpression(parsed.ast, order), variables: parsed.variables };
}

/** Zahl mit Dezimalkomma oder -punkt lesen. NaN bei ungültiger Eingabe. */
export function parseNumber(text: string): number {
  const t = text.trim().replace(/\s/g, '').replace('−', '-').replace(',', '.');
  if (t === '' || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return NaN;
  return Number(t);
}
