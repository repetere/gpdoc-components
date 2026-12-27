import stringWidth from 'string-width';
import { validUnicode } from './errors.js';
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const printableAscii = /^[\x20-\x7e]*$/;
export type OffsetIndex = readonly number[] | Readonly<{ ascii: true; length: number }>;
// @spec CLI-TERMINAL-014, CLI-TERMINAL-015, CLI-TERMINAL-093
export function sourceOffsets(text: string): OffsetIndex {
  if (/^[\x00-\x7f]*$/.test(text) && !text.includes('\r\n')) return Object.freeze({ ascii: true, length: text.length + 1 });
  return Object.freeze(graphemeOffsets(text));
}
// Same indexed-read semantics as an array; internal callers bound their index.
export function offsetAt(index: OffsetIndex, position: number): number {
  return ('ascii' in index ? Number.isInteger(position) && position >= 0 && position < index.length ? position : undefined : index[position])!;
}
// @spec CLI-TERMINAL-015, CLI-TERMINAL-075, CLI-TERMINAL-091, CLI-TERMINAL-092
export function* displaySegments(text: string): Generator<string> {
  if (text.length === 1) { yield text; return; }
  if (printableAscii.test(text)) { yield* text; return; }
  for (const { segment } of segmenter.segment(text)) yield segment;
}

// @spec CLI-TERMINAL-015, CLI-TERMINAL-075, CLI-TERMINAL-076
export function graphemeOffsets(text: string): number[] {
  if (!validUnicode(text)) return [];
  if (/^[\x00-\x7f]*$/.test(text)) {
    let pairs = 0;
    for (let i = 0; i < text.length - 1; i++) if (text[i] === '\r' && text[i + 1] === '\n') { pairs++; i++; }
    // Exact capacity avoids retaining each geometrically grown backing store
    // while rebuilding a near-limit index after an edit.
    const offsets = new Array<number>(text.length - pairs + 1); offsets[0] = 0;
    let cursor = 1;
    for (let i = 0; i < text.length; i++) { if (text[i] === '\r' && text[i + 1] === '\n') i++; offsets[cursor++] = i + 1; }
    return offsets;
  }
  const offsets = [0];
  for (const { index, segment } of segmenter.segment(text)) offsets.push(index + segment.length);
  return offsets;
}
export function boundaryIndex(offsets: OffsetIndex, offset: number): number {
  if ('ascii' in offsets) return offset > 0 ? Math.min(offsets.length - 1, Math.ceil(offset)) : 0;
  let low = 0, high = offsets.length - 1;
  while (low < high) { const middle = (low + high) >>> 1; if (offsets[middle] < offset) low = middle + 1; else high = middle; }
  return low;
}
export const snap = (offsets: OffsetIndex, offset: number) => offsetAt(offsets, boundaryIndex(offsets, Math.max(0, Math.min(offset, offsetAt(offsets, offsets.length - 1) ?? 0))));
// @spec CLI-TERMINAL-015, CLI-TERMINAL-022, CLI-TERMINAL-092, CLI-TERMINAL-093
export function lineOffsets(text: string): number[] {
  const lines = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines.push(i + 1);
  return lines;
}
export function lineAt(lines: number[], offset: number): number { const i = boundaryIndex(lines, offset); return lines[i] > offset ? Math.max(0, i - 1) : i; }
// @spec CLI-TERMINAL-068, CLI-TERMINAL-075, CLI-TERMINAL-076
export function printable(grapheme: string, column = 0): { text: string; width: number } {
  // Avoid ICU allocation for known cell widths. Combined characters, controls,
  // empty strings and non-box Unicode retain their existing handling.
  if (grapheme.length && printableAscii.test(grapheme)) return { text: grapheme, width: grapheme.length };
  if (grapheme.length === 1) {
    const code = grapheme.charCodeAt(0);
    if (code >= 0x2500 && code <= 0x257f) return { text: grapheme, width: 1 };
  }
  if (grapheme === '\t') { const width = 4 - column % 4; return { text: ' '.repeat(width), width }; }
  const escaped = grapheme.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    (character) => '\\u' + character.codePointAt(0)!.toString(16).padStart(4, '0'));
  const width = stringWidth(escaped, { ambiguousIsNarrow: true });
  return width === 0 ? { text: '◌' + escaped, width: 1 } : { text: escaped, width };
}
export function sanitize(text: unknown): string {
  if (typeof text !== 'string') return '';
  let result = ''; for (const { segment } of segmenter.segment(text)) result += printable(segment).text; return result;
}
export function displayColumn(text: string, start: number, end: number): number {
  let column = 0;
  for (const { segment } of segmenter.segment(text.slice(start, end))) column += printable(segment, column).width;
  return column;
}
export function atColumn(text: string, start: number, end: number, desired: number): number {
  let column = 0, answer = start;
  for (const { index, segment } of segmenter.segment(text.slice(start, end))) {
    const width = printable(segment, column).width;
    if (column + width / 2 > desired) break;
    column += width; answer = start + index + segment.length;
    if (column >= desired) break;
  }
  return answer;
}
