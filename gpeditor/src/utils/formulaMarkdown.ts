import { canCloseInlineDollar, canOpenInlineDollar, findInlineDollarMath, formulaText, restoreLiteralDollars } from './dollarMath';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

type FormulaDisplayMode = 'inline' | 'block';

type FormulaSource = {
  displayMode: FormulaDisplayMode;
  sourceMarkdown: string;
};

type FormulaMatch = {
  displayMode: FormulaDisplayMode;
  end: number;
  sourceMarkdown: string;
  start: number;
};

type BlockEntry = {
  index: number;
  node: ProseMirrorNode;
  parent: ProseMirrorNode | null;
};

const TRAILING_EDITABLE_BLOCK_TYPES = new Set([
  'codeBlock',
  'table',
  'horizontalRule',
  'pageBreak',
]);
const BLOCK_FORMULA_ONLY_PATTERN = /^\$\$[^\0]+\$\$$/;
const RAW_GPDOC_EMBED_ONLY_PATTERN = /^<gpdoc\b[\s\S]*?(?:\/>|>\s*<\/gpdoc>)$/i;

function isEscaped(source: string, index: number): boolean {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) {
    slashCount += 1;
  }
  return slashCount % 2 === 1;
}

function getCodeRanges(source: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const lines = String(source || '').split('\n');
  let offset = 0;
  let rangeStart: number | null = null;
  let fence = '';

  for (const line of lines) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    const closesFence = marker && marker[1][0] === fence[0]
      && marker[1].length >= fence.length
      && /^\s*$/.test(line.slice(marker[0].length));
    if (marker && (rangeStart === null || closesFence)) {
      if (rangeStart === null) {
        rangeStart = offset;
        fence = marker[1];
      } else {
        ranges.push({ start: rangeStart, end: offset + line.length });
        rangeStart = null;
      }
    }

    offset += line.length + 1;
  }

  if (rangeStart !== null) {
    ranges.push({ start: rangeStart, end: source.length });
  }

  const codeSpan = /(`+)([\s\S]*?)\1(?!`)/g;
  let span: RegExpExecArray | null;
  while ((span = codeSpan.exec(source))) {
    if (!isInIgnoredRange(span.index, ranges)) {
      ranges.push({ start: span.index, end: span.index + span[0].length });
    }
  }
  return ranges;
}

function isInIgnoredRange(index: number, ranges: Array<{ start: number; end: number }>): boolean {
  return ranges.some((range) => index >= range.start && index < range.end);
}

function findSerializedFormulaMatches(source: string): FormulaMatch[] {
  const matches: FormulaMatch[] = [];
  const text = String(source || '');
  const ignoredRanges = getCodeRanges(text);

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '$' || isEscaped(text, index) || isInIgnoredRange(index, ignoredRanges)) {
      continue;
    }

    if (text[index + 1] === '$') {
      let end = -1;

      for (let cursor = index + 2; cursor < text.length - 1; cursor += 1) {
        if (isInIgnoredRange(cursor, ignoredRanges)) {
          continue;
        }

        if (text[cursor] === '$' && text[cursor + 1] === '$' && !isEscaped(text, cursor)) {
          end = cursor;
          break;
        }
      }

      if (end !== -1) {
        matches.push({
          displayMode: 'block',
          end: end + 2,
          sourceMarkdown: text.slice(index, end + 2),
          start: index,
        });
        index = end + 1;
      }

      continue;
    }

    const separator = text.lastIndexOf('\n\n', index);
    const paragraphEnd = text.indexOf('\n\n', index);
    const paragraph = text.slice(separator < 0 ? 0 : separator + 2, paragraphEnd < 0 ? text.length : paragraphEnd).trim();
    const standalone = /^\$[^$]+\$$/.test(paragraph);
    if (!canOpenInlineDollar(text, index) || text[index - 1] === '$') continue;
    let end = -1;

    for (let cursor = index + 1; cursor < text.length; cursor += 1) {
      const char = text[cursor];
      if (char === '\n' || char === '\r') {
        break;
      }

      if (isInIgnoredRange(cursor, ignoredRanges)) break;
      if (char === '$' && !isEscaped(text, cursor) && text[cursor + 1] !== '$') {
        if (!canCloseInlineDollar(text, cursor, index, standalone)) break;
        if (text.slice(index + 1, cursor).trim()) end = cursor;
        break;
      }
    }

    if (end !== -1) {
      matches.push({
        displayMode: 'inline',
        end: end + 1,
        sourceMarkdown: text.slice(index, end + 1),
        start: index,
      });
      index = end;
    }
  }

  return matches;
}

function getNodeText(node: ProseMirrorNode | null | undefined): string {
  return node ? formulaText(node) : '';
}

function getTrimmedNodeText(node: ProseMirrorNode | null | undefined): string {
  return getNodeText(node).trim();
}

function isFormulaParagraph(node: ProseMirrorNode | null | undefined): boolean {
  if (!node || node.type?.name !== 'paragraph') {
    return false;
  }

  const trimmed = getTrimmedNodeText(node);
  return Boolean(
    trimmed && (BLOCK_FORMULA_ONLY_PATTERN.test(trimmed) || findInlineDollarMath(trimmed).some((match) => match.start === 0 && match.end === trimmed.length)),
  );
}

function isEmbedFallbackParagraph(node: ProseMirrorNode | null | undefined): boolean {
  if (!node || node.type?.name !== 'paragraph') {
    return false;
  }

  const normalizedText = getNodeText(node).replace(/\s+/g, ' ').trim();
  if (!/^Embedded GPDoc:\s+.+$/i.test(normalizedText)) {
    return false;
  }

  let href = '';
  let sawLinkContent = false;
  let invalidContent = false;

  node.forEach((child) => {
    if (invalidContent) {
      return;
    }

    const childText = String(child.textContent || '');
    const trimmedChildText = childText.trim();
    const linkMark = child.marks?.find((mark) => {
      const nextHref = `${mark.attrs?.href || ''}`.trim();
      return mark.type?.name === 'link' && nextHref.length > 0;
    });

    if (!trimmedChildText) {
      if (linkMark) {
        sawLinkContent = true;
      }
      return;
    }

    if (!child.isText || !linkMark) {
      invalidContent = true;
      return;
    }

    const childHref = `${linkMark.attrs?.href || ''}`.trim();
    if (!childHref) {
      invalidContent = true;
      return;
    }

    if (!href) {
      href = childHref;
    } else if (href !== childHref) {
      invalidContent = true;
      return;
    }

    sawLinkContent = true;
  });

  return !invalidContent && sawLinkContent && href.length > 0;
}

function getNodeChildren(node: ProseMirrorNode | null | undefined): ProseMirrorNode[] {
  const content = (node as unknown as { content?: { content?: ProseMirrorNode[] } })?.content?.content;
  if (Array.isArray(content)) {
    return content;
  }

  const children: ProseMirrorNode[] = [];
  node?.forEach?.((child) => {
    children.push(child);
  });
  return children;
}

function isWhitespaceOnlyTextNode(node: ProseMirrorNode | null | undefined): boolean {
  return !!node?.isText && getTrimmedNodeText(node).length === 0;
}

function isImageOnlyParagraph(node: ProseMirrorNode | null | undefined): boolean {
  if (!node || node.type?.name !== 'paragraph' || node.childCount === 0) {
    return false;
  }

  const children = getNodeChildren(node);
  if (children.length === 0) {
    return false;
  }

  let sawImage = false;
  let invalidContent = false;

  const inspectChild = (child: ProseMirrorNode) => {
    if (child.type?.name === 'image') {
      sawImage = true;
      return;
    }

    if (isWhitespaceOnlyTextNode(child)) {
      return;
    }

    invalidContent = true;
  };

  children.forEach(inspectChild);

  return sawImage && !invalidContent;
}

function isRawEmbedParagraph(node: ProseMirrorNode | null | undefined): boolean {
  if (!node || node.type?.name !== 'paragraph') {
    return false;
  }

  const normalizedText = getNodeText(node).replace(/\s+/g, ' ').trim();
  return RAW_GPDOC_EMBED_ONLY_PATTERN.test(normalizedText);
}

function isTrailingSpecialParagraph(node: ProseMirrorNode | null | undefined): boolean {
  return (
    isFormulaParagraph(node) ||
    isEmbedFallbackParagraph(node) ||
    isImageOnlyParagraph(node) ||
    isRawEmbedParagraph(node)
  );
}

function getTrailingSpecialSourceSpanLength(children: ProseMirrorNode[]): number {
  if (!children.length) {
    return 0;
  }

  const lastNode = children[children.length - 1];
  if (isTrailingSpecialBlock(lastNode) || isTrailingSpecialParagraph(lastNode)) {
    return 1;
  }

  if (children.length < 3) {
    return 0;
  }

  const start = children[children.length - 3];
  const middle = children[children.length - 2];
  const end = children[children.length - 1];

  if (
    start?.type?.name === 'paragraph' &&
    middle?.type?.name === 'paragraph' &&
    end?.type?.name === 'paragraph' &&
    getTrimmedNodeText(start) === '$$' &&
    getTrimmedNodeText(end) === '$$' &&
    getTrimmedNodeText(middle).length > 0
  ) {
    return 3;
  }

  return 0;
}

function collectFormulaSources(doc: ProseMirrorNode): FormulaSource[] {
  const sources: FormulaSource[] = [];
  const blocks: BlockEntry[] = [];

  doc.descendants((node, _pos, parent, index) => {
    if (node.type.name === 'paragraph' || node.isTextblock) {
      blocks.push({
        index: typeof index === 'number' ? index : 0,
        node,
        parent: parent ?? null,
      });
    }
    return true;
  });

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const { node } = block;

    if (node.type.name === 'codeBlock') {
      continue;
    }

    const text = formulaText(node);
    const trimmed = text.trim();
    if (!trimmed) {
      continue;
    }

    if (node.type.name === 'paragraph' && trimmed === '$$' && i + 2 < blocks.length) {
      const mid = blocks[i + 1];
      const end = blocks[i + 2];

      if (
        mid?.parent === block.parent &&
        end?.parent === block.parent &&
        mid?.index === block.index + 1 &&
        end?.index === block.index + 2 &&
        mid?.node.type.name === 'paragraph' &&
        end?.node.type.name === 'paragraph' &&
        formulaText(end.node).trim() === '$$'
      ) {
        const inner = formulaText(mid.node).trim();
        if (inner && !inner.includes('\0')) {
          sources.push({
            displayMode: 'block',
            sourceMarkdown: `$$\n${restoreLiteralDollars(inner)}\n$$`,
          });
          i += 2;
          continue;
        }
      }
    }

    if (BLOCK_FORMULA_ONLY_PATTERN.test(trimmed)) {
      sources.push({
        displayMode: 'block',
        sourceMarkdown: restoreLiteralDollars(trimmed),
      });
      continue;
    }

    if (findInlineDollarMath(trimmed).some((match) => match.start === 0 && match.end === trimmed.length)) {
      sources.push({
        displayMode: 'inline',
        sourceMarkdown: restoreLiteralDollars(trimmed),
      });
      continue;
    }

    findInlineDollarMath(text).forEach((match) => {
      sources.push({
        displayMode: 'inline',
        sourceMarkdown: match.sourceMarkdown,
      });
    });
  }

  return sources;
}

function restoreFormulaMarkdownSources(serializedMarkdown: string, doc: ProseMirrorNode): string {
  if (!serializedMarkdown || !doc) {
    return serializedMarkdown;
  }

  const serializedMatches = findSerializedFormulaMatches(serializedMarkdown);
  if (!serializedMatches.length) {
    return serializedMarkdown;
  }

  const formulaSources = collectFormulaSources(doc);
  if (!formulaSources.length) {
    return serializedMarkdown;
  }

  let cursor = 0;
  let result = '';
  let sourceIndex = 0;

  serializedMatches.forEach((match) => {
    const source = formulaSources[sourceIndex];
    result += serializedMarkdown.slice(cursor, match.start);

    if (source && source.displayMode === match.displayMode) {
      result += source.sourceMarkdown;
      sourceIndex += 1;
    } else {
      result += match.sourceMarkdown;
    }

    cursor = match.end;
  });

  result += serializedMarkdown.slice(cursor);
  return result;
}

function getDocChildren(doc: ProseMirrorNode): ProseMirrorNode[] {
  const content = (doc as unknown as { content?: { content?: ProseMirrorNode[] } })?.content?.content;
  return Array.isArray(content) ? content : [];
}

function isEmptyParagraph(node: ProseMirrorNode | null | undefined): boolean {
  return (
    !!node &&
    node.type?.name === 'paragraph' &&
    !isImageOnlyParagraph(node) &&
    (node.textContent || '').trim().length === 0
  );
}

function isTrailingSpecialBlock(node: ProseMirrorNode | null | undefined): boolean {
  return !!node && TRAILING_EDITABLE_BLOCK_TYPES.has(node.type?.name || '');
}

function hasSyntheticTrailingParagraph(doc: ProseMirrorNode): boolean {
  const children = getDocChildren(doc);
  if (children.length < 2) {
    return false;
  }

  const lastNode = children[children.length - 1];
  return (
    isEmptyParagraph(lastNode) &&
    getTrailingSpecialSourceSpanLength(children.slice(0, -1)) > 0
  );
}

function stripSyntheticTrailingParagraph(
  editor: Editor,
  doc: ProseMirrorNode,
  serializedMarkdown: string,
): { doc: ProseMirrorNode; markdown: string } {
  if (!hasSyntheticTrailingParagraph(doc)) {
    return { doc, markdown: serializedMarkdown };
  }

  try {
    const nextJson = doc.toJSON();
    if (!Array.isArray(nextJson.content) || nextJson.content.length < 2) {
      return { doc, markdown: serializedMarkdown };
    }

    nextJson.content = nextJson.content.slice(0, -1);
    const strippedDoc = editor.state.schema.nodeFromJSON(nextJson);
    const serializer = editor.storage?.markdown?.serializer;
    const nextMarkdown =
      typeof serializer?.serialize === 'function'
        ? serializer.serialize(strippedDoc)
        : serializedMarkdown.replace(/(?:\r?\n){2,}$/, '\n');

    return {
      doc: strippedDoc,
      markdown: nextMarkdown,
    };
  } catch {
    return {
      doc,
      markdown: serializedMarkdown.replace(/(?:\r?\n){2,}$/, '\n'),
    };
  }
}

// This paragraph is editor chrome: it lets the user continue after a special
// source block, but is intentionally omitted from serialized Markdown.
export const GPDOC_SYNTHETIC_TRAILING_PARAGRAPH_META = 'gpdocSyntheticTrailingParagraph';

export function ensureTrailingEditableParagraph(editor: Editor | null | undefined): boolean {
  if (!editor || editor.isDestroyed) {
    return false;
  }

  const doc = editor.state?.doc;
  const paragraph = editor.state?.schema?.nodes?.paragraph;
  const children = doc ? getDocChildren(doc) : [];
  const lastChild = children[children.length - 1];

  if (
    !doc ||
    !paragraph ||
    !lastChild ||
    isEmptyParagraph(lastChild) ||
    getTrailingSpecialSourceSpanLength(children) === 0
  ) {
    return false;
  }

  try {
    const trailingParagraph = paragraph.createAndFill?.() || paragraph.create();
    const transaction = editor.state.tr.insert(doc.content.size, trailingParagraph);
    transaction.setMeta(GPDOC_SYNTHETIC_TRAILING_PARAGRAPH_META, true);
    transaction.setMeta('addToHistory', false);
    editor.view.dispatch(transaction);
    return true;
  } catch {
    return false;
  }
}

export function getEditorMarkdown(editor: Editor | null | undefined): string {
  const markdown = editor?.storage?.markdown?.getMarkdown?.() ?? '';
  const doc = editor?.state?.doc;

  if (!editor || !markdown || !doc) {
    return markdown;
  }

  const stripped = stripSyntheticTrailingParagraph(editor, doc, markdown);
  return restoreFormulaMarkdownSources(stripped.markdown, stripped.doc);
}
