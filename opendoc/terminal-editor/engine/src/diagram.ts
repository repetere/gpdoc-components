import stringWidth from 'string-width';
import { fail, ok, validUnicode, type Result } from './errors.js';
import { sanitize } from './unicode.js';
type Diagram = { lines: string[]; nodes: string[]; edges: { from: string; to: string }[]; direction: 'TD' | 'LR' };
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
function box(label: string, width: number, unicode: boolean): string[] {
  const rows: string[] = []; let row = '', used = 0;
  for (const { segment } of segmenter.segment(label)) {
    const size = stringWidth(segment);
    if (used + size > width - 2) { rows.push(row); row = ''; used = 0; }
    row += segment; used += size;
  }
  if (row || !rows.length) rows.push(row);
  const inner = Math.max(1, ...rows.map((line) => stringWidth(line)));
  return [(unicode ? '┌' : '+') + (unicode ? '─' : '-').repeat(inner) + (unicode ? '┐' : '+'), ...rows.map((line) => (unicode ? '│' : '|') + line + ' '.repeat(inner - stringWidth(line)) + (unicode ? '│' : '|')), (unicode ? '└' : '+') + (unicode ? '─' : '-').repeat(inner) + (unicode ? '┘' : '+')];
}
// @spec CLI-TERMINAL-056, CLI-TERMINAL-057, CLI-TERMINAL-090
export function renderDiagram(source: unknown, options: { width: number; unicode?: boolean }): Result<Diagram> {
  if (!validUnicode(source) || !Number.isInteger(options?.width) || options.width < 4 || options.width > 240) return fail('RENDER_UNAVAILABLE');
  if (Buffer.byteLength(source) > 8192) return fail('RENDER_LIMIT');
  const statements = source.split(/[;\r\n]+/).map((part) => part.trim()).filter(Boolean), heading = /^(?:flowchart|graph)\s+(TD|LR)$/.exec(statements.shift() ?? '');
  if (!heading) return fail('RENDER_UNAVAILABLE');
  const nodes = new Map<string, { label: string; declared: boolean; order: number }>(), edges: Diagram['edges'] = [], pairs = new Set<string>();
  const node = (id: string, label?: string) => {
    if (label !== undefined && (!label.trim() || /[<>\[\]{}\\`"\u0000-\u001f\u007f-\u009f]/.test(label))) throw new Error();
    const current = nodes.get(id);
    if (!current) { if (nodes.size >= 32) throw new Error(); nodes.set(id, { label: label ?? id, declared: label !== undefined, order: nodes.size }); }
    else if (label !== undefined) { if (current.declared && current.label !== label) throw new Error(); current.label = label; current.declared = true; }
  };
  try {
    for (const statement of statements) {
      const edge = /^([A-Za-z0-9_]+)\s*-->\s*([A-Za-z0-9_]+)$/.exec(statement);
      if (edge) {
        node(edge[1]); node(edge[2]);
        const pair = edge[1] + ':' + edge[2];
        if (!pairs.has(pair)) { if (edges.length >= 64) throw new Error(); edges.push({ from: edge[1], to: edge[2] }); pairs.add(pair); }
      } else {
        const declaration = /^([A-Za-z0-9_]+)(?:\[([^\]]*)\])?$/.exec(statement);
        if (!declaration) throw new Error(); node(declaration[1], declaration[2]);
      }
    }
    if (!nodes.size) throw new Error();
    const degree = new Map([...nodes.keys()].map((id) => [id, 0]));
    for (const edge of edges) degree.set(edge.to, degree.get(edge.to)! + 1);
    const available = [...nodes.keys()].filter((id) => degree.get(id) === 0), ordered: string[] = [];
    while (available.length) {
      available.sort((a, b) => nodes.get(a)!.order - nodes.get(b)!.order);
      const next = available.shift()!; ordered.push(next);
      for (const edge of edges.filter((edge) => edge.from === next)) { degree.set(edge.to, degree.get(edge.to)! - 1); if (degree.get(edge.to) === 0) available.push(edge.to); }
    }
    if (ordered.length !== nodes.size) throw new Error();
    const unicode = options.unicode !== false, direction = heading[1] as 'TD' | 'LR', lines: string[] = [];
    // Boxes identify nodes; explicit edge rows preserve all branches without
    // inventing connections between adjacent nodes in the topological order.
    const boxes = ordered.map((id) => box(sanitize(`${id}: ${nodes.get(id)!.label}`), options.width, unicode));
    if (direction === 'TD') for (const nodeBox of boxes) lines.push(...nodeBox);
    else {
      let batch: string[][] = [], used = 0;
      const flush = () => {
        for (let row = 0; row < Math.max(0, ...batch.map((nodeBox) => nodeBox.length)); row++) lines.push(batch.map((nodeBox) => nodeBox[row] ?? ' '.repeat(stringWidth(nodeBox[0]))).join(' '));
        batch = []; used = 0;
      };
      for (const nodeBox of boxes) { const size = stringWidth(nodeBox[0]); if (used && used + 1 + size > options.width) flush(); if (used) used++; batch.push(nodeBox); used += size; }
      flush();
    }
    for (const edge of edges) {
      const label = sanitize(`${edge.from} ${unicode ? direction === 'TD' ? '↓' : '→' : '->'} ${edge.to}`);
      for (let offset = 0; offset < label.length; offset += options.width) lines.push(label.slice(offset, offset + options.width));
    }
    return ok({ lines, nodes: ordered, edges, direction });
  } catch { return fail('RENDER_UNAVAILABLE'); }
}
