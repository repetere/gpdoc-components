import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model';

interface TableEditOverlayProps {
  editor: Editor;
  className?: string;
  tabIndex?: 0 | -1;
}

interface TableOverlayState {
  buttonStyles?: React.CSSProperties;
  hasHeader: boolean;
  left: number;
  rows: string[][];
  tableOccurrence: number;
  tablePos: number;
  top: number;
}

function PencilEditIcon({ className }: { className: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
      <path d="M12 20h9" />
    </svg>
  );
}

function getScrollParents(element: HTMLElement | null): Array<HTMLElement | Window> {
  if (typeof window === 'undefined') {
    return [];
  }

  const scrollParents: Array<HTMLElement | Window> = [];
  const seen = new Set<HTMLElement | Window>();
  let current = element?.parentElement ?? null;

  while (current) {
    const computed = window.getComputedStyle(current);
    const overflowY = computed.overflowY || computed.overflow;
    const isScrollable = /(auto|scroll|overlay)/.test(overflowY);

    if (isScrollable && current.scrollHeight > current.clientHeight) {
      if (!seen.has(current)) {
        scrollParents.push(current);
        seen.add(current);
      }
    }

    current = current.parentElement;
  }

  if (!seen.has(window)) {
    scrollParents.push(window);
  }

  return scrollParents;
}

function isElementTreeVisible(element: HTMLElement | null): boolean {
  if (!element || typeof window === 'undefined') {
    return false;
  }

  let current: HTMLElement | null = element;
  while (current && current !== document.body) {
    const computed = window.getComputedStyle(current);
    if (computed.display === 'none' || computed.visibility === 'hidden') {
      return false;
    }
    current = current.parentElement;
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findTableAtSelection($from: ResolvedPos): { node: ProseMirrorNode; pos: number } | null {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === 'table') {
      return {
        node,
        pos: $from.before(depth),
      };
    }
  }
  return null;
}

function extractRows(tableNode: ProseMirrorNode): { hasHeader: boolean; rows: string[][] } {
  const rows: string[][] = [];
  let hasHeader = false;

  tableNode.forEach((rowNode, rowIndex) => {
    const row: string[] = [];
    rowNode.forEach((cellNode) => {
      row.push((cellNode.textContent || '').replace(/\n+/g, ' ').trim());
    });
    if (rowIndex === 0) {
      hasHeader = rowNode.firstChild?.type.name === 'tableHeader';
    }
    rows.push(row);
  });

  return { hasHeader, rows };
}

function getTableOccurrence(editor: Editor, tablePos: number): number {
  let occurrence = 0;
  let matchedOccurrence = 0;

  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'table') {
      return true;
    }

    if (pos === tablePos) {
      matchedOccurrence = occurrence;
      return false;
    }

    occurrence += 1;
    return false;
  });

  return matchedOccurrence;
}

function getOverlayState(editor: Editor): TableOverlayState | null {
  if (!editor || editor.isDestroyed || !editor.isActive('table')) return null;
  if (typeof document !== 'undefined') {
    if (document.querySelector('.menu-dropdown:not(.hidden)')) return null;
    if (document.querySelector('.modal:not(.hidden)')) return null;
  }

  if (!isElementTreeVisible(editor.view.dom as HTMLElement | null)) {
    return null;
  }

  const tableMatch = findTableAtSelection(editor.state.selection.$from);
  if (!tableMatch) return null;

  const tableDom = editor.view.nodeDOM(tableMatch.pos);
  const tableEl =
    tableDom instanceof HTMLTableElement
      ? tableDom
      : tableDom instanceof HTMLElement
      ? (tableDom.querySelector('table') as HTMLTableElement | null)
      : null;
  if (!tableEl) return null;

  const tableRect = tableEl.getBoundingClientRect();
  const top = Math.max(8, tableRect.top + 8);
  const left = Math.max(8, tableRect.right - 8);
  const { hasHeader, rows } = extractRows(tableMatch.node);
  const tableOccurrence = getTableOccurrence(editor, tableMatch.pos);
  const editorRoot = editor.view.dom.closest('.gpdoc-editor-root');
  const computedStyles =
    editorRoot instanceof HTMLElement ? window.getComputedStyle(editorRoot) : null;
  const buttonStyles =
    computedStyles
      ? {
          background:
            computedStyles.getPropertyValue('--gpdoc-editor-toolbar-bg').trim() ||
            computedStyles.getPropertyValue('--gpdoc-editor-surface').trim() ||
            undefined,
          borderColor:
            computedStyles.getPropertyValue('--gpdoc-editor-border').trim() || undefined,
          color:
            computedStyles.getPropertyValue('--gpdoc-editor-toolbar-text').trim() ||
            computedStyles.getPropertyValue('--gpdoc-editor-text').trim() ||
            undefined,
        }
      : undefined;

  return {
    buttonStyles,
    hasHeader,
    left,
    rows,
    tableOccurrence,
    tablePos: tableMatch.pos,
    top,
  };
}

// @spec AI-COPILOT-082, EDITOR-TABLE-OVERLAY-001, EDITOR-TABLE-OVERLAY-002, EDITOR-TABLE-OVERLAY-003, EDITOR-TABLE-OVERLAY-004
export function TableEditOverlay({ editor, className = '', tabIndex = -1 }: TableEditOverlayProps) {
  const [overlayState, setOverlayState] = useState<TableOverlayState | null>(null);
  const [controlsVisible, setControlsVisible] = useState(false);
  const previousTablePosRef = useRef<number | null>(null);
  const scrollParents = useMemo(
    () => getScrollParents(editor.view.dom as HTMLElement | null),
    [editor],
  );

  useEffect(() => {
    let rafId = 0;
    let visibilityObserver: MutationObserver | null = null;

    const refresh = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        setOverlayState(getOverlayState(editor));
      });
    };

    refresh();
    editor.on('selectionUpdate', refresh);
    editor.on('update', refresh);

    scrollParents.forEach((scrollParent) => {
      scrollParent.addEventListener('scroll', refresh, { passive: true });
    });
    window.addEventListener('resize', refresh);
    if (typeof document !== 'undefined') {
      visibilityObserver = new MutationObserver(refresh);
      visibilityObserver.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden'],
      });
    }

    return () => {
      cancelAnimationFrame(rafId);
      editor.off('selectionUpdate', refresh);
      editor.off('update', refresh);
      scrollParents.forEach((scrollParent) => {
        scrollParent.removeEventListener('scroll', refresh);
      });
      window.removeEventListener('resize', refresh);
      visibilityObserver?.disconnect();
    };
  }, [editor, scrollParents]);

  useEffect(() => {
    const nextTablePos = overlayState?.tablePos ?? null;
    const previousTablePos = previousTablePosRef.current;

    if (previousTablePos !== null && previousTablePos !== nextTablePos) {
      setControlsVisible(false);
    }

    previousTablePosRef.current = nextTablePos;
  }, [overlayState?.tablePos]);

  if (!overlayState || typeof document === 'undefined') return null;

  const handleMouseDown = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(
      new CustomEvent('gpdoc-beta-edit-table', {
        detail: {
          sourceEditor: editor.view.dom,
          kind: 'table',
          hasHeader: overlayState.hasHeader,
          rows: overlayState.rows,
          tableOccurrence: overlayState.tableOccurrence,
          tablePos: overlayState.tablePos,
        },
      }),
    );
  };

  const handleRemoveClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(
      new CustomEvent('gpdoc-beta-remove-table', {
        detail: {
          sourceEditor: editor.view.dom,
          kind: 'table',
          hasHeader: overlayState.hasHeader,
          rows: overlayState.rows,
          tableOccurrence: overlayState.tableOccurrence,
          tablePos: overlayState.tablePos,
        },
      }),
    );
  };

  const handleToggleControlsClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setControlsVisible((current) => !current);
  };

  return createPortal(
    <div
      className={`gpdoc-table-action-group${controlsVisible ? ' gpdoc-table-action-group-controls-visible' : ''}${className ? ` ${className}` : ''}`}
      style={{
        position: 'fixed',
        left: `${overlayState.left}px`,
        top: `${overlayState.top}px`,
        transform: 'translateX(-100%)',
        '--gpdoc-overlay-left': `${overlayState.left}px`,
      } as React.CSSProperties}
    >
      <button
        type="button"
        className={
          `gpdoc-table-action-btn gpdoc-table-action-toggle-btn${
            controlsVisible ? '' : ' gpdoc-table-action-toggle-btn-icon'
          }`
        }
        contentEditable={false}
        onMouseDown={handleMouseDown}
        onClick={handleToggleControlsClick}
        tabIndex={tabIndex}
        aria-expanded={controlsVisible}
        aria-label={controlsVisible ? 'Hide table controls' : 'Show table edit controls'}
        title={controlsVisible ? 'Hide table controls' : 'Show table edit controls'}
        style={overlayState.buttonStyles}
      >
        {controlsVisible ? 'Hide' : <PencilEditIcon className="gpdoc-table-action-toggle-icon" />}
      </button>
      {controlsVisible && (
        <>
          <button
            type="button"
            className="gpdoc-table-action-btn"
            contentEditable={false}
            onMouseDown={handleMouseDown}
            onClick={handleClick}
            tabIndex={tabIndex}
            style={overlayState.buttonStyles}
          >
            Edit Table
          </button>
          <button
            type="button"
            className="gpdoc-table-action-btn gpdoc-table-action-btn-danger"
            contentEditable={false}
            onMouseDown={handleMouseDown}
            onClick={handleRemoveClick}
            tabIndex={tabIndex}
            style={overlayState.buttonStyles ? { ...overlayState.buttonStyles, color: '#b91c1c' } : { color: '#b91c1c' }}
          >
            Remove
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
