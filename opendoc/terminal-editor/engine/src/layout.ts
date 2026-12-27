import { decodeNamedCharacterReference } from 'decode-named-character-reference';
import { decodeNumericCharacterReference } from 'micromark-util-decode-numeric-character-reference';
import { fail, ok, type Result } from './errors.js';
import { validDraft, type Draft, type Presentation } from './model.js';
import { boundaryIndex, offsetAt, type OffsetIndex, printable, sanitize, lineAt, displaySegments } from './unicode.js';
import { matchingMarkdown, type Node, type ParsedMarkdown } from './markdown.js';
import { matchingPendingMarkdown } from './pending-markdown.js';
import { matchingMedia, type MediaPresentation, type MediaView } from './media-view.js';
import { imagePlaceholder } from './renderers.js';
import { codeHighlights, type SyntaxStyle } from './syntax.js';
export type Style = 'text' | 'heading' | 'strong' | 'emphasis' | 'strike' | 'code' | 'muted' | 'link' | 'quote' | 'selected' | SyntaxStyle;
export type Span = { start: number; end: number };
export type Cell = { text: string; source: Span; mapping: 'literal' | 'derived' | 'decoration'; style: Style; continuation?: boolean; selected?: boolean; selectionMarker?: boolean; foreground?: string; background?: string };
export type View = { width: number; height: number; mode: Presentation | 'source'; topSource: number; rowOffset?: number; unicode?: boolean; color?: boolean; media?: MediaView };
export type Viewport = { rows: Cell[][]; topSource: number; rowOffset: number; cursor: { row: number; column: number; source: number } | null; links: { source: Span; destination: string }[]; fallback: boolean };
type Token = Cell | { newline: true; source: Span } | { prefix: Cell[] } | { boundary: number };
type RenderView = View & { quoteDepth?: number };
const span = (node: Node): Span => ({ start: node.position.start.offset, end: node.position.end.offset });
const marker = (text: string, source: Span, style: Style = 'muted'): Cell => ({ text, source: { start: source.start, end: source.start }, mapping: 'decoration', style });
const line = (source: Span): Token => ({ newline: true, source });
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

// @spec CLI-TERMINAL-027, CLI-TERMINAL-068, CLI-TERMINAL-075, CLI-TERMINAL-076
function* literal(text: string, start: number, end: number, style: Style = 'text'): Generator<Token> {
  // ASCII literal tokens stream without a Unicode iterator. CRLF is the sole
  // paired ASCII grapheme; all other boundaries are single code units.
  if (/^[\x00-\x7f]*$/.test(text.slice(start, end))) {
    for (let index = start; index < end;) {
      const next = index + (text[index] === '\r' && text[index + 1] === '\n' && index + 1 < end ? 2 : 1);
      const segment = text.slice(index, next), source = { start: index, end: next };
      yield segment === '\n' || segment === '\r\n' ? line(source) : { text: segment, source, mapping: 'literal', style };
      index = next;
    }
    return;
  }
  for (const { index, segment } of segmenter.segment(text.slice(start, end))) {
    const source = { start: start + index, end: start + index + segment.length };
    yield segment === '\n' || segment === '\r\n' ? line(source) : { text: segment, source, mapping: 'literal', style };
  }
}
// @spec CLI-TERMINAL-049, CLI-TERMINAL-028
function* codeLiteral(text: string, node: Node, minimum: number, color: boolean): Generator<Token> {
  const range = span(node), highlights = color ? codeHighlights(text, node) : [];
  let index = 0;
  for (const token of literal(text, Math.max(range.start, minimum), range.end, 'code')) {
    if (!('source' in token)) { yield token; continue; }
    while (index < highlights.length && highlights[index].end <= token.source.start) index++;
    const highlight = highlights[index];
    yield highlight && 'text' in token && highlight.start <= token.source.start && highlight.end >= token.source.end
      ? { ...token, style: highlight.style } : token;
  }
}
function* decodedText(text: string, range: Span, style: Style, minimum = 0, quoteDepth = 0): Generator<Token> {
  let offset = range.start;
  while (offset < range.end) {
    const raw = text.slice(offset, Math.min(range.end, offset + 64));
    const escape = /^\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/.exec(raw);
    const entity = /^&(#x[\da-f]{1,6}|#\d{1,7}|[a-z][\da-z]+);/i.exec(raw);
    let value: string | undefined, length = 0;
    if (escape) { value = escape[1]; length = escape[0].length; }
    else if (entity) {
      if (entity[1][0] === '#') {
        value = entity[1][1]?.toLowerCase() === 'x' ? decodeNumericCharacterReference(entity[1].slice(2), 16) : decodeNumericCharacterReference(entity[1].slice(1), 10);
      } else value = decodeNamedCharacterReference(entity[1]) || undefined;
      length = entity[0].length;
    }
    if (value !== undefined) { if (offset + length > minimum) yield { text: value, source: { start: offset, end: offset + length }, mapping: 'derived', style }; offset += length; continue; }
    const newline = /^(\r\n|\n)/.exec(raw);
    if (newline) {
      if (offset + newline[0].length > minimum) yield line({ start: offset, end: offset + newline[0].length });
      offset += newline[0].length;
      for (let depth = 0; depth < quoteDepth; depth++) {
        const prefix = /^ {0,3}>[ \t]?/.exec(text.slice(offset, offset + 5));
        if (!prefix) break;
        offset += prefix[0].length;
      }
      continue;
    }
    // Stream through the next potential escape/entity rather than materialize a
    // whole paragraph's graphemes or cells.
    let stop = offset + 1;
    while (stop < range.end) {
      const code = text.charCodeAt(stop);
      if (code === 38 || code === 92 || code === 13 || code === 10) break;
      stop++;
    }
    if (stop > minimum) yield* literal(text, Math.max(offset, minimum), stop, style); offset = stop;
  }
}
function inlineText(node: Node): string {
  return typeof node.value === 'string' ? node.value : (node.children ?? []).map(inlineText).join('');
}
function* mediaTokens(result: MediaPresentation, source: Span): Generator<Token> {
  if (result.kind === 'png') {
    for (let y = 0; y < result.rows.length; y++) {
      if (y) yield line(source);
      for (const pixel of result.rows[y]) yield { ...marker(pixel.text, source), foreground: pixel.foreground, background: pixel.background };
    }
  } else if (result.kind !== 'fallback') {
    const lines = result.text.split('\n');
    for (let y = 0; y < lines.length; y++) { if (y) yield line(source); yield marker(lines[y], source, 'code'); }
  }
  yield { boundary: source.end };
}
function* inline(node: Node, text: string, tree: ParsedMarkdown, links: Viewport['links'], unicode: boolean, style: Style = 'text', minimum = 0, quoteDepth = 0, media?: View['media']): Generator<Token> {
  const source = span(node);
  if (source.end <= minimum) return;
  switch (node.type) {
    case 'text': yield* decodedText(text, source, style, minimum, quoteDepth); return;
    case 'emphasis': style = 'emphasis'; break;
    case 'strong': style = 'strong'; break;
    case 'delete': style = 'strike'; break;
    case 'inlineCode': {
      const delimiter = /^`+/.exec(text.slice(source.start, source.end))![0].length;
      let start = source.start + delimiter, end = source.end - delimiter;
      const inner = text.slice(start, end).replace(/\r\n|\r|\n/g, ' ');
      if (inner.startsWith(' ') && inner.endsWith(' ') && /[^ ]/.test(inner)) { start += text.slice(start, start + 2) === '\r\n' ? 2 : 1; end -= text.slice(end - 2, end) === '\r\n' ? 2 : 1; }
      for (const token of literal(text, Math.max(start, minimum), end, 'code')) yield 'newline' in token || ('text' in token && token.text === '\r') ? { text: ' ', source: token.source, mapping: 'derived', style: 'code' } : token;
      return;
    }
    case 'link': case 'linkReference': {
      const definition = node.type === 'linkReference' ? tree.definitions[node.identifier] : node;
      if (!definition || !/^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(definition.url)) { yield* literal(text, Math.max(source.start, minimum), source.end); return; }
      links.push({ source, destination: sanitize(definition.url) });
      for (const child of node.children ?? []) yield* inline(child, text, tree, links, unicode, 'link', minimum, quoteDepth, media);
      yield marker(unicode ? ' ↗' : ' [link]', source, 'link'); return;
    }
    case 'image': case 'imageReference': {
      const rendered = media?.get(source.start);
      if (rendered?.kind === 'png') { yield marker('Image: ' + (node.alt || '(no alt text)'), source); yield line(source); yield* mediaTokens(rendered, source); yield line(source); }
      else yield { text: imagePlaceholder(node.alt, rendered?.kind === 'fallback' ? rendered.reason : 'unsupported'), source, mapping: 'derived', style: 'muted' };
      return;
    }
    case 'inlineMath': {
      const rendered = media?.get(source.start);
      if (rendered?.kind === 'formula') yield* mediaTokens(rendered, source);
      else { yield marker(`Formula: ${unicode && media && (!rendered || rendered.kind === 'fallback' && rendered.reason === 'updating') ? 'updating' : 'source fallback'} `, source); yield* literal(text, source.start, source.end, 'code'); }
      return;
    }
    case 'html': yield marker('HTML: source ', source); yield* literal(text, source.start, source.end, 'code'); return;
    case 'break': yield line(source); return;
    default: if (!node.children) { yield marker('Source: ', source); yield* literal(text, source.start, source.end); return; }
  }
  for (const child of node.children ?? []) yield* inline(child, text, tree, links, unicode, style, minimum, quoteDepth, media);
}
function* table(node: Node, text: string, tree: ParsedMarkdown, links: Viewport['links'], view: RenderView): Generator<Token> {
  const source = span(node), rows = node.children ?? [], columns = rows[0]?.children?.length ?? 0;
  view = { ...view, width: Math.max(2, view.width - Math.min(view.width - 2, (view.quoteDepth ?? 0) * 2)) };
  if (!columns) return;
  const unicode = view.unicode !== false;
  if (columns * 4 + 1 > view.width) {
    if (rows.length === 1) {
      yield marker('Headers:', source); yield line(source);
      for (const cell of rows[0].children ?? []) { for (const child of cell.children ?? []) yield* inline(child, text, tree, links, unicode, 'text', 0, 0, view.media); yield line(span(cell)); }
    }
    for (let row = 1; row < rows.length; row++) {
      yield marker(`Row ${row}`, span(rows[row])); yield line(source);
      for (let col = 0; col < columns; col++) {
        const cell = rows[row].children?.[col]; if (!cell) continue;
        yield marker(`${inlineText(rows[0].children![col])}: `, span(cell));
        for (const child of cell.children ?? []) yield* inline(child, text, tree, links, unicode, 'text', 0, 0, view.media);
        yield line(span(cell));
      }
    }
    return;
  }
  const cellWidth = Math.max(1, Math.floor((view.width - columns - 1) / columns));
  const border = (unicode ? '─' : '-').repeat(cellWidth);
  if (view.topSource <= source.start) { yield marker((unicode ? '┌' : '+') + Array(columns).fill(border).join(unicode ? '┬' : '+') + (unicode ? '┐' : '+'), source); yield line(source); }
  for (let index = 0; index < rows.length; index++) {
    if (span(rows[index]).end <= view.topSource) continue;
    const row = rows[index], rendered = (row.children ?? []).map((cell) => {
      const tokens = (function* () { for (const child of cell.children ?? []) yield* inline(child, text, tree, links, unicode, 'text', view.topSource, 0, view.media); })();
      return wrap(tokens, cellWidth, { anchor: -1, head: -1 }, view.color !== false);
    });
    let finished = false;
    while (!finished) {
      const pieces = rendered.map((iterator) => iterator.next()); finished = pieces.every((piece) => piece.done);
      if (finished) break;
      yield marker(unicode ? '│' : '|', span(row));
      for (let col = 0; col < columns; col++) {
        const cells = pieces[col]?.value ?? [], gap = Math.max(0, cellWidth - cells.length), alignment = node.align?.[col];
        const left = alignment === 'right' ? gap : alignment === 'center' ? Math.floor(gap / 2) : 0;
        if (left) yield marker(' '.repeat(left), span(row));
        for (const cell of cells) if (!cell.continuation) yield cell;
        if (gap - left) yield marker(' '.repeat(gap - left), span(row));
        yield marker(unicode ? '│' : '|', span(row));
      }
      yield line(span(row));
    }
    if (index === 0) { yield marker((unicode ? '├' : '+') + Array(columns).fill(border).join(unicode ? '┼' : '+') + (unicode ? '┤' : '+'), source); yield line(source); }
  }
  yield marker((unicode ? '└' : '+') + Array(columns).fill(border).join(unicode ? '┴' : '+') + (unicode ? '┘' : '+'), source);
}
function* block(node: Node, text: string, tree: ParsedMarkdown, links: Viewport['links'], view: RenderView, indent = ''): Generator<Token> {
  const source = span(node), unicode = view.unicode !== false;
  if (source.end <= view.topSource) return;
  switch (node.type) {
    case 'pendingSource': yield* literal(text, Math.max(source.start, view.topSource), source.end); return;
    case 'paragraph':
      for (const child of node.children ?? []) yield* inline(child, text, tree, links, unicode, 'text', view.topSource, view.quoteDepth, view.media); return;
    // @spec CLI-TERMINAL-045
    case 'heading': {
      for (const child of node.children ?? []) yield* inline(child, text, tree, links, unicode, 'heading', view.topSource, view.quoteDepth, view.media);
      if (node.depth === 1 || node.depth === 2) {
        yield line(source);
        const rule = node.depth === 1 ? (unicode ? '═' : '=') : (unicode ? '─' : '-');
        yield marker(rule.repeat(Math.min(view.width, 60)), source, 'heading');
      }
      return;
    }
    case 'list': {
      for (let i = 0; i < (node.children?.length ?? 0); i++) {
        const item = node.children![i];
        if (span(item).end <= view.topSource) continue;
        const numbering = /^\d{1,9}[.)]/.exec(text.slice(span(item).start, span(item).start + 10))?.[0] ?? `${node.start ?? 1}.`;
        const prefix = indent + (node.ordered ? `${numbering} ` : unicode ? '• ' : '- ') + (typeof item.checked === 'boolean' ? item.checked ? '[x] ' : '[ ] ' : '');
        yield marker(prefix, span(item));
        for (let j = 0; j < (item.children?.length ?? 0); j++) { if (j) { yield line(span(item)); yield marker(indent + '  ', span(item)); } yield* block(item.children![j], text, tree, links, view, indent + '  '); }
        if (i < node.children!.length - 1) yield line(span(item));
      }
      return;
    }
    case 'blockquote': {
      const depth = (view.quoteDepth ?? 0) + 1;
      yield { prefix: [marker((unicode ? '│ ' : '> ').repeat(depth), source, 'quote')] };
      for (let i = 0; i < (node.children?.length ?? 0); i++) { if (i) yield line(source); yield* block(node.children![i], text, tree, links, { ...view, quoteDepth: depth }, indent); }
      yield { prefix: view.quoteDepth ? [marker((unicode ? '│ ' : '> ').repeat(view.quoteDepth), source, 'quote')] : [] }; return;
    }
    case 'thematicBreak': yield marker((unicode ? '─' : '-').repeat(Math.min(view.width, 60)), source); return;
    case 'table': yield* table(node, text, tree, links, view); return;
    case 'definition': if (source.start >= view.topSource) yield marker('Reference: ', source); yield* literal(text, Math.max(source.start, view.topSource), source.end, 'muted'); return;
    case 'code': {
      const rendered = view.media?.get(source.start);
      if (node.lang === 'mermaid' && rendered?.kind === 'diagram') { yield* mediaTokens(rendered, source); return; }
      if (source.start >= view.topSource) { yield marker(node.lang === 'mermaid' ? 'Diagram: source fallback' : `Code${node.lang ? ': ' + sanitize(node.lang) : ''}`, source, 'code'); yield line(source); }
      // Positions on indented code do not include every indentation prefix. Keep
      // the exact positioned source rather than reconstructing fenced content.
      yield* codeLiteral(text, node, view.topSource, view.color !== false); return;
    }
    case 'yaml': case 'toml': case 'html': case 'math': default: {
      const rendered = view.media?.get(source.start);
      if (node.type === 'math' && rendered?.kind === 'formula') { yield* mediaTokens(rendered, source); return; }
      const labels: Record<string, string> = { yaml: 'Front matter: source', toml: 'Front matter: source', html: 'HTML: source', math: view.unicode !== false && view.media && (!rendered || rendered.kind === 'fallback' && rendered.reason === 'updating') ? 'Formula: updating' : 'Formula: source fallback' };
      const label = Object.hasOwn(labels, node.type) ? labels[node.type] : 'Source fallback: unsupported node';
      if (source.start >= view.topSource) { yield marker(label, source); yield line(source); }
      yield* literal(text, Math.max(source.start, view.topSource), source.end, 'code'); return;
    }
  }
}
// Inline syntax and entities can split a display grapheme or a source grapheme.
// Reassemble display clusters before measuring and widen every range to complete
// source boundaries, without changing the document or manufacturing offsets.
// @spec CLI-TERMINAL-027, CLI-TERMINAL-068, CLI-TERMINAL-075, CLI-TERMINAL-076, CLI-TERMINAL-092
function* clusters(tokens: Iterable<Token>, offsets?: OffsetIndex): Generator<Token> {
  let pending: Cell | undefined;
  const normalized = (cell: Cell): Cell => {
    if (!offsets) return cell;
    let start = boundaryIndex(offsets, cell.source.start);
    if (offsetAt(offsets, start) > cell.source.start) start--;
    const end = cell.mapping === 'decoration' ? start : boundaryIndex(offsets, cell.source.end);
    const a = offsetAt(offsets, Math.max(0, start)), b = offsetAt(offsets, end);
    return cell.source.start === a && cell.source.end === b ? cell : { ...cell, source: { start: a, end: b } };
  };
  for (const token of tokens) {
    if ('newline' in token || 'prefix' in token || 'boundary' in token) { if (pending) { yield pending; pending = undefined; } yield token; continue; }
    if (token.text.length === 1 && token.text.charCodeAt(0) >= 32 && token.text.charCodeAt(0) <= 126) {
      const cell = normalized(token);
      if (pending) yield pending;
      pending = cell;
      continue;
    }
    for (const segment of displaySegments(token.text)) {
      const cell = normalized(segment === token.text ? token : { ...token, text: segment });
      if (pending && pending.mapping !== 'decoration' && cell.mapping !== 'decoration'
        && !/^[\x20-\x7e]$/.test(segment) && [...segmenter.segment(pending.text + segment)].length === 1) {
        pending = { ...pending, text: pending.text + segment, source: { start: Math.min(pending.source.start, cell.source.start), end: Math.max(pending.source.end, cell.source.end) }, mapping: 'derived' };
      } else { if (pending) yield pending; pending = cell; }
    }
  }
  if (pending) yield pending;
}
// Bounded consumer: token producers are lazy, including source for a single
// oversized paragraph, and no whole-document cell grid is constructed.
function* selectionMarkers(tokens: Iterable<Token>, selected: { anchor: number; head: number }, color: boolean): Generator<Token> {
  if (color) { yield* tokens; return; }
  let open = false, end = 0;
  for (const token of tokens) {
    const active = 'source' in token && ('newline' in token || ('text' in token && token.mapping !== 'decoration')) && token.source.end > Math.min(selected.anchor, selected.head) && token.source.start < Math.max(selected.anchor, selected.head);
    if (open && !active) { yield { ...marker(']', { start: end, end }), selectionMarker: true }; open = false; }
    if (active && !open && 'source' in token) { yield { ...marker('[', token.source), selectionMarker: true }; open = true; }
    yield token;
    if ('source' in token) end = token.source.end;
  }
  if (open) yield { ...marker(']', { start: end, end }), selectionMarker: true };
}
function* wrap(tokens: Iterable<Token>, width: number, selected: { anchor: number; head: number }, color: boolean, offsets?: OffsetIndex, insertion = false): Generator<Cell[]> {
  let row: Cell[] & { endSource?: number } = [], prefix: Cell[] = [], endSource: number | undefined;
  let selectionColumns = 0;
  const begin = () => {
    if (row.length) return;
    for (const token of prefix) for (const segment of displaySegments(token.text)) {
      if (row.length >= width - 2) break;
      row.push({ ...token, text: segment });
    }
  };
  for (const token of selectionMarkers(clusters(tokens, offsets), selected, color)) {
    if ('boundary' in token) { endSource = token.boundary; continue; }
    if ('prefix' in token) { prefix = token.prefix; continue; }
    if ('newline' in token) { row.endSource = token.source.start; yield row; row = []; selectionColumns = 0; endSource = token.source.end; continue; }
    begin();
    const visible = printable(token.text, row.length - selectionColumns);
    const selectedCell = token.source.end > Math.min(selected.anchor, selected.head) && token.source.start < Math.max(selected.anchor, selected.head);
    // Expand tabs and escaped ASCII notation, but keep a dotted-circle cluster
    // intact even though its string contains more than one Unicode code point.
    const pieces = visible.width > 2 || token.text === '\t' ? [...visible.text] : [visible.text];
    for (const part of pieces) {
      const partWidth = pieces.length > 1 ? 1 : visible.width;
      if (row.length + partWidth > width) { row.endSource = token.source.start; yield row; row = []; selectionColumns = 0; begin(); }
      const cell: Cell = { text: part, source: token.source, mapping: token.mapping,
        selected: selectedCell, style: selectedCell ? 'selected' : token.style,
        foreground: token.foreground, background: token.background, continuation: token.continuation,
        ...(token.selectionMarker ? { selectionMarker: true } : {}) };
      row.push(cell);
      if (token.selectionMarker) selectionColumns += partWidth;
      if (partWidth === 2) row.push({ ...cell, text: '', continuation: true });
    }
    endSource = token.source.end;
  }
  row.endSource = endSource;
  if (row.length) yield row;
  if ((insertion && (!row.length || row.length === width)) || endSource === undefined) { const last: Cell[] & { endSource?: number } = []; last.endSource = endSource; yield last; }
}
// @spec CLI-TERMINAL-014, CLI-TERMINAL-025, CLI-TERMINAL-026, CLI-TERMINAL-027, CLI-TERMINAL-028, CLI-TERMINAL-029, CLI-TERMINAL-031, CLI-TERMINAL-044, CLI-TERMINAL-045, CLI-TERMINAL-046, CLI-TERMINAL-047, CLI-TERMINAL-048, CLI-TERMINAL-049, CLI-TERMINAL-050, CLI-TERMINAL-075, CLI-TERMINAL-076, CLI-TERMINAL-077, CLI-TERMINAL-084
function validView(draft: Draft, view: View) {
  return validDraft(draft) && !!view && Number.isInteger(view.width) && Number.isInteger(view.height) && view.width >= 2 && view.width <= 240
    && view.height >= 1 && view.height <= 117 && ['source', 'edit', 'split', 'preview'].includes(view.mode)
    && Number.isInteger(view.topSource) && view.topSource >= 0 && view.topSource <= draft.text.length
    && (view.rowOffset === undefined || (Number.isSafeInteger(view.rowOffset) && view.rowOffset >= 0 && view.rowOffset <= 2097152));
}
// @spec CLI-TERMINAL-025, CLI-TERMINAL-026, CLI-TERMINAL-028, CLI-TERMINAL-084, CLI-TERMINAL-085
function* viewportRows(tree: ParsedMarkdown | null, draft: Draft, view: View, links: Viewport['links']): Generator<Cell[]> {
    const matching = matchingMarkdown(tree, draft.text, draft.version) || matchingPendingMarkdown(tree, draft.text, draft.version);
    const nodes = matching ? tree.root.children ?? [] : [];
    const sourceOnly = !matching || view.mode === 'source' || view.mode === 'split';
    const selected = { anchor: draft.anchor, head: draft.head };
    const topSource = offsetAt(draft.offsets, boundaryIndex(draft.offsets, view.topSource));
    let tokens: Iterable<Token>;
    if (sourceOnly) tokens = literal(draft.text, topSource, draft.text.length);
    else {
      let first = 0;
      while (first < nodes.length && nodes[first].position.end.offset <= topSource) first++;
      tokens = (function* () {
        let offset = topSource;
        for (let i = first; i < nodes.length; i++) {
          const node = nodes[i], range = span(node);
          if (range.start > offset) yield* literal(draft.text, offset, range.start);
          // The insertion point before a line terminator still belongs to the
          // preceding block, including spaces omitted by its rendered children.
          const lineEnd = draft.head === range.end && (draft.text[range.end] === '\n' || draft.text.slice(range.end, range.end + 2) === '\r\n');
          const active = draft.head >= range.start && (draft.head < range.end || lineEnd || (draft.head === draft.text.length && i === nodes.length - 1));
          const intersected = Math.max(selected.anchor, selected.head) > range.start && Math.min(selected.anchor, selected.head) < range.end;
          if (view.mode === 'edit' && (active || intersected)) {
            if (node.type === 'code') yield* codeLiteral(draft.text, node, topSource, view.color !== false);
            else yield* literal(draft.text, Math.max(range.start, topSource), range.end);
          }
          else yield* block(node, draft.text, tree!, links, { ...view, topSource });
          offset = range.end;
        }
        if (offset < draft.text.length) yield* literal(draft.text, offset, draft.text.length);
      })();
    }
    yield* wrap(tokens, view.width, selected, view.color !== false, draft.offsets, true);
}
// @spec CLI-TERMINAL-028, CLI-TERMINAL-031, CLI-TERMINAL-084
export function seekViewportSource(tree: ParsedMarkdown | null, draft: Draft, view: View, source: number, backRows = 0): Result<number> {
  if (!validView(draft, view) || !Number.isSafeInteger(source) || source < view.topSource || source > draft.text.length
    || (view.media !== undefined && !matchingMedia(view.media, tree, draft.text, draft.version, view.width, view.height))
    || !Number.isSafeInteger(backRows) || backRows < 0 || backRows > 2097152) return fail('USAGE');
  try {
    let index = 0;
    for (const row of viewportRows(tree, draft, view, [])) {
      if (row.some((cell) => cell.source.start >= source) || (!row.length && (row as Cell[] & { endSource?: number }).endSource === source)) return ok(Math.max(0, index - backRows));
      index++;
    }
    return ok(Math.max(0, index - 1 - backRows));
  } catch { return fail('RENDER_UNAVAILABLE'); }
}
// @spec CLI-TERMINAL-028, CLI-TERMINAL-058, CLI-TERMINAL-084, CLI-TERMINAL-085, CLI-TERMINAL-086
export function layoutViewport(tree: ParsedMarkdown | null, draft: Draft, view: View): Result<Viewport> {
  if (!validView(draft, view) || (view.media !== undefined && !matchingMedia(view.media, tree, draft.text, draft.version, view.width, view.height))) return fail('USAGE');
  try {
    const matching = matchingMarkdown(tree, draft.text, draft.version);
    const links: Viewport['links'] = [], topSource = offsetAt(draft.offsets, boundaryIndex(draft.offsets, view.topSource));
    const rows: Cell[][] = [];
    let skipped = 0;
    for (const row of viewportRows(tree, draft, view, links)) {
      if (skipped < (view.rowOffset ?? 0)) { skipped++; continue; }
      rows.push(row); if (rows.length >= view.height * 3) break;
    }
    let cursor: Viewport['cursor'] = null;
    for (let y = 0; y < rows.length && !cursor; y++) for (let x = 0; x < rows[y].length; x++) {
      const cell = rows[y][x];
      if (!cell.continuation && cell.mapping !== 'decoration' && cell.source.start <= draft.head && cell.source.end > draft.head) { cursor = { row: y, column: x, source: draft.head }; break; }
    }
    if (!cursor) {
      for (let y = 0; y < rows.length && !cursor; y++) {
        const x = rows[y].findIndex((cell) => !cell.continuation && cell.mapping === 'decoration' && cell.source.start === draft.head);
        if (x >= 0) cursor = { row: y, column: x, source: draft.head };
      }
    }
    if (!cursor) {
      const row = rows.findIndex((line) => (line as Cell[] & { endSource?: number }).endSource === draft.head);
      if (row >= 0 && rows[row].length < view.width) cursor = { row, column: rows[row].length, source: draft.head };
      else if (row >= 0 && rows[row + 1]) cursor = { row: row + 1, column: 0, source: draft.head };
    }
    // Concealed delimiters and media source still have source-grapheme carets.
    // Resolve their visual position within the deepest owning Markdown node,
    // without turning its generated cells into editable source ranges.
    if (!cursor && matching && view.mode === 'preview') {
      const contains = (node: Node) => draft.head >= node.position.start.offset && (draft.head < node.position.end.offset || draft.head === draft.text.length && draft.head === node.position.end.offset);
      let owner: Node | undefined = tree.root.children?.find(contains);
      if (owner) {
        for (;;) { const child: Node | undefined = owner.children?.find(contains); if (!child) break; owner = child; }
        const range = span(owner), media = view.media?.get(range.start);
        const concealed = ['image','imageReference'].includes(owner.type) || ['math','inlineMath'].includes(owner.type) && media?.kind === 'formula' || owner.type === 'code' && media?.kind === 'diagram';
        let distance = Infinity;
        for (let y = 0; concealed && y < rows.length; y++) for (let x = 0; x < rows[y].length; x++) {
          const cell = rows[y][x];
          if (cell.continuation || cell.source.start < range.start || cell.source.end > range.end) continue;
          const next = Math.min(Math.abs(draft.head-cell.source.start), Math.abs(draft.head-cell.source.end));
          if (next < distance) { distance = next; cursor = { row:y, column:x, source:draft.head }; }
        }
      }
    }
    if (!cursor && rows.length && draft.head === draft.text.length) { const last = rows.at(-1)!; if (!last.length || last.at(-1)!.source.end === draft.head) cursor = { row: rows.length - 1, column: Math.min(view.width - 1, last.length), source: draft.head }; }
    return ok({ rows, topSource, rowOffset: skipped, cursor, links: matching ? links : [], fallback: !matching });
  } catch { return fail('RENDER_UNAVAILABLE'); }
}
// @spec CLI-TERMINAL-014, CLI-TERMINAL-030, CLI-TERMINAL-073, CLI-TERMINAL-074
export function paneLayout(columns: number, rows: number, mode: Presentation) {
  if (!Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) || columns < 0 || rows < 0 || !['edit', 'split', 'preview'].includes(mode)) return fail('USAGE');
  const width = Math.min(240, columns), height = Math.min(120, rows), small = width < 40 || height < 12;
  if (small) return ok({ width, height, small: true, orientation: 'single', panes: [] as { x: number; y: number; width: number; height: number; mode: string }[] });
  const body = height - 3;
  if (mode !== 'split') return ok({ width, height, small: false, orientation: 'single', panes: [{ x: 0, y: 1, width, height: body, mode }] });
  if (width >= 100) { const left = Math.floor((width - 1) / 2); return ok({ width, height, small: false, orientation: 'columns', panes: [{ x: 0, y: 1, width: left, height: body, mode: 'source' }, { x: left + 1, y: 1, width: width - left - 1, height: body, mode: 'preview' }] }); }
  const upper = Math.floor((body - 1) / 2);
  return ok({ width, height, small: false, orientation: 'stacked', panes: [{ x: 0, y: 1, width, height: upper, mode: 'source' }, { x: 0, y: upper + 2, width, height: body - upper - 1, mode: 'preview' }] });
}
