import { fail, ok, validUnicode, type Result } from './errors.js';
const symbols: Record<string, string> = Object.freeze({ alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Omega: 'Ω', times: '×', cdot: '·', leq: '≤', geq: '≥', neq: '≠', infty: '∞' });
const scripts = { '^': '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻', '_': '₀₁₂₃₄₅₆₇₈₉₊₋' };
// @spec CLI-TERMINAL-058, CLI-TERMINAL-090
export function renderFormula(source: unknown): Result<{ text: string }> {
  if (!validUnicode(source)) return fail('RENDER_UNAVAILABLE');
  if (Buffer.byteLength(source) > 8192) return fail('RENDER_LIMIT');
  let cursor = 0;
  const whitespace = () => { while (/\s/.test(source[cursor] ?? '') && cursor < source.length) cursor++; };
  const group = (depth: number): string => {
    whitespace();
    if (source[cursor++] !== '{' || depth >= 16) throw new Error();
    const content = expression(depth + 1, '}');
    if (source[cursor++] !== '}') throw new Error();
    return content;
  };
  const expression = (depth: number, closing = ''): string => {
    let output = '', hasAtom = false, atomStart = 0, compound = false, applied = '';
    const atom = (text: string, complex = false) => { atomStart = output.length; output += text; compound = complex; applied = ''; hasAtom = true; };
    while (cursor < source.length && !(closing && source[cursor] === closing)) {
      const token = source[cursor];
      if (/[A-Za-z0-9]/.test(token)) { atom(token); cursor++; }
      else if (/[\s+\-=,.]/.test(token)) { output += token; cursor++; if (!/\s/.test(token)) hasAtom = false; }
      else if (token === '(') { if (depth >= 16) throw new Error(); cursor++; const inner = expression(depth + 1, ')'); if (source[cursor++] !== ')') throw new Error(); atom('(' + inner + ')'); }
      else if (token === '{') atom('(' + group(depth) + ')');
      else if (token === '\\') {
        const match = /^\\([A-Za-z]+)/.exec(source.slice(cursor));
        if (!match) throw new Error(); cursor += match[0].length;
        const command = match[1];
        if (command === 'frac') { const a = group(depth), b = group(depth); atom(`(${a})/(${b})`, true); }
        else if (command === 'sqrt') atom(`√(${group(depth)})`);
        else if (Object.hasOwn(symbols, command)) { atom(symbols[command]); if (['times', 'cdot', 'leq', 'geq', 'neq'].includes(command)) hasAtom = false; }
        else throw new Error();
      } else if (token === '^' || token === '_') {
        if (!hasAtom || applied.includes(token)) throw new Error(); cursor++;
        let digits = '';
        if (source[cursor] === '{') {
          if (depth >= 16) throw new Error(); cursor++;
          while (cursor < source.length && source[cursor] !== '}') digits += source[cursor++];
          if (source[cursor++] !== '}') throw new Error();
        } else digits = source[cursor++] ?? '';
        if (!/^[0-9+-]+$/.test(digits)) throw new Error();
        if (compound) { output = output.slice(0, atomStart) + '(' + output.slice(atomStart) + ')'; compound = false; }
        output += [...digits].map((digit) => scripts[token]['0123456789+-'.indexOf(digit)]).join('');
        applied += token;
      } else throw new Error();
    }
    return output;
  };
  try { const text = expression(0); return cursor === source.length && source.trim() ? ok({ text }) : fail('RENDER_UNAVAILABLE'); }
  catch { return fail('RENDER_UNAVAILABLE'); }
}
