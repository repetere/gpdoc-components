import { GpdocReference } from '../extensions/gpdoc-reference';
import { useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { Markdown } from 'tiptap-markdown';
import { common, createLowlight } from 'lowlight';
import plaintext from 'highlight.js/lib/languages/plaintext';
import { useRef, useCallback, useEffect } from 'react';
import type { EditorView } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { AllSelection, Selection, TextSelection } from '@tiptap/pm/state';
import { BlockGutter } from '../extensions/block-gutter';
import { EscapedDollar } from '../extensions/escaped-dollar';
import { SpecialPreviews } from '../extensions/special-previews';
import { Search } from '../extensions/search';
import { Image } from '../extensions/image';
import { LiveCollaborationAwareness } from '../extensions/live-collaboration-awareness';
import { InlineSuggestions } from '../extensions/inline-suggestions';
import { normalizePageBreakMarkdown, PageBreak } from '../extensions/page-break';
import { ensureTrailingEditableParagraph, getEditorMarkdown, GPDOC_SYNTHETIC_TRAILING_PARAGRAPH_META } from '../utils/formulaMarkdown';
import { preserveTableDisplayOptionsInMarkdown } from '../utils/tableDisplay';

type LowlightInstance = ReturnType<typeof createLowlight>;
type LowlightRoot = ReturnType<LowlightInstance['highlight']>;
type HighlightOptions = Parameters<LowlightInstance['highlight']>[2];
type HighlightAutoOptions = Parameters<LowlightInstance['highlightAuto']>[1];

function createPlainTextLowlightRoot(value: string): LowlightRoot {
  return {
    type: 'root',
    children: [{ type: 'text', value }],
    data: {
      language: 'plaintext',
      relevance: 0,
    },
  } as LowlightRoot;
}

function highlightAsPlainText(
  instance: LowlightInstance,
  value: string,
  options?: HighlightOptions,
): LowlightRoot {
  try {
    return instance.highlight('plaintext', value, options);
  } catch {
    return createPlainTextLowlightRoot(value);
  }
}

export function createSafeLowlight(instance: LowlightInstance): LowlightInstance {
  return {
    ...instance,
    // @spec SURFACE-002
    // Shared editor rendering must not let one unsupported code-block grammar
    // collapse mobile, desktop, extension, or web editor surfaces.
    highlight(language: string, value: string, options?: HighlightOptions): LowlightRoot {
      try {
        return instance.highlight(language, value, options);
      } catch {
        return highlightAsPlainText(instance, value, options);
      }
    },
    highlightAuto(value: string, options?: HighlightAutoOptions): LowlightRoot {
      try {
        return instance.highlightAuto(value, options);
      } catch {
        return highlightAsPlainText(instance, value, options);
      }
    },
  } as LowlightInstance;
}

const baseLowlight = createLowlight(common);
if (!baseLowlight.registered('mermaid')) {
  baseLowlight.register({ mermaid: plaintext });
}
const lowlight = createSafeLowlight(baseLowlight);

interface UseMarkdownEditorOptions {
  value?: string;
  onChange?: (markdown: string) => void;
  placeholder?: string;
  editable?: boolean;
  autofocus?: boolean;
  gutterVisible?: boolean;
}

type SelectionSnapshot = {
  from: number;
  to: number;
  anchor: number;
  head: number;
};

type SelectionScrollGuard = {
  selection: SelectionSnapshot;
  scrollLeft: number;
  scrollTop: number;
  expiresAt: number;
};

type MouseSelectionScrollGuard = {
  scrollLeft: number;
  scrollTop: number;
  expiresAt: number;
  dragging: boolean;
  lastClientX: number;
  lastClientY: number;
};

type SelectAllSelectionGuard = {
  docSize: number;
  expiresAt: number;
};

const selectionWheelScrollGuards = new WeakMap<EditorView, SelectionScrollGuard>();
const selectionWheelScrollGuardLoopViews = new WeakSet<EditorView>();
const mouseSelectionScrollGuards = new WeakMap<EditorView, MouseSelectionScrollGuard>();
const mouseSelectionScrollGuardLoopViews = new WeakSet<EditorView>();
const selectAllSelectionGuards = new WeakMap<EditorView, SelectAllSelectionGuard>();
const selectAllSelectionGuardLoopViews = new WeakSet<EditorView>();

const navigationArrowKeys = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

function getSelectionSnapshot(selection: Selection): SelectionSnapshot {
  return {
    from: selection.from,
    to: selection.to,
    anchor: selection.anchor,
    head: selection.head,
  };
}

function selectionMatchesSnapshot(
  selection: Selection,
  snapshot: SelectionSnapshot,
): boolean {
  return (
    selection.from === snapshot.from &&
    selection.to === snapshot.to &&
    selection.anchor === snapshot.anchor &&
    selection.head === snapshot.head
  );
}

function getEditorScrollElement(view: EditorView): HTMLElement {
  const parent = view.dom.parentElement;
  if (
    typeof HTMLElement !== 'undefined' &&
    parent instanceof HTMLElement &&
    parent.classList.contains('tiptap-container')
  ) {
    return parent;
  }
  return view.dom;
}

function getWheelDeltaInPixels(event: WheelEvent, view: EditorView): {
  deltaX: number;
  deltaY: number;
} {
  const scrollElement = getEditorScrollElement(view);
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    const lineStep = estimateLineStep(view);
    return {
      deltaX: event.deltaX * lineStep,
      deltaY: event.deltaY * lineStep,
    };
  }

  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return {
      deltaX: event.deltaX * scrollElement.clientWidth,
      deltaY: event.deltaY * scrollElement.clientHeight,
    };
  }

  return {
    deltaX: event.deltaX,
    deltaY: event.deltaY,
  };
}

function setSelectionWheelScrollGuard(
  view: EditorView,
  selection: Selection,
  scrollLeft: number,
  scrollTop: number,
): void {
  selectionWheelScrollGuards.set(view, {
    selection: getSelectionSnapshot(selection),
    scrollLeft,
    scrollTop,
    expiresAt: Date.now() + 1800,
  });
}

function isPointInsideElement(element: HTMLElement, clientX: number, clientY: number): boolean {
  const rect = element.getBoundingClientRect();
  return (
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  );
}

function isPointNearScrollEdge(element: HTMLElement, clientY: number): boolean {
  const rect = element.getBoundingClientRect();
  const edgeThreshold = Math.min(56, Math.max(24, rect.height * 0.08));
  return clientY <= rect.top + edgeThreshold || clientY >= rect.bottom - edgeThreshold;
}

function setMouseSelectionScrollGuard(view: EditorView, event: MouseEvent): void {
  const scrollElement = getEditorScrollElement(view);
  if (scrollElement.scrollTop <= 0 && scrollElement.scrollLeft <= 0) {
    mouseSelectionScrollGuards.delete(view);
    return;
  }

  mouseSelectionScrollGuards.set(view, {
    scrollLeft: scrollElement.scrollLeft,
    scrollTop: scrollElement.scrollTop,
    expiresAt: Date.now() + 2500,
    dragging: true,
    lastClientX: event.clientX,
    lastClientY: event.clientY,
  });
}

function updateMouseSelectionScrollGuard(view: EditorView, event: MouseEvent): void {
  const guard = mouseSelectionScrollGuards.get(view);
  if (!guard) return;

  guard.lastClientX = event.clientX;
  guard.lastClientY = event.clientY;
  guard.expiresAt = Date.now() + (guard.dragging ? 2500 : 800);
}

function finishMouseSelectionScrollGuard(view: EditorView, event: MouseEvent): void {
  const guard = mouseSelectionScrollGuards.get(view);
  if (!guard) return;

  guard.dragging = false;
  guard.lastClientX = event.clientX;
  guard.lastClientY = event.clientY;
  guard.expiresAt = Date.now() + 800;
  scheduleMouseSelectionScrollGuardChecks(view);
}

function enforceMouseSelectionScrollGuard(
  view: EditorView,
  _source: string,
  options: { suppressOnly?: boolean } = {},
): boolean {
  const guard = mouseSelectionScrollGuards.get(view);
  if (!guard) return false;

  if (Date.now() > guard.expiresAt) {
    mouseSelectionScrollGuards.delete(view);
    return false;
  }

  const scrollElement = getEditorScrollElement(view);
  const pointerInside = isPointInsideElement(
    scrollElement,
    guard.lastClientX,
    guard.lastClientY,
  );
  const pointerNearEdge = isPointNearScrollEdge(scrollElement, guard.lastClientY);
  const shouldSuppressScrollToSelection = pointerInside && !pointerNearEdge;

  if (options.suppressOnly) {
    return shouldSuppressScrollToSelection;
  }

  const jumpedToTop =
    guard.scrollTop > 24 &&
    scrollElement.scrollTop <= 1 &&
    pointerInside &&
    !pointerNearEdge;

  if (jumpedToTop) {
    scrollElement.scrollTop = guard.scrollTop;
    scrollElement.scrollLeft = guard.scrollLeft;
    return true;
  }

  return false;
}

function scheduleMouseSelectionScrollGuardChecks(view: EditorView): void {
  const schedule =
    view.dom.ownerDocument?.defaultView?.requestAnimationFrame ??
    ((callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 16));

  if (!mouseSelectionScrollGuardLoopViews.has(view)) {
    mouseSelectionScrollGuardLoopViews.add(view);
    const runFrameCheck = () => {
      const guard = mouseSelectionScrollGuards.get(view);
      if (guard && Date.now() <= guard.expiresAt) {
        enforceMouseSelectionScrollGuard(view, 'animation-frame-loop');
        schedule(runFrameCheck);
        return;
      }
      mouseSelectionScrollGuardLoopViews.delete(view);
      mouseSelectionScrollGuards.delete(view);
    };
    schedule(runFrameCheck);
  }

  schedule(() => {
    enforceMouseSelectionScrollGuard(view, 'requestAnimationFrame');
  });
  window.setTimeout(() => {
    enforceMouseSelectionScrollGuard(view, 'timeout:50');
  }, 50);
  window.setTimeout(() => {
    enforceMouseSelectionScrollGuard(view, 'timeout:150');
  }, 150);
  window.setTimeout(() => {
    enforceMouseSelectionScrollGuard(view, 'timeout:350');
  }, 350);
  window.setTimeout(() => {
    enforceMouseSelectionScrollGuard(view, 'timeout:700');
  }, 700);
}

function enforceSelectionWheelScrollGuard(view: EditorView, _source: string): boolean {
  const guard = selectionWheelScrollGuards.get(view);
  if (!guard) return false;

  if (Date.now() > guard.expiresAt) {
    selectionWheelScrollGuards.delete(view);
    return false;
  }

  if (!selectionMatchesSnapshot(view.state.selection, guard.selection)) {
    selectionWheelScrollGuards.delete(view);
    return false;
  }

  const scrollElement = getEditorScrollElement(view);
  if (
    scrollElement.scrollTop !== guard.scrollTop ||
    scrollElement.scrollLeft !== guard.scrollLeft
  ) {
    scrollElement.scrollTop = guard.scrollTop;
    scrollElement.scrollLeft = guard.scrollLeft;
  }

  return true;
}

function scheduleSelectionWheelScrollGuardChecks(view: EditorView): void {
  const schedule =
    view.dom.ownerDocument?.defaultView?.requestAnimationFrame ??
    ((callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 16));

  if (!selectionWheelScrollGuardLoopViews.has(view)) {
    selectionWheelScrollGuardLoopViews.add(view);
    const runFrameCheck = () => {
      if (enforceSelectionWheelScrollGuard(view, 'animation-frame-loop')) {
        schedule(runFrameCheck);
        return;
      }
      selectionWheelScrollGuardLoopViews.delete(view);
    };
    schedule(runFrameCheck);
  }

  schedule(() => {
    enforceSelectionWheelScrollGuard(view, 'requestAnimationFrame');
  });
  window.setTimeout(() => {
    enforceSelectionWheelScrollGuard(view, 'timeout:50');
  }, 50);
  window.setTimeout(() => {
    enforceSelectionWheelScrollGuard(view, 'timeout:150');
  }, 150);
  window.setTimeout(() => {
    enforceSelectionWheelScrollGuard(view, 'timeout:350');
  }, 350);
  window.setTimeout(() => {
    enforceSelectionWheelScrollGuard(view, 'timeout:700');
  }, 700);
  window.setTimeout(() => {
    enforceSelectionWheelScrollGuard(view, 'timeout:1200');
  }, 1200);
  window.setTimeout(() => {
    enforceSelectionWheelScrollGuard(view, 'timeout:1700');
  }, 1700);
}

function handleSelectedTextWheel(view: EditorView, event: WheelEvent): boolean {
  if (view.state.selection.empty || event.defaultPrevented) {
    return false;
  }

  if (event.cancelable) {
    event.preventDefault();
  }
  event.stopPropagation();

  const { deltaX, deltaY } = getWheelDeltaInPixels(event, view);
  const scrollElement = getEditorScrollElement(view);
  const maxScrollTop = Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight);
  const maxScrollLeft = Math.max(0, scrollElement.scrollWidth - scrollElement.clientWidth);
  const nextScrollTop = Math.max(0, Math.min(maxScrollTop, scrollElement.scrollTop + deltaY));
  const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, scrollElement.scrollLeft + deltaX));

  scrollElement.scrollTop = nextScrollTop;
  scrollElement.scrollLeft = nextScrollLeft;
  setSelectionWheelScrollGuard(view, view.state.selection, nextScrollLeft, nextScrollTop);
  scheduleSelectionWheelScrollGuardChecks(view);

  return true;
}

function createSelectionAt(
  view: EditorView,
  pos: number,
  bias: -1 | 1,
  anchor?: number,
): Selection {
  const safePos = Math.max(0, Math.min(view.state.doc.content.size, pos));
  if (typeof anchor === 'number') {
    const safeAnchor = Math.max(0, Math.min(view.state.doc.content.size, anchor));
    try {
      return TextSelection.create(view.state.doc, safeAnchor, safePos);
    } catch {
      return Selection.near(view.state.doc.resolve(safePos), bias);
    }
  }

  try {
    return TextSelection.create(view.state.doc, safePos);
  } catch {
    return Selection.near(view.state.doc.resolve(safePos), bias);
  }
}

function estimateLineStep(view: EditorView): number {
  const computedStyle = window.getComputedStyle(view.dom);
  const parsedLineHeight = Number.parseFloat(computedStyle.lineHeight || '');
  if (Number.isFinite(parsedLineHeight)) {
    return Math.max(12, parsedLineHeight);
  }
  const parsedFontSize = Number.parseFloat(computedStyle.fontSize || '');
  if (Number.isFinite(parsedFontSize)) {
    return Math.max(12, parsedFontSize * 1.45);
  }
  return 24;
}

function getFallbackArrowSelection(
  view: EditorView,
  key: string,
  shiftKey: boolean,
): Selection | null {
  const { selection, doc } = view.state;
  const bias: -1 | 1 = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;

  if ((key === 'ArrowLeft' || key === 'ArrowRight') && !selection.empty && !shiftKey) {
    return createSelectionAt(view, key === 'ArrowLeft' ? selection.from : selection.to, bias);
  }

  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const nextPos = selection.head + (key === 'ArrowLeft' ? -1 : 1);
    return createSelectionAt(view, nextPos, bias, shiftKey ? selection.anchor : undefined);
  }

  if (!selection.empty && !shiftKey) {
    return createSelectionAt(view, key === 'ArrowUp' ? selection.from : selection.to, bias);
  }

  try {
    const coords = view.coordsAtPos(selection.head);
    const lineStep = estimateLineStep(view);
    const target = view.posAtCoords({
      left: coords.left,
      top: key === 'ArrowUp' ? coords.top - lineStep : coords.bottom + lineStep,
    });
    if (target) {
      return createSelectionAt(
        view,
        target.pos,
        bias,
        shiftKey ? selection.anchor : undefined,
      );
    }
  } catch {
    // Fall through to document boundary handling below.
  }

  return createSelectionAt(
    view,
    key === 'ArrowUp' ? 0 : doc.content.size,
    bias,
    shiftKey ? selection.anchor : undefined,
  );
}

function scheduleArrowKeyFallback(view: EditorView, event: KeyboardEvent): void {
  if (
    !navigationArrowKeys.has(event.key) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.isComposing
  ) {
    return;
  }

  const key = event.key;
  const shiftKey = event.shiftKey;
  const snapshot = getSelectionSnapshot(view.state.selection);
  const schedule =
    view.dom.ownerDocument?.defaultView?.requestAnimationFrame ??
    ((callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 16));

  schedule(() => {
    if (typeof document !== 'undefined' && document.activeElement !== view.dom) {
      return;
    }

    const currentSelection = view.state.selection;
    if (!selectionMatchesSnapshot(currentSelection, snapshot)) {
      return;
    }

    const nextSelection = getFallbackArrowSelection(view, key, shiftKey);
    if (!nextSelection || selectionMatchesSnapshot(nextSelection, snapshot)) {
      return;
    }

    view.dispatch(view.state.tr.setSelection(nextSelection).scrollIntoView());
  });
}

function isSelectAllShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'a' &&
    (event.metaKey || event.ctrlKey)
  );
}

function shouldKeepSelectAllGuardForShortcut(event: KeyboardEvent): boolean {
  if (
    event.key === 'Meta' ||
    event.key === 'Control' ||
    event.key === 'Shift' ||
    event.key === 'Alt'
  ) {
    return true;
  }

  if (event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) {
    return false;
  }

  const key = event.key.toLowerCase();
  return key === 'a' || key === 'c' || key === 'x';
}

function getEditorSelectionText(view: EditorView): string {
  const selection = view.dom.ownerDocument?.defaultView?.getSelection?.();
  if (!selection || selection.rangeCount === 0) {
    return '';
  }

  const ranges = Array.from({ length: selection.rangeCount }, (_unused, index) =>
    selection.getRangeAt(index),
  );
  const intersectsEditor = ranges.some((range) => {
    try {
      return range.intersectsNode(view.dom);
    } catch {
      return false;
    }
  });

  return intersectsEditor ? selection.toString() : '';
}

function enforceSelectAllSelectionGuard(view: EditorView, _source: string): boolean {
  const guard = selectAllSelectionGuards.get(view);
  if (!guard) return false;

  if (Date.now() > guard.expiresAt || view.state.doc.content.size !== guard.docSize) {
    selectAllSelectionGuards.delete(view);
    return false;
  }

  const hasAllSelection = view.state.selection instanceof AllSelection;
  const hasVisibleEditorSelection = getEditorSelectionText(view).length > 0;
  if (hasAllSelection && hasVisibleEditorSelection) {
    return true;
  }

  if (!hasAllSelection) {
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
  }
  view.focus();

  return true;
}

function scheduleSelectAllSelectionGuardChecks(view: EditorView): void {
  const win = view.dom.ownerDocument?.defaultView ?? window;
  const schedule =
    win.requestAnimationFrame?.bind(win) ??
    ((callback: FrameRequestCallback) => win.setTimeout(() => callback(Date.now()), 16));

  if (!selectAllSelectionGuardLoopViews.has(view)) {
    selectAllSelectionGuardLoopViews.add(view);
    const runFrameCheck = () => {
      if (enforceSelectAllSelectionGuard(view, 'animation-frame-loop')) {
        schedule(runFrameCheck);
        return;
      }
      selectAllSelectionGuardLoopViews.delete(view);
    };
    schedule(runFrameCheck);
  }

  schedule(() => {
    enforceSelectAllSelectionGuard(view, 'requestAnimationFrame');
  });
  win.setTimeout(() => {
    enforceSelectAllSelectionGuard(view, 'timeout:50');
  }, 50);
  win.setTimeout(() => {
    enforceSelectAllSelectionGuard(view, 'timeout:150');
  }, 150);
  win.setTimeout(() => {
    enforceSelectAllSelectionGuard(view, 'timeout:350');
  }, 350);
  win.setTimeout(() => {
    enforceSelectAllSelectionGuard(view, 'timeout:700');
  }, 700);
}

function handleSelectAllShortcut(view: EditorView, event: KeyboardEvent): boolean {
  if (!isSelectAllShortcut(event)) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
  selectAllSelectionGuards.set(view, {
    docSize: view.state.doc.content.size,
    expiresAt: Date.now() + 900,
  });
  scheduleSelectAllSelectionGuardChecks(view);

  return true;
}

export function useMarkdownEditor({
  value = '',
  onChange,
  placeholder = 'Start writing...',
  editable = true,
  autofocus = false,
  gutterVisible = true,
}: UseMarkdownEditorOptions) {
  const initialValue = normalizePageBreakMarkdown(value);
  const isExternalUpdate = useRef(false);
  const lastEmittedMarkdown = useRef(initialValue);
  const lastSourceMarkdown = useRef(initialValue);
  const loadedSource = useRef<{ doc: ProseMirrorNode; markdown: string } | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false,
      }),
      Underline,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
      }),
      Placeholder.configure({ placeholder }),
      Table.configure({
        resizable: true,
        handleWidth: 6,
        cellMinWidth: 80,
        lastColumnResizable: true,
      }),
      TableRow,
      TableCell,
      TableHeader,
      TaskList,
      TaskItem.configure({ nested: true }),
      CodeBlockLowlight.configure({ lowlight }),
      Image,
      PageBreak,
      GpdocReference,
      Markdown.configure({
        html: true,
        transformPastedText: true,
        transformCopiedText: true,
      }),
      BlockGutter,
      Search,
      SpecialPreviews,
      EscapedDollar,
      LiveCollaborationAwareness,
      InlineSuggestions,
    ],
    content: initialValue,
    editable,
    autofocus: autofocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: gutterVisible ? '' : 'no-gutter',
      },
      handleDOMEvents: {
        mousedown(view, event) {
          selectionWheelScrollGuards.delete(view);
          selectAllSelectionGuards.delete(view);
          if (event.button === 0) {
            setMouseSelectionScrollGuard(view, event);
            scheduleMouseSelectionScrollGuardChecks(view);
          } else {
            mouseSelectionScrollGuards.delete(view);
          }
          return false;
        },
        mousemove(view, event) {
          updateMouseSelectionScrollGuard(view, event);
          enforceMouseSelectionScrollGuard(view, 'mousemove');
          return false;
        },
        mouseup(view, event) {
          finishMouseSelectionScrollGuard(view, event);
          enforceMouseSelectionScrollGuard(view, 'mouseup');
          return false;
        },
        click(view, event) {
          finishMouseSelectionScrollGuard(view, event);
          enforceMouseSelectionScrollGuard(view, 'click');
          return false;
        },
        wheel(view, event) {
          return handleSelectedTextWheel(view, event);
        },
        scroll(view) {
          enforceMouseSelectionScrollGuard(view, 'dom-scroll');
          enforceSelectionWheelScrollGuard(view, 'dom-scroll');
          return false;
        },
        keydown(view, event) {
          if (handleSelectAllShortcut(view, event)) {
            return true;
          }
          if (!shouldKeepSelectAllGuardForShortcut(event)) {
            selectAllSelectionGuards.delete(view);
          }
          scheduleArrowKeyFallback(view, event);
          return false;
        },
        keyup(view, event) {
          if (shouldKeepSelectAllGuardForShortcut(event)) {
            enforceSelectAllSelectionGuard(view, 'keyup');
          }
          return false;
        },
      },
      handleScrollToSelection(view) {
        if (enforceMouseSelectionScrollGuard(view, 'handleScrollToSelection', { suppressOnly: true })) {
          return true;
        }
        if (enforceSelectionWheelScrollGuard(view, 'handleScrollToSelection')) {
          return true;
        }
        return false;
      },
    },
    // @spec EDITOR-GPDOC-SUGGESTION-017
    onCreate({ editor: ed }) {
      loadedSource.current = { doc: ed.state.doc, markdown: lastSourceMarkdown.current };
    },
    onUpdate({ editor: ed, transaction }) {
      if (isExternalUpdate.current) return;
      if (transaction.getMeta(GPDOC_SYNTHETIC_TRAILING_PARAGRAPH_META)) {
        // A synthetic trailing paragraph is stripped during serialization. Its
        // insertion must not turn the loaded source into a normalized user edit.
        // Move the baseline only if the prior document was the loaded snapshot
        // (or creation has not yet established one).
        const loaded = loadedSource.current;
        if (!loaded || transaction.before.eq(loaded.doc)) {
          loadedSource.current = {
            doc: ed.state.doc,
            markdown: loaded?.markdown ?? lastSourceMarkdown.current,
          };
        }
        return;
      }
      const serializedMarkdown = normalizePageBreakMarkdown(getEditorMarkdown(ed));
      const md = loadedSource.current && ed.state.doc.eq(loadedSource.current.doc)
        ? loadedSource.current.markdown
        : serializedMarkdown
        ? preserveTableDisplayOptionsInMarkdown(
            serializedMarkdown,
            lastSourceMarkdown.current,
          )
        : serializedMarkdown;
      if (md !== lastEmittedMarkdown.current) {
        lastEmittedMarkdown.current = md;
        lastSourceMarkdown.current = md;
        onChange?.(md);
      }
    },
  });

  const setContent = useCallback(
    (markdown: string) => {
      if (!editor || editor.isDestroyed) return;
      const normalizedMarkdown = normalizePageBreakMarkdown(markdown);
      isExternalUpdate.current = true;
      editor.commands.setContent(normalizedMarkdown);
      loadedSource.current = { doc: editor.state.doc, markdown: normalizedMarkdown };
      lastEmittedMarkdown.current = normalizedMarkdown;
      lastSourceMarkdown.current = normalizedMarkdown;
      isExternalUpdate.current = false;
    },
    [editor],
  );

  const getMarkdown = useCallback(
    (targetEditor = editor) => {
      const markdown = getEditorMarkdown(targetEditor);
      if (!markdown) {
        return markdown;
      }

      return preserveTableDisplayOptionsInMarkdown(
        normalizePageBreakMarkdown(markdown),
        lastSourceMarkdown.current,
      );
    },
    [editor],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const normalizedValue = normalizePageBreakMarkdown(value);
    if (normalizedValue === lastEmittedMarkdown.current) return;
    lastSourceMarkdown.current = normalizedValue;
    setContent(normalizedValue);
  }, [value, editor, setContent]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const ensureTrailingParagraph = () => {
      queueMicrotask(() => {
        ensureTrailingEditableParagraph(editor);
      });
    };

    ensureTrailingParagraph();
    editor.on('update', ensureTrailingParagraph);

    return () => {
      editor.off('update', ensureTrailingParagraph);
    };
  }, [editor, value]);

  return { editor, getMarkdown, setContent };
}
