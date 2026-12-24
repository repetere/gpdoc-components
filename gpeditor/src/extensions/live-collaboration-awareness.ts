import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import {
  getBlockGutterRowMetadata,
  type BlockGutterRowMetadata,
} from './block-gutter';

export type LiveCursorPosition = {
  from?: number;
  to?: number;
  anchor?: number;
  head?: number;
  pos?: number;
  gpdocPosition?: number;
  proseMirrorPosition?: number;
  line?: number;
  column?: number;
  lineNumber?: number;
  offset?: number;
  editor?: string;
  source?: string;
};

export type LiveSelectionRange = {
  from?: number;
  to?: number;
  anchor?: number;
  head?: number;
  gpdocFrom?: number;
  gpdocTo?: number;
  gpdocHead?: number;
  proseMirrorFrom?: number;
  proseMirrorTo?: number;
  proseMirrorHead?: number;
  empty?: boolean;
  startLineNumber?: number;
  startColumn?: number;
  endLineNumber?: number;
  endColumn?: number;
  selectedText?: string;
};

export type LiveCollaboratorAwareness = {
  userId?: string;
  userName?: string;
  userEmail?: string | null;
  cursor?: LiveCursorPosition & {
    position?: LiveCursorPosition;
  };
  selection?: LiveSelectionRange;
};

type AwarenessState = {
  collaborators: LiveCollaboratorAwareness[];
};

type SourceMappedBlock = {
  visualLineNumber: number;
  node: ProseMirrorNode;
  from: number;
  to: number;
  row?: BlockGutterRowMetadata;
};

type TextBlockSpan = {
  node: ProseMirrorNode;
  from: number;
  text: string;
  textBlockIndex: number;
  topNode: ProseMirrorNode;
};

const liveCollaborationAwarenessKey = new PluginKey<AwarenessState>(
  'gpdoc-live-collaboration-awareness',
);

const COLORS = [
  '#2563eb',
  '#059669',
  '#7c3aed',
  '#d97706',
  '#dc2626',
  '#0891b2',
  '#ea580c',
  '#65a30d',
];

function getUserId(collaborator: LiveCollaboratorAwareness): string {
  return collaborator.userId || collaborator.userEmail || 'anonymous';
}

function getUserName(collaborator: LiveCollaboratorAwareness): string {
  return (
    collaborator.userName ||
    collaborator.userEmail?.split('@')[0] ||
    getUserId(collaborator)
  );
}

function getColor(userId: string): string {
  const hash = userId
    .split('')
    .reduce((total, character) => total + character.charCodeAt(0), 0);
  return COLORS[hash % COLORS.length];
}

function clampPosition(doc: ProseMirrorNode, position: number): number {
  const maxPosition = Math.max(0, doc.content.size);
  return Math.max(0, Math.min(maxPosition, position));
}

function getPlainTextOffsetForLineColumn(
  doc: ProseMirrorNode,
  lineNumber?: number,
  column?: number,
): number | null {
  if (!lineNumber || !column) {
    return null;
  }

  const lines = doc.textBetween(0, doc.content.size, '\n').split('\n');
  const targetLineIndex = Math.max(0, Math.min(lines.length - 1, lineNumber - 1));
  let offset = 0;
  for (let index = 0; index < targetLineIndex; index += 1) {
    offset += lines[index].length + 1;
  }
  return offset + Math.max(0, Math.min(lines[targetLineIndex].length, column - 1));
}

function positionFromPlainTextOffset(doc: ProseMirrorNode, targetOffset: number): number {
  let plainOffset = 0;
  let resolvedPosition = doc.content.size;
  let found = false;
  let sawTextBlock = false;

  doc.descendants((node, position) => {
    if (found) {
      return false;
    }

    if (node.isTextblock) {
      if (sawTextBlock) {
        if (targetOffset <= plainOffset) {
          resolvedPosition = position;
          found = true;
          return false;
        }
        plainOffset += 1;
      }
      sawTextBlock = true;
    }

    if (node.isText) {
      const textLength = node.text?.length || 0;
      const nextOffset = plainOffset + textLength;
      if (targetOffset <= nextOffset) {
        resolvedPosition = position + Math.max(0, targetOffset - plainOffset);
        found = true;
        return false;
      }
      plainOffset = nextOffset;
    }

    return true;
  });

  return clampPosition(doc, resolvedPosition);
}

function resolveLineColumnPosition(
  state: EditorState,
  lineNumber?: number,
  column?: number,
): number | null {
  const sourceMappedPosition = resolveSourceLineColumnPosition(state, lineNumber, column);
  if (sourceMappedPosition !== null) {
    return sourceMappedPosition;
  }

  const doc = state.doc;
  const offset = getPlainTextOffsetForLineColumn(doc, lineNumber, column);
  if (offset === null) {
    return null;
  }
  return positionFromPlainTextOffset(doc, offset);
}

function buildSourceMappedBlocks(
  doc: ProseMirrorNode,
  rowMetadata: Map<number, BlockGutterRowMetadata>,
): SourceMappedBlock[] {
  const blocks: SourceMappedBlock[] = [];
  let visualLineNumber = 1;
  doc.forEach((node, offset) => {
    blocks.push({
      visualLineNumber,
      node,
      from: offset,
      to: offset + node.nodeSize,
      row: rowMetadata.get(visualLineNumber),
    });
    visualLineNumber += 1;
  });
  return blocks;
}

function findSourceMappedBlock(
  blocks: SourceMappedBlock[],
  lineNumber: number,
): SourceMappedBlock | null {
  let fallback: SourceMappedBlock | null = null;

  for (const block of blocks) {
    const sourceFrom = block.row?.sourceFrom;
    const sourceTo = block.row?.sourceTo;
    if (
      Number.isInteger(sourceFrom) &&
      Number.isInteger(sourceTo) &&
      sourceFrom &&
      sourceTo
    ) {
      if (lineNumber >= sourceFrom && lineNumber <= sourceTo) {
        return block;
      }
      if (lineNumber > sourceTo) {
        fallback = block;
        continue;
      }
      if (lineNumber < sourceFrom) {
        return fallback || block;
      }
    }

    if (block.visualLineNumber === lineNumber) {
      return block;
    }
  }

  return fallback;
}

function getTextBlockSpansForBlock(
  doc: ProseMirrorNode,
  block: SourceMappedBlock,
): TextBlockSpan[] {
  const spans: TextBlockSpan[] = [];
  doc.descendants((node, position) => {
    if (position < block.from || position >= block.to) {
      return true;
    }
    if (!node.isTextblock) {
      return true;
    }

    spans.push({
      node,
      from: clampPosition(doc, position + 1),
      text: node.textBetween(0, node.content.size, '\n'),
      textBlockIndex: spans.length,
      topNode: block.node,
    });
    return true;
  });
  return spans;
}

function getTextBlockIndexForSourceLine(
  block: SourceMappedBlock,
  spans: TextBlockSpan[],
  lineNumber: number,
): number {
  if (spans.length <= 1) {
    return 0;
  }

  const sourceFrom = block.row?.sourceFrom || lineNumber;
  let relativeLineIndex = Math.max(0, lineNumber - sourceFrom);
  if (
    block.node.type.name === 'codeBlock' &&
    Number.isInteger(block.row?.sourceTo) &&
    (block.row?.sourceTo || 0) > sourceFrom
  ) {
    relativeLineIndex = Math.max(0, relativeLineIndex - 1);
  }

  return Math.max(0, Math.min(spans.length - 1, relativeLineIndex));
}

function getMarkdownPrefixLength(span: TextBlockSpan): number {
  const topNodeType = span.topNode.type.name;
  const nodeType = span.node.type.name;

  if (nodeType === 'heading') {
    const level = Number(span.node.attrs?.level || 1);
    return Math.max(1, Math.min(6, level)) + 1;
  }

  if (topNodeType === 'orderedList') {
    const order = Number(span.topNode.attrs?.start || span.topNode.attrs?.order || 1);
    return String(order + span.textBlockIndex).length + 2;
  }

  if (topNodeType === 'bulletList') {
    return 2;
  }

  if (topNodeType === 'taskList') {
    return 6;
  }

  if (topNodeType === 'blockquote') {
    return 2;
  }

  return 0;
}

function resolveSourceLineColumnPosition(
  state: EditorState,
  lineNumber?: number,
  column?: number,
): number | null {
  if (!lineNumber || !column) {
    return null;
  }

  const rowMetadata = getBlockGutterRowMetadata(state);
  if (!rowMetadata.size) {
    return null;
  }

  const blocks = buildSourceMappedBlocks(state.doc, rowMetadata);
  const block = findSourceMappedBlock(blocks, lineNumber);
  if (!block) {
    return null;
  }

  const spans = getTextBlockSpansForBlock(state.doc, block);
  if (!spans.length) {
    return clampPosition(state.doc, block.from + 1);
  }

  const span = spans[getTextBlockIndexForSourceLine(block, spans, lineNumber)] || spans[0];
  const rawColumnOffset = Math.max(0, column - 1);
  const renderedOffset = Math.max(0, rawColumnOffset - getMarkdownPrefixLength(span));
  return clampPosition(state.doc, span.from + Math.min(renderedOffset, span.text.length));
}

function resolveCursorPosition(
  state: EditorState,
  collaborator: LiveCollaboratorAwareness,
): number | null {
  const cursorPayload = collaborator.cursor || {};
  const cursor = cursorPayload.position || cursorPayload || {};

  const directPosition =
    typeof cursor.gpdocPosition === 'number'
      ? cursor.gpdocPosition
      : typeof cursor.proseMirrorPosition === 'number'
        ? cursor.proseMirrorPosition
        : typeof cursor.pos === 'number'
          ? cursor.pos
          : typeof cursor.head === 'number'
            ? cursor.head
            : typeof cursor.from === 'number'
              ? cursor.from
              : typeof cursor.to === 'number'
                ? cursor.to
                : null;

  if (cursorPayload.editor === 'gpdoc' && directPosition !== null) {
    return clampPosition(state.doc, directPosition);
  }

  const lineColumnPosition = resolveLineColumnPosition(
    state,
    cursor.lineNumber || cursor.line,
    cursor.column,
  );

  if (lineColumnPosition !== null) {
    return lineColumnPosition;
  }

  return directPosition === null ? null : clampPosition(state.doc, directPosition);
}

function resolveSelectionRange(
  state: EditorState,
  collaborator: LiveCollaboratorAwareness,
): { from: number; to: number; head: number; empty: boolean } | null {
  const selection = collaborator.selection;
  if (!selection) {
    const cursorPosition = resolveCursorPosition(state, collaborator);
    return cursorPosition === null
      ? null
      : {
          from: cursorPosition,
          to: cursorPosition,
          head: cursorPosition,
          empty: true,
        };
  }

  const directFrom =
    typeof selection.gpdocFrom === 'number'
      ? selection.gpdocFrom
      : typeof selection.proseMirrorFrom === 'number'
        ? selection.proseMirrorFrom
        : typeof selection.from === 'number'
          ? selection.from
          : typeof selection.anchor === 'number'
            ? selection.anchor
            : null;
  const directTo =
    typeof selection.gpdocTo === 'number'
      ? selection.gpdocTo
      : typeof selection.proseMirrorTo === 'number'
        ? selection.proseMirrorTo
        : typeof selection.to === 'number'
          ? selection.to
          : typeof selection.head === 'number'
            ? selection.head
            : null;
  const directHead =
    typeof selection.gpdocHead === 'number'
      ? selection.gpdocHead
      : typeof selection.proseMirrorHead === 'number'
        ? selection.proseMirrorHead
        : typeof selection.head === 'number'
          ? selection.head
          : directTo;

  if (collaborator.cursor?.editor === 'gpdoc' && directFrom !== null && directTo !== null) {
    const from = clampPosition(state.doc, Math.min(directFrom, directTo));
    const to = clampPosition(state.doc, Math.max(directFrom, directTo));
    return {
      from,
      to,
      head: clampPosition(state.doc, directHead ?? directTo),
      empty: selection.empty ?? from === to,
    };
  }

  const lineColumnFrom = resolveLineColumnPosition(
    state,
    selection.startLineNumber,
    selection.startColumn,
  );
  const lineColumnTo = resolveLineColumnPosition(
    state,
    selection.endLineNumber,
    selection.endColumn,
  );

  const from = lineColumnFrom ?? directFrom;
  const to = lineColumnTo ?? directTo;

  if (from === null || to === null) {
    const cursorPosition = resolveCursorPosition(state, collaborator);
    return cursorPosition === null
      ? null
      : {
          from: cursorPosition,
          to: cursorPosition,
          head: cursorPosition,
          empty: true,
        };
  }

  const clampedFrom = clampPosition(state.doc, Math.min(from, to));
  const clampedTo = clampPosition(state.doc, Math.max(from, to));
  const lineColumnHead = resolveLineColumnPosition(
    state,
    selection.endLineNumber,
    selection.endColumn,
  );
  const head =
    lineColumnHead !== null
      ? lineColumnHead
      : directHead !== null
        ? clampPosition(state.doc, directHead)
        : clampedTo;

  return {
    from: clampedFrom,
    to: clampedTo,
    head,
    empty: selection.empty ?? clampedFrom === clampedTo,
  };
}

function createCursorWidget(
  collaborator: LiveCollaboratorAwareness,
  color: string,
): HTMLElement {
  const node = document.createElement('span');
  node.className = 'gpdoc-live-cursor';
  node.style.setProperty('--gpdoc-live-color', color);
  node.setAttribute('data-user-id', getUserId(collaborator));
  node.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.className = 'gpdoc-live-cursor-label';
  label.textContent = getUserName(collaborator);
  node.appendChild(label);

  return node;
}

function buildDecorations(
  state: EditorState,
  collaborators: LiveCollaboratorAwareness[],
): DecorationSet {
  const decorations: Decoration[] = [];

  collaborators.forEach((collaborator) => {
    const userId = getUserId(collaborator);
    const range = resolveSelectionRange(state, collaborator);
    if (!range) {
      return;
    }

    const color = getColor(userId);
    if (!range.empty && range.to > range.from) {
      decorations.push(
        Decoration.inline(range.from, range.to, {
          class: 'gpdoc-live-selection',
          style: `background-color: ${color}2e; box-shadow: inset 0 -2px 0 ${color};`,
          title: `${getUserName(collaborator)} selected text`,
        }),
      );
    }

    decorations.push(
      Decoration.widget(
        clampPosition(state.doc, range.head),
        () => createCursorWidget(collaborator, color),
        {
          key: `gpdoc-live-cursor-${userId}`,
          side: -1,
        },
      ),
    );
  });

  return DecorationSet.create(state.doc, decorations);
}

// @spec COLLAB-007, COLLAB-017
export const LiveCollaborationAwareness = Extension.create({
  name: 'liveCollaborationAwareness',

  addProseMirrorPlugins() {
    return [
      new Plugin<AwarenessState>({
        key: liveCollaborationAwarenessKey,
        state: {
          init: () => ({ collaborators: [] }),
          apply(transaction, previous) {
            const meta = transaction.getMeta(liveCollaborationAwarenessKey);
            if (meta?.type === 'set-collaborators') {
              return {
                collaborators: Array.isArray(meta.collaborators)
                  ? meta.collaborators
                  : [],
              };
            }
            return previous;
          },
        },
        props: {
          decorations(state) {
            const pluginState = liveCollaborationAwarenessKey.getState(state);
            return buildDecorations(state, pluginState?.collaborators || []);
          },
        },
      }),
    ];
  },
});

export function setLiveCollaborationAwareness(
  editor: Editor | null | undefined,
  collaborators: LiveCollaboratorAwareness[] = [],
): boolean {
  if (
    !editor ||
    editor.isDestroyed ||
    !editor.view ||
    typeof editor.view.dispatch !== 'function'
  ) {
    return false;
  }

  editor.view.dispatch(
    editor.state.tr.setMeta(liveCollaborationAwarenessKey, {
      type: 'set-collaborators',
      collaborators,
    }),
  );
  return true;
}
