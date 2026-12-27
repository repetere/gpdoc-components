import { matchingMarkdown, type ParsedMarkdown } from './markdown.js';
import { matchingPendingMarkdown } from './pending-markdown.js';
import { validUnicode } from './errors.js';
export type MediaPresentation = { kind: 'png'; rows: { text: string; foreground: string; background: string }[][] }
  | { kind: 'formula' | 'diagram'; text: string } | { kind: 'fallback'; reason: 'unsupported' | 'permission' | 'limits' | 'updating' };
export type MediaView = Readonly<{ width: number; height: number; version: number; get: (offset: number) => MediaPresentation | undefined }>;
export type FormulaRecord = readonly [string, Readonly<{ kind: 'formula'; text: string }>];
const issued = new WeakMap<MediaView, { tree: ParsedMarkdown; text: string }>();
function formulaAt(tree: ParsedMarkdown, offset: number): string | undefined {
  let node = tree.root;
  for (let depth = 0; depth <= 128; depth++) {
    if (node.position.start.offset > offset || node.position.end.offset <= offset) return undefined;
    if (node.position.start.offset === offset && (node.type === 'math' || node.type === 'inlineMath')) return node.value;
    const children = node.children ?? [];
    let low = 0, high = children.length;
    while (low < high) { const middle = (low + high) >>> 1; if (children[middle].position.end.offset <= offset) low = middle + 1; else high = middle; }
    if (!children[low]) return undefined;
    node = children[low];
  }
  return undefined;
}
// Internal admission only; not exported from the packed engine entry point.
// @spec CLI-TERMINAL-027, CLI-TERMINAL-084, CLI-TERMINAL-085, CLI-TERMINAL-089, CLI-TERMINAL-124
export function issueMediaView(tree: ParsedMarkdown | null, text: string, version: number, width: number, height: number, records: [number, MediaPresentation][], formulas: FormulaRecord[] = [], limits?: readonly [number, number]): MediaView | undefined {
  const ready = matchingMarkdown(tree, text, version);
  if ((!ready && (!matchingPendingMarkdown(tree, text, version) || records.length !== 0)) || !tree || records.length > 16 || formulas.length > 16 || !Number.isInteger(width) || width < 2 || width > 240 || !Number.isInteger(height) || height < 1 || height > 117) return undefined;
  try {
    if (limits && (!ready || limits.length !== 2 || !limits.every(Number.isSafeInteger) || limits[0] < 0 || limits[0] > limits[1] || limits[1] > text.length)) return undefined;
    const rejected = limits ? Object.freeze([...limits]) : undefined, capacity = Object.freeze({ kind: 'fallback', reason: 'limits' } as const);
    let bytes = 0;
    const reusable = new Map<string, MediaPresentation>();
    for (const [source, record] of formulas) {
      if (!validUnicode(source) || Buffer.byteLength(source) > 8192 || reusable.has(source) || !Object.isFrozen(record)
        || Object.values(Object.getOwnPropertyDescriptors(record)).some(field => !Object.hasOwn(field, 'value'))
        || record.kind !== 'formula' || !validUnicode(record.text) || record.text.length > 65536
        || (bytes += (source.length + record.text.length) * 2 + 256) > 128 * 1024) return undefined;
      reusable.set(source, Object.freeze({ kind: 'formula', text: record.text }));
    }
    const owned = new Map<number, MediaPresentation>();
    for (const [offset, record] of records) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length || owned.has(offset)) return undefined;
      if (!Object.isFrozen(record) || Object.values(Object.getOwnPropertyDescriptors(record)).some((field) => !Object.hasOwn(field,'value'))) return undefined;
      let value: MediaPresentation;
      if (record.kind === 'png') {
        if (!Array.isArray(record.rows) || !Object.isFrozen(record.rows) || !record.rows.length || record.rows.length > height || Reflect.ownKeys(record.rows).length !== record.rows.length+1) return undefined;
        for (const row of record.rows) {
          if (!Array.isArray(row) || !Object.isFrozen(row) || !row.length || row.length > width || Reflect.ownKeys(row).length !== row.length+1 || (bytes += row.length * 128) > 4 * 1048576) return undefined;
          for (const cell of row) {
            if (!Object.isFrozen(cell) || Reflect.ownKeys(cell).length !== 3 || Object.values(Object.getOwnPropertyDescriptors(cell)).some((field) => !Object.hasOwn(field,'value'))
              || cell.text !== '▀' || !/^#[\da-f]{6}$/i.test(cell.foreground) || !/^#[\da-f]{6}$/i.test(cell.background)) return undefined;
          }
        }
        // Reuse the worker-admitted, deeply frozen owned cells. Multiple view
        // handles cannot duplicate the accounted presentation storage.
        value = { kind: 'png', rows: record.rows };
      } else if (record.kind === 'formula' || record.kind === 'diagram') {
        if (!validUnicode(record.text) || record.text.length > 65536 || (bytes += record.text.length * 2) > 4 * 1048576) return undefined;
        value = { kind: record.kind, text: record.text };
      } else if (record.kind === 'fallback' && ['unsupported','permission','limits','updating'].includes(record.reason)) value = {kind:'fallback',reason:record.reason};
      else return undefined;
      owned.set(offset, Object.freeze(value));
    }
    const view = Object.freeze({ width, height, version, get: (offset: number) => {
      const source = reusable.size || rejected ? formulaAt(tree, offset) : undefined;
      return (source === undefined ? undefined : reusable.get(source)) ?? owned.get(offset)
        ?? (source !== undefined && rejected && offset >= rejected[0] && offset <= rejected[1] ? capacity : undefined);
    } });
    issued.set(view, { tree, text }); return view;
  } catch { return undefined; }
}
export function matchingMedia(view: unknown, tree: ParsedMarkdown | null, text: string, version: number, width: number, height: number): view is MediaView {
  if (!view || typeof view !== 'object') return false;
  const source = issued.get(view as MediaView), candidate = view as MediaView;
  return !!source && source.tree === tree && source.text === text && candidate.version === version && candidate.width === width && candidate.height === height;
}
