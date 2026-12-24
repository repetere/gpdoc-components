import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export type GpdocSuggestionChangeType = 'added' | 'deleted' | 'modified';

export interface GpdocSuggestionSummary {
  id: string;
  lineNumber: number;
  logicalBlockNumber?: number;
  oldStart?: number;
  oldEnd?: number;
  newStart?: number;
  newEnd?: number;
  sourceRangeInvalid?: true;
  sourceSide?: 'old' | 'new';
  oldContent: string;
  newContent: string;
  changeType: GpdocSuggestionChangeType;
  from?: number;
  to?: number;
}

export interface InlineSuggestionDecorationResult {
  decorations: DecorationSet;
  unmappedSuggestionIds: string[];
  blockTargets: InlineSuggestionBlockTarget[];
}

export interface InlineSuggestionBlockTarget {
  id: string;
  logicalBlockNumber: number;
  changeType: GpdocSuggestionChangeType;
}

// Deliberately structural: use the active tiptap-markdown parser, including its plugins.
interface MarkdownToken {
  type: string;
  content: string;
  map?: [number, number] | null;
  children?: MarkdownToken[] | null;
}
interface MarkdownParser {
  md: {
    parse: (source: string, env: Record<string, unknown>) => MarkdownToken[];
    options?: { breaks?: boolean };
  };
}
export interface InlineSuggestionSourceOptions {
  sourceMarkdown?: string;
  markdownParser?: MarkdownParser;
}

type InlineSuggestionUpdate = InlineSuggestionSourceOptions & {
  suggestions: GpdocSuggestionSummary[];
};
type InlineSuggestionState = InlineSuggestionDecorationResult & InlineSuggestionUpdate;


type BlockRange = {
  node: ProseMirrorNode;
  from: number;
  to: number;
  text: string;
  logicalBlockNumber: number;
};

const inlineSuggestionKey = new PluginKey<InlineSuggestionState>(
  'gpdoc-inline-suggestions',
);

function readPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Number.isInteger(value) ? value : undefined;
}

function normalizeChangeType(value: unknown): GpdocSuggestionChangeType | null {
  if (value === 'added' || value === 'inserted') return 'added';
  if (value === 'deleted' || value === 'removed') return 'deleted';
  if (value === 'modified' || value === 'replaced') return 'modified';
  return null;
}

// @spec EDITOR-GPDOC-SUGGESTION-001, EDITOR-GPDOC-SUGGESTION-016
export function normalizeGpdocSuggestionSummaries(
  value: unknown,
): GpdocSuggestionSummary[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => normalizeSuggestionItem(item, String(index)));
  }
  if (!value || typeof value !== 'object') return [];

  const state = value as Record<string, unknown>;
  const items = state.items;
  if (!items || typeof items !== 'object' || Array.isArray(items)) return [];

  return Object.entries(items).flatMap(([id, item]) => normalizeSuggestionItem(item, id));
}

function normalizeSuggestionItem(value: unknown, fallbackId: string): GpdocSuggestionSummary[] {
  if (!value || typeof value !== 'object') return [];
  const item = value as Record<string, unknown>;
  if (item.applied === true || item.accepted === true || item.rejected === true) return [];

  const changeType = normalizeChangeType(item.changeType ?? item.type);
  const lineNumber = readPositiveInteger(item.lineNumber ?? item.line);
  const logicalBlockNumber =
    readPositiveInteger(item.logicalBlockNumber ?? item.blockNumber);
  const id = typeof item.id === 'string' && item.id.trim() ? item.id : fallbackId;
  if (!changeType || (!lineNumber && !logicalBlockNumber) || !id) return [];

  const from = readNonNegativeInteger(item.from);
  const to = readNonNegativeInteger(item.to);
  const ranges: Partial<GpdocSuggestionSummary> = item.sourceRangeInvalid === true ? { sourceRangeInvalid: true } : {};
  for (const side of ['old', 'new'] as const) {
    const startKey = `${side}Start` as const;
    const endKey = `${side}End` as const;
    if (item[startKey] === undefined && item[endKey] === undefined) continue;
    const start = readNonNegativeInteger(item[startKey]);
    const end = readNonNegativeInteger(item[endKey]);
    if (start === undefined || end === undefined || end < start) {
      ranges.sourceRangeInvalid = true;
    } else {
      ranges[startKey] = start;
      ranges[endKey] = end;
    }
  }
  return [{
    id,
    lineNumber: lineNumber ?? logicalBlockNumber!,
    ...(logicalBlockNumber !== undefined ? { logicalBlockNumber } : {}),
    ...ranges,
    ...(item.sourceSide === 'old' || item.sourceSide === 'new' ? { sourceSide: item.sourceSide } : {}),
    oldContent: typeof item.oldContent === 'string' ? item.oldContent : '',
    newContent: typeof item.newContent === 'string' ? item.newContent : '',
    changeType,
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
  }];
}

function readNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function getBlocks(doc: ProseMirrorNode): BlockRange[] {
  const blocks: BlockRange[] = [];
  doc.forEach((topLevel, offset, index) => {
    const collect = (node: ProseMirrorNode, position: number) => {
      if (!node.isTextblock) return true;
      blocks.push({
        node, from: position + 1, to: position + node.nodeSize - 1,
        text: node.textBetween(0, node.content.size, '', (leaf) => (
          leaf.type.name === 'hardBreak' ? '\n' : '\ufffc'
        )),
        logicalBlockNumber: index + 1,
      });
      return false;
    };
    if (!collect(topLevel, offset)) return;
    topLevel.descendants((node, position) => collect(node, offset + 1 + position));
  });
  return blocks;
}

type SourceBlock = {
  start: number;
  end: number;
  text: string;
  // Start/end offsets of each source line's visible text (excluding the separator).
  lines?: Array<{ from: number; to: number }>;
  code: boolean;
};
type MappedSourceBlock = SourceBlock & { block: BlockRange };

function inlineText(token: MarkdownToken, breaks: boolean): { text: string; lines: Array<{ from: number; to: number }> } {
  let text = '';
  let lineStart = 0;
  const lines: Array<{ from: number; to: number }> = [];
  for (const child of token.children || []) {
    if (child.type === 'softbreak' || child.type === 'hardbreak') {
      lines.push({ from: lineStart, to: text.length });
      text += child.type === 'hardbreak' || breaks ? '\n' : ' ';
      lineStart = text.length;
    } else if (child.type === 'text' || child.type === 'code_inline') {
      text += child.content;
    } else if (child.type === 'image') {
      text += '\ufffc';
    } else if (child.type === 'html_inline' && /^<br\s*\/?\s*>$/i.test(child.content)) {
      text += '\n';
    }
  }
  lines.push({ from: lineStart, to: text.length });
  return { text, lines };
}

function sourceBlocks(source: string, parser: MarkdownParser): SourceBlock[] {
  const result: SourceBlock[] = [];
  let row: [number, number] | null = null;
  for (const token of parser.md.parse(source, {})) {
    if (token.type === 'tr_open') row = token.map || null;
    if (token.type === 'tr_close') row = null;
    const map = token.map || (token.type === 'inline' ? row : null);
    if (!map) continue;
    if (token.type === 'inline') {
      const content = inlineText(token, parser.md.options?.breaks === true);
      result.push({ start: map[0], end: map[1], text: content.text, code: false,
        ...(content.lines.length === map[1] - map[0] ? { lines: content.lines } : {}),
      });
    } else if (token.type === 'fence' || token.type === 'code_block') {
      const text = token.content.replace(/\n$/, '');
      let offset = 0;
      const lines = text.split('\n').map((line) => {
        const range = { from: offset, to: offset + line.length };
        offset += line.length + 1;
        return range;
      });
      // Fences belong to this block, but their source lines have no editable text.
      if (token.type === 'fence') lines.unshift({ from: 0, to: 0 });
      while (lines.length < map[1] - map[0]) lines.push({ from: text.length, to: text.length });
      result.push({ start: map[0], end: map[1], text, lines, code: true });
    }
  }
  return result;
}

function alignSourceText(source: SourceBlock, block: BlockRange): SourceBlock | null {
  if (source.text === block.text) return source;
  // Markdown's DOM normalization may collapse soft-break whitespace around marks.
  // Only whitespace may differ; all visible characters and their order must agree.
  const offsets: number[] = [];
  let from = 0;
  let to = 0;
  while (from < source.text.length || to < block.text.length) {
    offsets[from] = to;
    if (/\s/.test(source.text[from] || '') || /\s/.test(block.text[to] || '')) {
      while (to < block.text.length && /\s/.test(block.text[to]!)) to += 1;
      while (from < source.text.length && /\s/.test(source.text[from]!)) offsets[++from] = to;
    } else if (from < source.text.length && to < block.text.length && source.text[from] === block.text[to]) {
      from += 1;
      to += 1;
    } else return null;
  }
  offsets[from] = to;
  return { ...source, text: block.text,
    lines: source.lines?.map((line) => ({ from: offsets[line.from]!, to: offsets[line.to]! })) };
}

function mapSourceBlocks(blocks: BlockRange[], options: InlineSuggestionSourceOptions): MappedSourceBlock[] | null {
  if (options.sourceMarkdown === undefined || !options.markdownParser) return null;
  try {
    const source = sourceBlocks(options.sourceMarkdown, options.markdownParser);
    const aligned: MappedSourceBlock[] = [];
    let index = 0;
    for (const item of source) {
      let match: SourceBlock | null = null;
      while (index < blocks.length) {
        match = alignSourceText(item, blocks[index]!);
        if (match) break;
        // Empty list items and whitespace-only paragraphs may have no parser
        // inline token. Never skip populated content or search by matching text.
        if (blocks[index]!.text.trim() !== '') return null;
        index += 1;
      }
      if (!match || !blocks[index]) return null;
      aligned.push({ ...match, block: blocks[index++]! });
    }
    if (blocks.slice(index).some((block) => block.text.trim() !== '')) return null;
    return aligned;
  } catch {
    // Unsupported Markdown remains in the host review list; never guess an anchor.
    return null;
  }
}

function displayText(content: string, parser?: MarkdownParser, code = false): string {
  if (!parser || code) return content;
  try {
    return sourceBlocks(content, parser).map((block) => block.text).join('\n');
  } catch {
    return '';
  }
}

function sourceRange(suggestion: GpdocSuggestionSummary, lines: string[]): { start: number; end: number; side: 'old' | 'new' } | null {
  if (suggestion.sourceRangeInvalid) return null;
  if (suggestion.newStart !== undefined || suggestion.oldStart !== undefined) {
    const matches: Array<{ start: number; end: number; side: 'old' | 'new' }> = [];
    for (const side of ['new', 'old'] as const) {
      if (suggestion.sourceSide && suggestion.sourceSide !== side) continue;
      const start = side === 'new' ? suggestion.newStart : suggestion.oldStart;
      const end = side === 'new' ? suggestion.newEnd : suggestion.oldEnd;
      const content = side === 'new' ? suggestion.newContent : suggestion.oldContent;
      if (start === undefined || end === undefined || start > lines.length || end > lines.length || end < start) continue;
      if (lines.slice(start, end).join('\n') === content) matches.push({ start, end, side });
    }
    // Zero-width boundaries alone cannot distinguish baseline from draft. When both
    // sides validate (for example repeated deleted paragraphs), require the host side.
    return matches.length === 1 ? matches[0]! : null;
  }
  const start = suggestion.lineNumber - 1;
  // Legacy line-only metadata can identify existing content, never a missing-text boundary.
  for (const side of ['new', 'old'] as const) {
    const content = side === 'new' ? suggestion.newContent : suggestion.oldContent;
    if (!content) continue;
    const end = start + content.split('\n').length;
    if (start >= 0 && end <= lines.length && lines.slice(start, end).join('\n') === content) return { start, end, side };
  }
  return null;
}

function clipSourceBlock(item: MappedSourceBlock, start: number, end: number): BlockRange {
  if (!item.lines) return item.block;
  const first = item.lines[Math.max(start, item.start) - item.start];
  const last = item.lines[Math.min(end, item.end) - item.start - 1];
  if (!first || !last) return item.block;
  return { ...item.block, from: item.block.from + first.from, to: item.block.from + last.to,
    text: item.text.slice(first.from, last.to) };
}

function metadata(
  suggestion: GpdocSuggestionSummary,
  side: 'old' | 'new',
) {
  return {
    gpdocSuggestion: {
      id: suggestion.id,
      side,
      changeType: suggestion.changeType,
    },
  };
}

function inlineDecoration(
  from: number,
  to: number,
  suggestion: GpdocSuggestionSummary,
  side: 'old' | 'new',
): Decoration {
  return Decoration.inline(from, to, {
    class: `gpdoc-suggestion gpdoc-suggestion-${side} gpdoc-suggestion-${suggestion.changeType}`,
    role: 'note',
    'aria-label': `${side === 'old' ? 'Original' : 'Suggested'} text`,
    'data-gpdoc-suggestion-id': suggestion.id,
  }, metadata(suggestion, side));
}

function widgetDecoration(
  position: number,
  content: string,
  suggestion: GpdocSuggestionSummary,
  side: 'old' | 'new',
  keySuffix: string,
): Decoration {
  return Decoration.widget(position, () => {
    const element = document.createElement('span');
    element.className = `gpdoc-suggestion gpdoc-suggestion-widget gpdoc-suggestion-${side} gpdoc-suggestion-${suggestion.changeType}`;
    element.dataset.gpdocSuggestionId = suggestion.id;
    element.setAttribute('contenteditable', 'false');
    element.setAttribute('role', 'note');
    element.setAttribute('aria-label', `${side === 'old' ? 'Original' : 'Suggested'} text: ${content}`);
    element.textContent = content;
    return element;
  }, {
    ...metadata(suggestion, side),
    key: `${suggestion.id}:${side}:${keySuffix}:${content}`,
    side: side === 'old' ? -1 : 1,
  });
}

// @spec CLI-065, EDITOR-GPDOC-SUGGESTION-004, EDITOR-GPDOC-SUGGESTION-005, EDITOR-GPDOC-SUGGESTION-006
function resolveBlock(doc: ProseMirrorNode, blocks: BlockRange[], suggestion: GpdocSuggestionSummary): BlockRange | null {
  const matchesContent = (text: string) => text !== '' && (text === suggestion.oldContent || text === suggestion.newContent);
  if (suggestion.from !== undefined && suggestion.to !== undefined
    && suggestion.from >= 0 && suggestion.to <= doc.content.size && suggestion.from < suggestion.to) {
    const text = doc.textBetween(suggestion.from, suggestion.to, '\n');
    const containing = blocks.find((block) => suggestion.from! >= block.from && suggestion.to! <= block.to);
    if (containing && matchesContent(text)) return { ...containing, from: suggestion.from, to: suggestion.to, text };
  }
  // Source lines and top-level logical blocks are distinct coordinate systems.
  if (suggestion.logicalBlockNumber !== undefined) {
    const preferred = blocks.filter((block) => block.logicalBlockNumber === suggestion.logicalBlockNumber && matchesContent(block.text));
    if (preferred.length === 1) return preferred[0]!;
  }
  const matches = blocks.filter((block) => matchesContent(block.text));
  return matches.length === 1 ? matches[0]! : null;
}

// @spec EDITOR-GPDOC-SUGGESTION-002, EDITOR-GPDOC-SUGGESTION-003, EDITOR-GPDOC-SUGGESTION-004, EDITOR-GPDOC-SUGGESTION-005, EDITOR-GPDOC-SUGGESTION-006
export function buildInlineSuggestionDecorations(
  doc: ProseMirrorNode,
  suggestions: GpdocSuggestionSummary[],
  options: InlineSuggestionSourceOptions = {},
): InlineSuggestionDecorationResult {
  const decorations: Decoration[] = [];
  const unmappedSuggestionIds: string[] = [];
  const blockTargets: InlineSuggestionBlockTarget[] = [];
  const blocks = getBlocks(doc);
  const mapped = suggestions.length ? mapSourceBlocks(blocks, options) : null;
  const sourceLines = options.sourceMarkdown === '' ? [] : options.sourceMarkdown?.replace(/\r\n?/g, '\n').split('\n');

  for (const suggestion of suggestions) {
    const before = decorations.length;
    let targets: BlockRange[] = [];
    const hasSourceRange = suggestion.sourceRangeInvalid || suggestion.newStart !== undefined || suggestion.oldStart !== undefined;
    const exact = suggestion.from !== undefined && suggestion.to !== undefined
      ? resolveBlock(doc, blocks, suggestion) : null;
    const hasExactRange = exact && exact.from === suggestion.from && exact.to === suggestion.to;
    const useSource = hasSourceRange || (sourceLines && suggestion.logicalBlockNumber === undefined && !hasExactRange);
    if (useSource) {
      const range = sourceLines ? sourceRange(suggestion, sourceLines) : null;
      if (mapped && range) {
        if (range.start === range.end && ((range.side === 'new' && suggestion.changeType === 'deleted')
          || (range.side === 'old' && suggestion.changeType === 'added'))) {
          const missingSide = range.side === 'new' ? 'old' : 'new';
          const missingContent = missingSide === 'old' ? suggestion.oldContent : suggestion.newContent;
          const within = mapped.find((item) => item.start <= range.start && item.end > range.start);
          const next = mapped.find((item) => item.start >= range.start);
          const previous = [...mapped].reverse().find((item) => item.end <= range.start);
          const anchor = within || next || previous;
          if (anchor) {
            const offset = within?.lines?.[range.start - within.start]?.from;
            const position = within && offset !== undefined ? within.block.from + offset
              : next ? next.block.from : previous ? previous.block.to : undefined;
            if (position !== undefined) {
              const text = displayText(missingContent, options.markdownParser, within?.code === true && range.start > within.start);
              if (text) decorations.push(widgetDecoration(position, text, suggestion, missingSide, 'boundary'));
              targets = [anchor.block];
            }
          } else if (doc.textContent === '' && sourceLines?.join('') === '') {
            const text = displayText(missingContent, options.markdownParser);
            if (text) decorations.push(widgetDecoration(blocks[0]?.from ?? 0, text, suggestion, missingSide, 'boundary-empty'));
            targets = blocks.slice(0, 1);
          }
        } else {
          const intersecting = mapped.filter((item) => item.start < range.end && item.end > range.start);
          targets = intersecting.map((item) => clipSourceBlock(item, range.start, range.end));
          const visible = targets.filter((block) => block.from < block.to);
          const side = range.side;
          if (visible.length && (suggestion.changeType === 'modified'
            || (suggestion.changeType === 'added' && side === 'new')
            || (suggestion.changeType === 'deleted' && side === 'old'))) {
            if (suggestion.changeType === 'modified') {
              const other = side === 'new' ? 'old' : 'new';
              const text = displayText(other === 'old' ? suggestion.oldContent : suggestion.newContent,
                options.markdownParser, intersecting.every((item) => item.code && range.start > item.start && range.end < item.end));
              if (text) decorations.push(widgetDecoration(side === 'new' ? visible[0]!.from : visible[visible.length - 1]!.to,
                text, suggestion, other, 'source'));
            }
            for (const block of visible) decorations.push(inlineDecoration(block.from, block.to, suggestion, side));
          }
        }
      }
    } else {
      const block = suggestion.sourceRangeInvalid ? null : resolveBlock(doc, blocks, suggestion);
      if (block) {
        const side = block.text === suggestion.newContent ? 'new' : 'old';
        targets = [block];
        if (suggestion.changeType === 'modified') {
          const other = side === 'new' ? 'old' : 'new';
          const text = displayText(other === 'old' ? suggestion.oldContent : suggestion.newContent,
            options.markdownParser, block.node.type.spec.code === true);
          if (text) decorations.push(widgetDecoration(side === 'new' ? block.from : block.to, text, suggestion, other, 'legacy'));
          decorations.push(inlineDecoration(block.from, block.to, suggestion, side));
        } else if ((suggestion.changeType === 'added' && side === 'new') || (suggestion.changeType === 'deleted' && side === 'old')) {
          decorations.push(inlineDecoration(block.from, block.to, suggestion, side));
        }
      }
    }
    if (decorations.length === before) unmappedSuggestionIds.push(suggestion.id);
    else for (const logicalBlockNumber of new Set(targets.map((block) => block.logicalBlockNumber))) {
      blockTargets.push({ id: suggestion.id, logicalBlockNumber, changeType: suggestion.changeType });
    }
  }
  return { decorations: DecorationSet.create(doc, decorations), unmappedSuggestionIds, blockTargets };
}

// @spec EDITOR-GPDOC-SUGGESTION-007, EDITOR-GPDOC-SUGGESTION-008, EDITOR-GPDOC-SUGGESTION-011
export const InlineSuggestions = Extension.create({
  name: 'gpdocInlineSuggestions',
  addProseMirrorPlugins() {
    return [new Plugin<InlineSuggestionState>({
      key: inlineSuggestionKey,
      state: {
        init: (_, state) => ({
          suggestions: [],
          ...buildInlineSuggestionDecorations(state.doc, []),
        }),
        apply: (transaction, previous) => {
          const update = transaction.getMeta(inlineSuggestionKey) as InlineSuggestionUpdate | undefined;
          if (!update && !transaction.docChanged) return previous;
          if (!update && transaction.docChanged) {
            // The host's source ranges belong to the last content revision. Hide them
            // synchronously until the next complete summary set arrives (including undo).
            return { ...previous, decorations: DecorationSet.empty, blockTargets: [],
              unmappedSuggestionIds: previous.suggestions.map((suggestion) => suggestion.id) };
          }
          const next = update!;
          return { ...next, ...buildInlineSuggestionDecorations(transaction.doc, next.suggestions, next) };
        },
      },
      props: {
        decorations: (state) => inlineSuggestionKey.getState(state)?.decorations || null,
      },
    })];
  },
});

// @spec EDITOR-GPDOC-SUGGESTION-008, EDITOR-GPDOC-SUGGESTION-009
export function setInlineSuggestions(
  editor: Editor | null | undefined,
  value: unknown,
  sourceMarkdown?: string,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const transaction = editor.state?.tr;
  if (
    !transaction
    || typeof transaction.setMeta !== 'function'
    || typeof editor.view?.dispatch !== 'function'
  ) {
    return false;
  }
  editor.view.dispatch(
    transaction.setMeta(inlineSuggestionKey, {
      suggestions: normalizeGpdocSuggestionSummaries(value),
      sourceMarkdown: sourceMarkdown ?? editor.storage.markdown?.getMarkdown?.(),
      markdownParser: editor.storage.markdown?.parser,
    } satisfies InlineSuggestionUpdate).setMeta('addToHistory', false),
  );
  return true;
}



// @spec EDITOR-GPDOC-SUGGESTION-005, EDITOR-GPDOC-SUGGESTION-015
export function getInlineSuggestionBlockTargets(editor: Editor): InlineSuggestionBlockTarget[] {
  return inlineSuggestionKey.getState(editor.state)?.blockTargets || [];
}
