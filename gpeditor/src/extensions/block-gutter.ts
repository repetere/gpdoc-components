import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface BlockGutterRowMetadata {
  visualLineNumber: number;
  sourceFrom?: number;
  sourceTo?: number;
  commentState?: 'open' | 'resolved' | null;
  suggestionState?: 'added' | 'modified' | 'deleted' | null;
  suggestionCount?: number;
}

interface BlockGutterState {
  rowMetadata: Map<number, BlockGutterRowMetadata>;
  decorations: DecorationSet;
}

const blockGutterPluginKey = new PluginKey<BlockGutterState>('blockGutter');

export const GPDOC_GUTTER_LINE_COMMENT_EVENT = 'gpdoc-gutter-line-comment';

function normalizeRowMetadata(
  rowMetadata: BlockGutterRowMetadata[] = [],
): Map<number, BlockGutterRowMetadata> {
  const next = new Map<number, BlockGutterRowMetadata>();
  rowMetadata.forEach((row) => {
    const visualLineNumber = Number.parseInt(`${row?.visualLineNumber || ''}`, 10);
    if (!Number.isInteger(visualLineNumber) || visualLineNumber <= 0) return;
    next.set(visualLineNumber, {
      visualLineNumber,
      sourceFrom: Number.isInteger(row?.sourceFrom) ? row.sourceFrom : undefined,
      sourceTo: Number.isInteger(row?.sourceTo) ? row.sourceTo : undefined,
      commentState:
        row?.commentState === 'open' || row?.commentState === 'resolved'
          ? row.commentState
          : null,
      suggestionState:
        row?.suggestionState === 'added'
        || row?.suggestionState === 'modified'
        || row?.suggestionState === 'deleted'
          ? row.suggestionState
          : null,
      suggestionCount:
        Number.isInteger(row?.suggestionCount) && (row?.suggestionCount || 0) > 0
          ? row.suggestionCount
          : undefined,
    });
  });
  return next;
}

function buildGutterDecorations(
  doc: ProseMirrorNode,
  rowMetadata: Map<number, BlockGutterRowMetadata> = new Map(),
): DecorationSet {
  const decorations: Decoration[] = [];
  let lineNumber = 1;

  doc.forEach((node, offset) => {
    const row = rowMetadata.get(lineNumber);
    const classes = ['gpdoc-gutter-row'];
    if (row?.commentState === 'open') {
      classes.push('gpdoc-comment-line');
    } else if (row?.commentState === 'resolved') {
      classes.push('gpdoc-comment-resolved-line');
    }
    if (row?.suggestionState) {
      classes.push('gpdoc-suggestion-line');
      classes.push(`gpdoc-suggestion-${row.suggestionState}-line`);
    }

    const attrs: Record<string, string> = {
      class: classes.join(' '),
      'data-gpdoc-line': String(lineNumber),
    };

    if (Number.isInteger(row?.sourceFrom) && (row?.sourceFrom || 0) > 0) {
      attrs['data-gpdoc-source-from'] = String(row?.sourceFrom);
    }
    if (Number.isInteger(row?.sourceTo) && (row?.sourceTo || 0) > 0) {
      attrs['data-gpdoc-source-to'] = String(row?.sourceTo);
    }
    if (row?.suggestionState) {
      attrs['data-gpdoc-suggestion-state'] = row.suggestionState;
    }
    const suggestionCount = row?.suggestionCount ?? 0;
    if (Number.isInteger(suggestionCount) && suggestionCount > 0) {
      attrs['data-gpdoc-suggestion-count'] = String(suggestionCount);
    }

    decorations.push(
      Decoration.node(
        offset,
        offset + node.nodeSize,
        attrs,
        { key: `gutter-${lineNumber}` },
      ),
    );
    lineNumber++;
  });

  return DecorationSet.create(doc, decorations);
}

export function setBlockGutterRowMetadata(
  editor: Editor | null,
  rowMetadata: BlockGutterRowMetadata[],
): boolean {
  if (!editor || editor.isDestroyed) return false;
  editor.view.dispatch(
    editor.state.tr.setMeta(blockGutterPluginKey, {
      rowMetadata,
    }),
  );
  return true;
}

export function getBlockGutterRowMetadata(
  state: EditorState,
): Map<number, BlockGutterRowMetadata> {
  return blockGutterPluginKey.getState(state)?.rowMetadata ?? new Map();
}

export const BlockGutter = Extension.create({
  name: 'blockGutter',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: blockGutterPluginKey,
        state: {
          init(_, { doc }) {
            const rowMetadata = new Map<number, BlockGutterRowMetadata>();
            return {
              rowMetadata,
              decorations: buildGutterDecorations(doc, rowMetadata),
            };
          },
          apply(tr, pluginState) {
            let rowMetadata = pluginState?.rowMetadata || new Map<number, BlockGutterRowMetadata>();
            const meta = tr.getMeta(blockGutterPluginKey) as
              | { rowMetadata?: BlockGutterRowMetadata[] }
              | undefined;

            if (meta?.rowMetadata) {
              rowMetadata = normalizeRowMetadata(meta.rowMetadata);
            }

            if (tr.docChanged || meta?.rowMetadata) {
              return {
                rowMetadata,
                decorations: buildGutterDecorations(tr.doc, rowMetadata),
              };
            }

            return pluginState;
          },
        },
        props: {
          decorations(state) {
            return this.getState(state)?.decorations ?? DecorationSet.empty;
          },
          // @spec EDITOR-GPDOC-REVIEW-034, EDITOR-GPDOC-GUTTER-019
          handleClick(view, _pos, event) {
            const target = event.target;
            if (!(target instanceof HTMLElement)) return false;

            let row = target.closest('.gpdoc-gutter-row');
            if (!(row instanceof HTMLElement)) {
              row = Array.from(
                view.dom.querySelectorAll<HTMLElement>('.gpdoc-gutter-row'),
              ).find((candidate) => {
                const rect = candidate.getBoundingClientRect();
                return (
                  event.clientX < rect.left
                  && event.clientY >= rect.top
                  && event.clientY <= rect.bottom
                );
              }) || null;
            }
            if (!(row instanceof HTMLElement)) return false;

            const rowRect = row.getBoundingClientRect();
            if (event.clientX >= rowRect.left) return false;

            const visualLineNumber = Number.parseInt(
              row.getAttribute('data-gpdoc-line') || '',
              10,
            );
            const sourceLineNumber = Number.parseInt(
              row.getAttribute('data-gpdoc-source-from') || '',
              10,
            );
            const lineNumber = Number.isInteger(sourceLineNumber) && sourceLineNumber > 0
              ? sourceLineNumber
              : visualLineNumber;
            if (
              !Number.isInteger(lineNumber)
              || lineNumber <= 0
              || !Number.isInteger(visualLineNumber)
              || visualLineNumber <= 0
            ) {
              return false;
            }

            event.preventDefault();
            event.stopPropagation();
            view.dom.dispatchEvent(
              new CustomEvent(GPDOC_GUTTER_LINE_COMMENT_EVENT, {
                bubbles: true,
                detail: Object.freeze({
                  lineNumber,
                  visualLineNumber,
                  lineContent: row.textContent || '',
                }),
              }),
            );
            return true;
          },
        },
      }),
    ];
  },
});
