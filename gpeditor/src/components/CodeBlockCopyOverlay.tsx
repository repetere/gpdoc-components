import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model';

interface CodeBlockCopyOverlayProps {
  editor: Editor;
  className?: string;
  tabIndex?: 0 | -1;
}

interface CodeBlockOverlayState {
  buttonStyles?: React.CSSProperties;
  code: string;
  codeBlockPos: number;
  left: number;
  top: number;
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

function findCodeBlockAtSelection(
  $from: ResolvedPos,
): { node: ProseMirrorNode; pos: number } | null {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === 'codeBlock') {
      return {
        node,
        pos: $from.before(depth),
      };
    }
  }

  return null;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  if (typeof document === 'undefined') {
    throw new Error('Clipboard is not available');
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function getOverlayState(editor: Editor): CodeBlockOverlayState | null {
  if (!editor || editor.isDestroyed || !editor.isActive('codeBlock')) return null;
  if (typeof document !== 'undefined') {
    if (document.querySelector('.menu-dropdown:not(.hidden)')) return null;
    if (document.querySelector('.modal:not(.hidden)')) return null;
  }

  if (!isElementTreeVisible(editor.view.dom as HTMLElement | null)) {
    return null;
  }

  const codeBlockMatch = findCodeBlockAtSelection(editor.state.selection.$from);
  if (!codeBlockMatch) return null;

  const codeBlockDom = editor.view.nodeDOM(codeBlockMatch.pos);
  const codeBlockElement =
    codeBlockDom instanceof HTMLPreElement
      ? codeBlockDom
      : codeBlockDom instanceof HTMLElement
      ? (codeBlockDom.querySelector('pre') as HTMLPreElement | null)
      : null;
  if (!codeBlockElement) return null;

  const codeBlockRect = codeBlockElement.getBoundingClientRect();
  const top = Math.max(8, codeBlockRect.top + 8);
  const left = Math.max(8, codeBlockRect.right - 8);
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
    code: codeBlockMatch.node.textContent || '',
    codeBlockPos: codeBlockMatch.pos,
    left,
    top,
  };
}

export function CodeBlockCopyOverlay({ editor, className = '', tabIndex = -1 }: CodeBlockCopyOverlayProps) {
  const [overlayState, setOverlayState] = useState<CodeBlockOverlayState | null>(null);
  const [copiedCodeBlockPos, setCopiedCodeBlockPos] = useState<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);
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
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  if (!overlayState || typeof document === 'undefined') return null;

  const handleMouseDown = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const handleCopyClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();

    try {
      await copyTextToClipboard(overlayState.code);
      setCopiedCodeBlockPos(overlayState.codeBlockPos);

      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopiedCodeBlockPos((currentValue) =>
          currentValue === overlayState.codeBlockPos ? null : currentValue,
        );
      }, 1500);
    } catch (error) {
      console.error('[GPDoc][CodeBlockCopyOverlay] Failed to copy code block.', error);
    }
  };

  return createPortal(
    <div
      className={['gpdoc-table-action-group', className].filter(Boolean).join(' ')}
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
        className="gpdoc-table-action-btn"
        contentEditable={false}
        onMouseDown={handleMouseDown}
        onClick={handleCopyClick}
        tabIndex={tabIndex}
        style={overlayState.buttonStyles}
      >
        {copiedCodeBlockPos === overlayState.codeBlockPos ? 'Copied' : 'Copy Code'}
      </button>
    </div>,
    document.body,
  );
}
