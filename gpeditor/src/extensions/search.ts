import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface SearchOptions {
  query?: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  currentIndex?: number;
}

export interface SearchMatch {
  from: number;
  to: number;
}

interface SearchPluginState {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  currentIndex: number;
  matches: SearchMatch[];
  decorations: DecorationSet;
}

export interface SearchResult {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  count: number;
  currentIndex: number;
}

const searchPluginKey = new PluginKey<SearchPluginState>('gpdocSearch');

function isWordChar(char: string | undefined): boolean {
  return !!char && /[A-Za-z0-9_]/.test(char);
}

function isWholeWordMatch(text: string, start: number, end: number): boolean {
  return !isWordChar(text[start - 1]) && !isWordChar(text[end]);
}

function collectSearchMatches(
  doc: ProseMirrorNode,
  query: string,
  options: Pick<SearchPluginState, 'caseSensitive' | 'wholeWord'>,
): SearchMatch[] {
  if (!query) return [];

  const matches: SearchMatch[] = [];
  const needle = options.caseSensitive ? query : query.toLowerCase();
  if (!needle) return matches;

  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true;

    const sourceText = node.text;
    const haystack = options.caseSensitive ? sourceText : sourceText.toLowerCase();
    let index = haystack.indexOf(needle);

    while (index !== -1) {
      const end = index + needle.length;
      if (!options.wholeWord || isWholeWordMatch(sourceText, index, end)) {
        matches.push({
          from: pos + index,
          to: pos + end,
        });
      }
      index = haystack.indexOf(needle, index + Math.max(needle.length, 1));
    }

    return true;
  });

  return matches;
}

function normalizeCurrentIndex(currentIndex: number, count: number): number {
  if (count <= 0) return -1;
  if (!Number.isInteger(currentIndex)) return 0;
  if (currentIndex < 0) return count - 1;
  if (currentIndex >= count) return 0;
  return currentIndex;
}

function buildSearchDecorations(
  doc: ProseMirrorNode,
  matches: SearchMatch[],
  currentIndex: number,
): DecorationSet {
  if (!matches.length) return DecorationSet.empty;

  return DecorationSet.create(
    doc,
    matches.map((match, index) =>
      Decoration.inline(
        match.from,
        match.to,
        {
          class:
            index === currentIndex
              ? 'gpdoc-search-match gpdoc-search-match-current'
              : 'gpdoc-search-match',
          'data-gpdoc-search-index': String(index),
        },
        { key: `gpdoc-search-${index}-${match.from}-${match.to}` },
      ),
    ),
  );
}

function buildSearchState(
  doc: ProseMirrorNode,
  options: SearchOptions,
  previousState?: SearchPluginState,
): SearchPluginState {
  const query =
    typeof options.query === 'string'
      ? options.query
      : previousState?.query || '';
  const caseSensitive =
    typeof options.caseSensitive === 'boolean'
      ? options.caseSensitive
      : previousState?.caseSensitive || false;
  const wholeWord =
    typeof options.wholeWord === 'boolean'
      ? options.wholeWord
      : previousState?.wholeWord || false;

  const matches = collectSearchMatches(doc, query, { caseSensitive, wholeWord });
  const requestedIndex =
    typeof options.currentIndex === 'number'
      ? options.currentIndex
      : previousState?.currentIndex ?? 0;
  const currentIndex = normalizeCurrentIndex(requestedIndex, matches.length);

  return {
    query,
    caseSensitive,
    wholeWord,
    currentIndex,
    matches,
    decorations: buildSearchDecorations(doc, matches, currentIndex),
  };
}

function resultFromState(state?: SearchPluginState): SearchResult {
  return {
    query: state?.query || '',
    caseSensitive: state?.caseSensitive || false,
    wholeWord: state?.wholeWord || false,
    count: state?.matches.length || 0,
    currentIndex: state?.currentIndex ?? -1,
  };
}

export function getSearchResult(editor: Editor | null): SearchResult {
  if (!editor || editor.isDestroyed) return resultFromState();
  return resultFromState(searchPluginKey.getState(editor.state));
}

export function setSearchQuery(
  editor: Editor | null,
  options: SearchOptions,
): SearchResult {
  if (!editor || editor.isDestroyed) return resultFromState();
  editor.view.dispatch(editor.state.tr.setMeta(searchPluginKey, options));
  return getSearchResult(editor);
}

export function clearSearch(editor: Editor | null): SearchResult {
  return setSearchQuery(editor, {
    query: '',
    currentIndex: -1,
  });
}

export function selectSearchMatch(
  editor: Editor | null,
  index: number,
): SearchResult {
  if (!editor || editor.isDestroyed) return resultFromState();

  const state = searchPluginKey.getState(editor.state);
  if (!state || !state.matches.length) return resultFromState(state);

  const currentIndex = normalizeCurrentIndex(index, state.matches.length);
  const match = state.matches[currentIndex];
  const tr = editor.state.tr
    .setMeta(searchPluginKey, { currentIndex })
    .setSelection(TextSelection.create(editor.state.doc, match.from, match.to))
    .scrollIntoView();

  editor.view.dispatch(tr);
  editor.view.focus();
  return getSearchResult(editor);
}

export function findNextSearchMatch(
  editor: Editor | null,
  direction: 1 | -1 = 1,
): SearchResult {
  if (!editor || editor.isDestroyed) return resultFromState();
  const state = searchPluginKey.getState(editor.state);
  if (!state || !state.matches.length) return resultFromState(state);

  const nextIndex =
    state.currentIndex < 0
      ? 0
      : state.currentIndex + (direction === -1 ? -1 : 1);
  return selectSearchMatch(editor, nextIndex);
}

export function replaceCurrentSearchMatch(
  editor: Editor | null,
  replacement: string,
): SearchResult {
  if (!editor || editor.isDestroyed) return resultFromState();
  const state = searchPluginKey.getState(editor.state);
  if (!state || !state.matches.length || state.currentIndex < 0) {
    return resultFromState(state);
  }

  const match = state.matches[state.currentIndex];
  editor.view.dispatch(
    editor.state.tr
      .insertText(replacement, match.from, match.to)
      .setMeta(searchPluginKey, { currentIndex: state.currentIndex }),
  );

  const nextState = searchPluginKey.getState(editor.state);
  if (nextState?.matches.length) {
    return selectSearchMatch(
      editor,
      Math.min(state.currentIndex, nextState.matches.length - 1),
    );
  }

  return getSearchResult(editor);
}

export function replaceAllSearchMatches(
  editor: Editor | null,
  replacement: string,
): SearchResult {
  if (!editor || editor.isDestroyed) return resultFromState();
  const state = searchPluginKey.getState(editor.state);
  if (!state || !state.matches.length) return resultFromState(state);

  let tr = editor.state.tr;
  [...state.matches].reverse().forEach((match) => {
    tr = tr.insertText(replacement, match.from, match.to);
  });
  tr = tr.setMeta(searchPluginKey, { currentIndex: 0 });
  editor.view.dispatch(tr);

  const nextState = searchPluginKey.getState(editor.state);
  if (nextState?.matches.length) {
    return selectSearchMatch(editor, 0);
  }

  return getSearchResult(editor);
}

export const Search = Extension.create({
  name: 'gpdocSearch',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: searchPluginKey,
        state: {
          init(_, { doc }) {
            return buildSearchState(doc, {});
          },
          apply(tr, pluginState) {
            const meta = tr.getMeta(searchPluginKey) as SearchOptions | undefined;
            if (tr.docChanged || meta) {
              return buildSearchState(tr.doc, meta || {}, pluginState);
            }
            return pluginState;
          },
        },
        props: {
          decorations(state) {
            return this.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
