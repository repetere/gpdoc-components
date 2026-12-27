import type { Node } from './markdown.js';
export type SyntaxStyle = 'code-keyword' | 'code-string' | 'code-number' | 'code-comment';
type Highlight = Readonly<{ start: number; end: number; style: SyntaxStyle }>;
type Language = 'js' | 'json' | 'python' | 'shell' | 'sql';
const aliases: Record<string, Language> = { javascript: 'js', js: 'js', jsx: 'js', typescript: 'js', ts: 'js', tsx: 'js', json: 'json', python: 'python', py: 'python', shell: 'shell', bash: 'shell', sh: 'shell', zsh: 'shell', sql: 'sql' };
const keywords = {
  js: new Set('as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while with yield'.split(' ')),
  json: new Set(['true', 'false', 'null']),
  python: new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' ')),
  shell: new Set('if then else elif fi for while until do done case esac in function select time export local readonly return'.split(' ')),
  sql: new Set('select from where as and or not null true false join inner outer left right full on group by order asc desc limit offset having distinct union all insert into values update set delete create alter drop table index primary key foreign references begin commit rollback case when then else end is in like exists count sum avg min max'.split(' ')),
};
const empty: readonly Highlight[] = Object.freeze([]);
const cache = new WeakMap<Node, { source: string; spans: readonly Highlight[] }>();
const identifier = (character: string) => !!character && (/[\w$]/.test(character) || character.charCodeAt(0) >= 128);

// @spec CLI-TERMINAL-049, CLI-TERMINAL-028, CLI-TERMINAL-075
export function codeHighlights(source: string, node: Node): readonly Highlight[] {
  if (typeof source !== 'string' || !node || node.type !== 'code' || typeof node.lang !== 'string') return empty;
  const start = node.position?.start?.offset, end = node.position?.end?.offset, alias = node.lang.toLowerCase();
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > source.length || end <= start || end - start > 65536 || !Object.hasOwn(aliases, alias)) return empty;
  const existing = cache.get(node); if (existing?.source === source) return existing.spans;
  const language = aliases[alias], raw = source.slice(start, end);
  // Find the first terminator before matching the fence. Overlapping fence/info
  // quantifiers can backtrack quadratically on an unterminated opening line.
  const firstBreak = raw.search(/[\r\n]/);
  if (firstBreak < 0 || raw[firstBreak] === '\r' && raw[firstBreak + 1] !== '\n') return empty;
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
  if (!opening) return empty;
  const bodyStart = start + firstBreak + (raw[firstBreak] === '\r' ? 2 : 1);
  let bodyEnd = end;
  const lastLine = source.lastIndexOf('\n', end - 1) + 1;
  const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(source.slice(lastLine, end));
  if (lastLine >= bodyStart && closing && closing[1][0] === opening[1][0] && closing[1].length >= opening[1].length) bodyEnd = lastLine;
  // Containers/deindentation need a separate mapping; never guess offsets.
  const content = source.slice(bodyStart, bodyEnd), limit = content.length;
  const body = content.replace(/\r\n/g, '\n').replace(/\n$/, '');
  if (typeof node.value !== 'string' || body !== node.value.replace(/\r\n/g, '\n')) return empty;
  const spans: Highlight[] = [];
  const add = (start: number, end: number, style: SyntaxStyle) => spans.push(Object.freeze({ start: start + bodyStart, end: end + bodyStart, style }));
  const number = /(?:0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?:n)?/y;
  for (let i = 0; i < limit;) {
    const begin = i, character = content[i], pair = content.slice(i, i + 2);
    if ((language === 'js' && pair === '//') || (language === 'sql' && pair === '--') || (['python', 'shell'].includes(language) && character === '#')) {
      const lineEnd = content.indexOf('\n', i); i = lineEnd < 0 ? limit : lineEnd; add(begin, i, 'code-comment'); continue;
    }
    if (['js', 'sql'].includes(language) && pair === '/*') {
      const close = content.indexOf('*/', i + 2); i = close < 0 ? limit : close + 2; add(begin, i, 'code-comment'); continue;
    }
    if (character === '"' || character === "'" && language !== 'json' || character === '`' && language === 'js') {
      const delimiter = language === 'python' && content.slice(i, i + 3) === character.repeat(3) ? character.repeat(3) : character;
      i += delimiter.length;
      while (i < limit) {
        if (content[i] === '\\' && language !== 'sql' && !(language === 'shell' && character === "'")) { i = Math.min(i + 2, limit); continue; }
        if (content.startsWith(delimiter, i)) {
          i += delimiter.length;
          if (language === 'sql' && content.startsWith(delimiter, i)) { i++; continue; }
          break;
        }
        i++;
      }
      add(begin, i, 'code-string'); continue;
    }
    if (/\d/.test(character) || character === '.' && /\d/.test(content[i + 1] ?? '')) {
      number.lastIndex = i; const matched = number.exec(content);
      if (matched) { i += matched[0].length; add(begin, i, 'code-number'); continue; }
    }
    if (identifier(character)) {
      while (i < limit && identifier(content[i])) i++;
      const word = content.slice(begin, i), lookup = language === 'sql' ? word.toLowerCase() : word;
      if (keywords[language].has(lookup)) add(begin, i, 'code-keyword');
      continue;
    }
    i++;
  }
  Object.freeze(spans); cache.set(node, { source, spans }); return spans;
}
