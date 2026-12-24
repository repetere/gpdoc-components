import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { EditorContent } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import { useMarkdownEditor } from './hooks/useMarkdownEditor';
import { BubbleToolbar } from './components/BubbleToolbar';
import { FloatingBlockMenu } from './components/FloatingBlockMenu';
import { TableEditOverlay } from './components/TableEditOverlay';
import { ImageEditOverlay } from './components/ImageEditOverlay';
import { CodeBlockCopyOverlay } from './components/CodeBlockCopyOverlay';
import { CommentMarkers } from './components/CommentMarkers';
import {
  GPDOC_GUTTER_LINE_COMMENT_EVENT,
  setBlockGutterRowMetadata,
} from './extensions/block-gutter';
import {
  clearSearch,
  findNextSearchMatch,
  getSearchResult,
  replaceAllSearchMatches,
  replaceCurrentSearchMatch,
  selectSearchMatch,
  setSearchQuery,
} from './extensions/search';
import { setSpecialPreviewContext } from './extensions/special-previews';
import {
  isStandalonePageBreakMarkdown,
  normalizePageBreakMarkdown,
} from './extensions/page-break';
import { setLiveCollaborationAwareness } from './extensions/live-collaboration-awareness';
import { getInlineSuggestionBlockTargets, setInlineSuggestions } from './extensions/inline-suggestions';
import type { GpdocEditorProps, GpdocEditorRef } from './types';
import { getDesignThemeStyle } from './design-theme';
import { syncRenderedTableDisplayOptions } from './utils/tableDisplay';

const DEFAULT_PREVIEW_CONTEXT = Object.freeze({}) as NonNullable<
  GpdocEditorProps['previewContext']
>;
const DEFAULT_COLLABORATION_AWARENESS: NonNullable<
  GpdocEditorProps['collaborationAwareness']
> = [];
const DEFAULT_SUGGESTIONS: NonNullable<GpdocEditorProps['suggestions']> = [];

class EditorChromeBoundary extends React.Component<
  { children: React.ReactNode; name: string },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode; name: string }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`[GPDoc][EditorChrome] ${this.props.name} failed`, error);
  }

  render() {
    if (this.state.hasError) {
      return null;
    }

    return this.props.children;
  }
}

function runWithProseMirrorDomObserverPaused<T>(editor: NonNullable<ReturnType<typeof useMarkdownEditor>['editor']>, callback: () => T): T {
  const domObserver = (editor.view as unknown as {
    domObserver?: {
      observer?: MutationObserver;
      start: () => void;
      stop: () => void;
    };
  }).domObserver;

  if (!domObserver) {
    return callback();
  }

  domObserver.stop();
  domObserver.observer?.takeRecords();
  try {
    return callback();
  } finally {
    domObserver.observer?.takeRecords();
    domObserver.start();
  }
}

function insertMarkdownAtSelection(
  editor: NonNullable<ReturnType<typeof useMarkdownEditor>['editor']>,
  markdown: string,
  range: { from: number; to: number } = editor.state.selection,
  isolateHistory = false,
): boolean {
  const normalizedMarkdown = normalizePageBreakMarkdown(markdown);
  const { from, to } = range;
  const content = isStandalonePageBreakMarkdown(normalizedMarkdown)
    ? { type: 'pageBreak' }
    : normalizedMarkdown;

  const chain = editor.chain().focus();
  if (isolateHistory) chain.command(({ tr }) => { closeHistory(tr); return true; });
  return chain.insertContentAt({ from, to }, content).run();
}

function getLineColumnForPosition(
  editor: NonNullable<ReturnType<typeof useMarkdownEditor>['editor']>,
  position: number,
): { lineNumber: number; column: number } {
  const textBefore = editor.state.doc.textBetween(0, position, '\n');
  const lines = textBefore.split('\n');
  return {
    lineNumber: lines.length,
    column: (lines[lines.length - 1]?.length || 0) + 1,
  };
}

function readPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function readCreatedAtInstant(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : null;
}

function compareCommentThreads(
  left: NonNullable<GpdocEditorProps['commentThreads']>[number],
  right: NonNullable<GpdocEditorProps['commentThreads']>[number],
): number {
  const leftResolved = left.resolved === true;
  const rightResolved = right.resolved === true;
  if (leftResolved !== rightResolved) {
    return leftResolved ? 1 : -1;
  }

  const leftCreatedAt = readCreatedAtInstant(left.createdAt);
  const rightCreatedAt = readCreatedAtInstant(right.createdAt);
  if (leftCreatedAt !== rightCreatedAt) {
    if (leftCreatedAt === null) return 1;
    if (rightCreatedAt === null) return -1;
    return leftCreatedAt - rightCreatedAt;
  }

  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function getThreadLogicalBlockNumber(
  thread: NonNullable<GpdocEditorProps['commentThreads']>[number],
): number | undefined {
  return (
    readPositiveInteger(thread.logicalBlockNumber) ??
    readPositiveInteger(thread.target?.logicalBlockNumber) ??
    readPositiveInteger(thread.lineNumber) ??
    readPositiveInteger(thread.line) ??
    readPositiveInteger(thread.target?.lineNumber) ??
    readPositiveInteger(thread.target?.line)
  );
}

function getDocumentBlockTexts(editor: NonNullable<ReturnType<typeof useMarkdownEditor>['editor']>): string[] {
  const blocks: string[] = [];
  const document = editor.state?.doc as { descendants?: (callback: (node: { isTextblock?: boolean; textContent?: string }) => boolean) => void } | undefined;
  if (typeof document?.descendants !== 'function') return blocks;
  document.descendants((node) => {
    if (node.isTextblock) blocks.push(node.textContent?.trim() || '');
    return true;
  });
  return blocks;
}

function resolveBlockNumberByContent(
  blockTexts: string[],
  preferredBlockNumber: number | undefined,
  values: Array<string | undefined>,
): number | undefined {
  if (preferredBlockNumber && preferredBlockNumber <= blockTexts.length) {
    const preferred = blockTexts[preferredBlockNumber - 1];
    if (values.some((value) => value && value === preferred)) return preferredBlockNumber;
  }
  const matches = blockTexts
    .map((text, index) => ({ text, lineNumber: index + 1 }))
    .filter(({ text }) => values.some((value) => value && value === text));
  return matches.length === 1 ? matches[0]?.lineNumber : undefined;
}

function getGutterRow(event: React.MouseEvent<HTMLDivElement>): HTMLElement | null {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return null;
  const row = target.closest('.gpdoc-gutter-row');
  if (!(row instanceof HTMLElement) || !event.currentTarget.contains(row)) return null;
  return event.clientX < row.getBoundingClientRect().left ? row : null;
}

// @spec EDITOR-GPDOC-THEME-003, EDITOR-GPDOC-THEME-007, EDITOR-GPDOC-THEME-008, EDITOR-GPDOC-THEME-009, EDITOR-GPDOC-THEME-010, EDITOR-GPDOC-THEME-032, EDITOR-GPDOC-DATA-003, EDITOR-GPDOC-DATA-021, EDITOR-GPDOC-DATA-022
export const GpdocEditor = forwardRef<GpdocEditorRef, GpdocEditorProps>(
  (
    {
      value = '',
      onChange,
      theme = 'light',
      designTheme = null,
      gutterVisible = true,
      fitContentToWindow = false,
      allowTablesToOverflow = true,
      tableEditMode = 'toolbar',
      imageEditMode = 'disabled',
      placeholder = 'Start writing...',
      editable = true,
      className = '',
      overlayClassName = '',
      overlayTabIndex = -1,
      style,
      autofocus = false,
      previewContext = DEFAULT_PREVIEW_CONTEXT,
      onDataVariablesOpen,
      collaborationAwareness = DEFAULT_COLLABORATION_AWARENESS,
      suggestions = DEFAULT_SUGGESTIONS,
      onSelectionChange,
      commentThreads = [],
      showResolvedComments = true,
      activeCommentThreadId = null,
      onCommentThreadOpen,
      onCommentCreate,
      onGutterCommentCreate,
      onGutterLineCommentCreate,
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const [activeDesignTheme, setActiveDesignTheme] = useState(designTheme);
    const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
    const setRootRef = useCallback((node: HTMLDivElement | null) => {
      rootRef.current = node;
      setRootElement((current) => current === node ? current : node);
    }, []);
    const latestValueRef = useRef(value);
    const latestSourceMarkdownRef = useRef(value);
    const handleChange = useCallback(
      (md: string) => {
        latestValueRef.current = md;
        latestSourceMarkdownRef.current = md;
        onChange?.(md);
      },
      [onChange],
    );
    const { editor, getMarkdown, setContent } = useMarkdownEditor({
      value,
      onChange: handleChange,
      placeholder,
      editable,
      autofocus,
      gutterVisible,
    });
    const gutterMetadataEditorRef = useRef<unknown>(null);
    const gutterMetadataSignatureRef = useRef<string | null>(null);
    const latestGetMarkdownRef = useRef(getMarkdown);
    const syncTableDisplayOptionsRef = useRef<() => void>(() => {});

    useEffect(() => {
      setActiveDesignTheme(designTheme);
    }, [designTheme]);

    const effectivePreviewContext = useMemo(
      () => ({ ...previewContext, ...(onDataVariablesOpen ? { onDataVariablesOpen } : {}) }),
      [onDataVariablesOpen, previewContext],
    );
    const designThemeStyle = useMemo(
      () => getDesignThemeStyle(activeDesignTheme),
      [activeDesignTheme],
    );

    useEffect(() => {
      latestValueRef.current = value;
      latestSourceMarkdownRef.current = value;
      latestGetMarkdownRef.current = getMarkdown;
    }, [getMarkdown, value]);

    useEffect(() => {
      setSpecialPreviewContext(editor, effectivePreviewContext);
    }, [editor, effectivePreviewContext, theme]);

    useEffect(() => {
      setLiveCollaborationAwareness(editor, collaborationAwareness);
    }, [editor, collaborationAwareness]);

    useEffect(() => {
      setInlineSuggestions(editor, suggestions, value);
    }, [editor, suggestions, value]);

    useEffect(() => {
      if (!editor || editor.isDestroyed || !onSelectionChange) return undefined;

      const emitSelectionChange = () => {
        if (!editor || editor.isDestroyed) return;
        const { selection } = editor.state;
        const anchor = getLineColumnForPosition(editor, selection.anchor);
        const head = getLineColumnForPosition(editor, selection.head);

        onSelectionChange({
          source: 'gpdoc',
          position: {
            from: selection.head,
            to: selection.head,
            anchor: selection.anchor,
            head: selection.head,
            lineNumber: head.lineNumber,
            line: head.lineNumber,
            column: head.column,
          },
          selection: {
            from: selection.from,
            to: selection.to,
            anchor: selection.anchor,
            head: selection.head,
            empty: selection.empty,
            startLineNumber: anchor.lineNumber,
            startColumn: anchor.column,
            endLineNumber: head.lineNumber,
            endColumn: head.column,
            selectedText: editor.state.doc.textBetween(selection.from, selection.to, '\n'),
          },
        });
      };

      emitSelectionChange();
      editor.on('selectionUpdate', emitSelectionChange);

      return () => {
        editor.off('selectionUpdate', emitSelectionChange);
      };
    }, [editor, onSelectionChange]);

    // @spec EDITOR-GPDOC-GUTTER-023, EDITOR-GPDOC-GUTTER-028
    const visibleThreadsByBlock = useMemo(() => {
      const next = new Map<number, NonNullable<GpdocEditorProps['commentThreads']>>();
      commentThreads.forEach((thread) => {
        if (!thread?.id || (!showResolvedComments && thread.resolved === true)) return;
        const logicalBlockNumber = getThreadLogicalBlockNumber(thread);
        if (!logicalBlockNumber) return;
        const threads = next.get(logicalBlockNumber) || [];
        threads.push(thread);
        next.set(logicalBlockNumber, threads);
      });
      next.forEach((threads) => threads.sort(compareCommentThreads));
      return next;
    }, [commentThreads, showResolvedComments]);

    // @spec CLI-065, EDITOR-GPDOC-GUTTER-023, EDITOR-GPDOC-SUGGESTION-003
    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      const syncGutterMetadata = () => {
        if (editor.isDestroyed) return;
        const blockTexts = getDocumentBlockTexts(editor);
        const rows = new Map<number, { visualLineNumber: number; commentState?: 'open' | 'resolved'; suggestionState?: 'added' | 'modified' | 'deleted'; suggestionCount?: number }>();

        visibleThreadsByBlock.forEach((threads, logicalBlockNumber) => {
          const thread = threads[0];
          const target = thread?.target || {};
          const lineNumber = resolveBlockNumberByContent(
            blockTexts,
            logicalBlockNumber,
            [target.selectedText, target.lineContent, thread?.selectedText, thread?.lineContent],
          );
          if (!lineNumber) return;
          rows.set(lineNumber, {
            visualLineNumber: lineNumber,
            commentState: threads.every((candidate) => candidate.resolved === true) ? 'resolved' : 'open',
            suggestionCount: threads.length,
          });
        });

        getInlineSuggestionBlockTargets(editor).forEach((suggestion) => {
          const lineNumber = suggestion.logicalBlockNumber;
          const current = rows.get(lineNumber) || { visualLineNumber: lineNumber };
          rows.set(lineNumber, { ...current, suggestionState: suggestion.changeType });
        });

        const rowMetadata = [...rows.values()];
        const signature = JSON.stringify(rowMetadata);
        if (gutterMetadataEditorRef.current !== editor) {
          gutterMetadataEditorRef.current = editor;
          gutterMetadataSignatureRef.current = null;
        }
        if (gutterMetadataSignatureRef.current === signature) return;
        gutterMetadataSignatureRef.current = signature;
        setBlockGutterRowMetadata(editor, rowMetadata);
      };

      syncGutterMetadata();
      editor.on('transaction', syncGutterMetadata);
      return () => {
        editor.off('transaction', syncGutterMetadata);
      };
    }, [editor, suggestions, visibleThreadsByBlock]);

    const handleGutterMouseDown = useCallback(
      (event: React.MouseEvent<HTMLDivElement>) => {
        if (!gutterVisible || !getGutterRow(event)) return;
        event.preventDefault();
        event.stopPropagation();
      },
      [gutterVisible],
    );

    // @spec EDITOR-GPDOC-GUTTER-023, EDITOR-GPDOC-GUTTER-024, EDITOR-GPDOC-GUTTER-025, EDITOR-GPDOC-GUTTER-026, EDITOR-GPDOC-GUTTER-027, EDITOR-GPDOC-GUTTER-028, EDITOR-GPDOC-GUTTER-029
    const activateGutterTarget = useCallback(
      (target: {
        logicalBlockNumber: number;
        sourceLineNumber?: number;
        lineContent: string;
      }) => {
        const { logicalBlockNumber, sourceLineNumber } = target;
        const visibleThreads = visibleThreadsByBlock.get(logicalBlockNumber) || [];
        const thread = visibleThreads[0];
        if (thread) {
          if (onCommentThreadOpen) {
            onCommentThreadOpen(thread.id, thread, {
              threadIds: visibleThreads.map((candidate) => candidate.id),
              lineNumber: logicalBlockNumber,
              fallback: false,
              resolved: visibleThreads.every((candidate) => candidate.resolved === true),
            });
          }
          return;
        }

        if (!onGutterCommentCreate && !onGutterLineCommentCreate) return;
        const capturedTarget = Object.freeze({
          logicalBlockNumber,
          ...(sourceLineNumber ? { sourceLineNumber } : {}),
          lineContent: target.lineContent,
        });
        if (onGutterCommentCreate) {
          onGutterCommentCreate(capturedTarget);
          return;
        }

        // @spec EDITOR-GPDOC-REVIEW-034, EDITOR-GPDOC-GUTTER-019
        onGutterLineCommentCreate?.(Object.freeze({
          lineNumber: sourceLineNumber ?? logicalBlockNumber,
          visualLineNumber: logicalBlockNumber,
          lineContent: capturedTarget.lineContent,
        }));
      },
      [
        gutterVisible,
        onCommentThreadOpen,
        onGutterCommentCreate,
        onGutterLineCommentCreate,
        visibleThreadsByBlock,
      ],
    );

    const handleGutterClick = useCallback(
      (event: React.MouseEvent<HTMLDivElement>) => {
        if (!gutterVisible || event.defaultPrevented) return;
        const row = getGutterRow(event);
        if (!row) return;

        event.preventDefault();
        event.stopPropagation();
        const logicalBlockNumber = readPositiveInteger(
          Number(row.getAttribute('data-gpdoc-line')),
        );
        if (!logicalBlockNumber) return;
        const sourceLineNumber = readPositiveInteger(
          Number(row.getAttribute('data-gpdoc-source-from')),
        );
        activateGutterTarget({
          logicalBlockNumber,
          ...(sourceLineNumber ? { sourceLineNumber } : {}),
          lineContent: String(row.textContent || ''),
        });
      },
      [activateGutterTarget, gutterVisible],
    );

    useEffect(() => {
      if (!editor || editor.isDestroyed || !gutterVisible) return undefined;
      const handleScopedGutterEvent = (event: Event) => {
        const detail = (event as CustomEvent<unknown>).detail;
        if (!detail || typeof detail !== 'object') return;
        const source = detail as Record<string, unknown>;
        const logicalBlockNumber = readPositiveInteger(source.visualLineNumber);
        const lineNumber = readPositiveInteger(source.lineNumber);
        if (!logicalBlockNumber || !lineNumber) return;
        activateGutterTarget({
          logicalBlockNumber,
          ...(lineNumber !== logicalBlockNumber ? { sourceLineNumber: lineNumber } : {}),
          lineContent: String(source.lineContent || ''),
        });
      };

      editor.view.dom.addEventListener(
        GPDOC_GUTTER_LINE_COMMENT_EVENT,
        handleScopedGutterEvent,
      );
      return () => {
        editor.view.dom.removeEventListener(
          GPDOC_GUTTER_LINE_COMMENT_EVENT,
          handleScopedGutterEvent,
        );
      };
    }, [activateGutterTarget, editor, gutterVisible]);

    useEffect(() => {
      if (!editor || editor.isDestroyed) return;

      let rafId = 0;
      let mutationObserver: MutationObserver | null = null;

      const getSyncRoot = () =>
        (editor.view.dom.closest('.gpdoc-editor-root') as ParentNode | null) || editor.view.dom;

      const getSourceMarkdown = () => {
        if (
          typeof latestSourceMarkdownRef.current === 'string' &&
          latestSourceMarkdownRef.current.length > 0
        ) {
          return latestSourceMarkdownRef.current;
        }
        if (typeof latestValueRef.current === 'string' && latestValueRef.current.length > 0) {
          return latestValueRef.current;
        }

        return latestGetMarkdownRef.current(editor);
      };

      const syncTableDisplayOptions = (attempt = 0) => {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          if (!editor || editor.isDestroyed) return;
          const syncRoot = getSyncRoot();
          const syncResult = runWithProseMirrorDomObserverPaused(editor, () =>
            syncRenderedTableDisplayOptions(syncRoot, getSourceMarkdown()),
          );
          const needsAnotherPass =
            syncResult.expectedTableCount > 0 &&
            syncResult.renderedTableCount < syncResult.expectedTableCount;

          if (needsAnotherPass && attempt < 30) {
            syncTableDisplayOptions(attempt + 1);
          }
        });
      };
      syncTableDisplayOptionsRef.current = () => syncTableDisplayOptions();
      const handleEditorUpdate = () => {
        syncTableDisplayOptions();
      };
      const handleDomMutation = () => {
        syncTableDisplayOptions();
      };

      syncTableDisplayOptions();
      editor.on('update', handleEditorUpdate);
      mutationObserver = new MutationObserver(handleDomMutation);
      mutationObserver.observe(editor.view.dom, {
        childList: true,
        subtree: true,
      });

      return () => {
        cancelAnimationFrame(rafId);
        syncTableDisplayOptionsRef.current = () => {};
        editor.off('update', handleEditorUpdate);
        mutationObserver?.disconnect();
      };
    }, [editor]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => editor?.chain().focus().run(),
        blur: () => editor?.commands.blur(),
        getMarkdown: () => getMarkdown(editor),
        setMarkdown: (md: string) => {
          latestValueRef.current = md;
          latestSourceMarkdownRef.current = md;
          setContent(md);
          queueMicrotask(() => {
            syncTableDisplayOptionsRef.current();
          });
        },
        getSelectionText: () => {
          if (!editor) return '';
          const { from, to } = editor.state.selection;
          return editor.state.doc.textBetween(from, to, '\n');
        },
        insertMarkdown: (md: string) => {
          if (!editor) return;
          insertMarkdownAtSelection(editor, md);
        },
        insertText: (text: string) => {
          if (!editor) return false;
          return insertMarkdownAtSelection(editor, text);
        },
        // @spec EDITOR-GPDOC-MODAL-001
        insertTextAtSelection: (text: string, range: { from: number; to: number }) => {
          if (!editor || editor.isDestroyed || !editor.isEditable) return false;
          const { from, to } = range;
          if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > editor.state.doc.content.size) return false;
          return insertMarkdownAtSelection(editor, text, range, true);
        },
        toggleBold: () => {
          editor?.chain().focus().toggleBold().run();
        },
        toggleItalic: () => {
          editor?.chain().focus().toggleItalic().run();
        },
        toggleUnderline: () => {
          editor?.chain().focus().toggleUnderline().run();
        },
        toggleStrikethrough: () => {
          editor?.chain().focus().toggleStrike().run();
        },
        toggleCode: () => {
          editor?.chain().focus().toggleCode().run();
        },
        toggleHeading: (level: 1 | 2 | 3 | 4 | 5 | 6) => {
          editor?.chain().focus().toggleHeading({ level }).run();
        },
        toggleBulletList: () => {
          editor?.chain().focus().toggleBulletList().run();
        },
        toggleOrderedList: () => {
          editor?.chain().focus().toggleOrderedList().run();
        },
        toggleBlockquote: () => {
          editor?.chain().focus().toggleBlockquote().run();
        },
        toggleCodeBlock: () => {
          editor?.chain().focus().toggleCodeBlock().run();
        },
        getSearchResult: () => getSearchResult(editor),
        setSearchQuery: (options) => setSearchQuery(editor, options),
        clearSearch: () => clearSearch(editor),
        selectSearchMatch: (index) => selectSearchMatch(editor, index),
        findNextSearchMatch: (direction = 1) =>
          findNextSearchMatch(editor, direction),
        replaceCurrentSearchMatch: (replacement) =>
          replaceCurrentSearchMatch(editor, replacement),
        replaceAllSearchMatches: (replacement) =>
          replaceAllSearchMatches(editor, replacement),
        setGutterDecorations: (rowMetadata) => {
          return setBlockGutterRowMetadata(editor, rowMetadata);
        },
        setPreviewContext: (nextPreviewContext) => {
          return setSpecialPreviewContext(editor, {
            ...nextPreviewContext,
            ...(onDataVariablesOpen ? { onDataVariablesOpen } : {}),
          });
        },
        setDesignTheme: (nextDesignTheme) => setActiveDesignTheme(nextDesignTheme),
        setCollaborationAwareness: (nextCollaborationAwareness) => {
          return setLiveCollaborationAwareness(editor, nextCollaborationAwareness);
        },
        setSuggestions: (nextSuggestions) => setInlineSuggestions(editor, nextSuggestions, latestSourceMarkdownRef.current),
        getEditor: () => editor,
      }),
      [editor, getMarkdown, onDataVariablesOpen, setContent],
    );

    const rootClasses = [
      'gpdoc-editor-root',
      theme === 'dark' ? 'gpdoc-dark' : '',
      gutterVisible ? 'gpdoc-gutter-visible' : '',
      fitContentToWindow ? 'gpdoc-fit-content-to-window' : 'gpdoc-fit-content-for-readability',
      allowTablesToOverflow ? 'gpdoc-allow-table-overflow' : 'gpdoc-constrain-tables',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        ref={setRootRef}
        className={rootClasses}
        data-gpdoc-theme={activeDesignTheme ? activeDesignTheme.id || 'custom' : undefined}
        style={{ ...style, ...designThemeStyle }}
        onMouseDownCapture={handleGutterMouseDown}
        onClick={handleGutterClick}
      >
        {editor && (
          <EditorChromeBoundary name="bubble-toolbar">
            {/* @spec EDITOR-GPDOC-REVIEW-013, EDITOR-GPDOC-REVIEW-016, EDITOR-GPDOC-REVIEW-055 */}
            <BubbleToolbar
              editor={editor}
              tableEditMode={tableEditMode}
              onCommentCreate={onCommentCreate}
            />
          </EditorChromeBoundary>
        )}
        {editor && editable && tableEditMode === 'modal' && (
          <EditorChromeBoundary name="table-overlay">
            <TableEditOverlay editor={editor} className={overlayClassName} tabIndex={overlayTabIndex} />
          </EditorChromeBoundary>
        )}
        {editor && editable && (
          <EditorChromeBoundary name="code-block-overlay">
            <CodeBlockCopyOverlay editor={editor} className={overlayClassName} tabIndex={overlayTabIndex} />
          </EditorChromeBoundary>
        )}
        {editor && editable && imageEditMode === 'modal' && (
          <EditorChromeBoundary name="image-overlay">
            <ImageEditOverlay editor={editor} className={overlayClassName} tabIndex={overlayTabIndex} />
          </EditorChromeBoundary>
        )}
        {editor && editable && (
          <EditorChromeBoundary name="floating-menu">
            <FloatingBlockMenu editor={editor} />
          </EditorChromeBoundary>
        )}
        {editor && (
          <EditorChromeBoundary name="comment-markers">
            <CommentMarkers
              activeCommentThreadId={activeCommentThreadId}
              commentThreads={commentThreads}
              editor={editor}
              onCommentThreadOpen={onCommentThreadOpen}
              rootElement={rootElement}
              showResolvedComments={showResolvedComments}
            />
          </EditorChromeBoundary>
        )}
        <EditorContent editor={editor} className="tiptap-container" />
      </div>
    );
  },
);

GpdocEditor.displayName = 'GpdocEditor';
