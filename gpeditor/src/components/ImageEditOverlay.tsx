import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorProps } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

interface ImageEditOverlayProps {
  editor: Editor;
  className?: string;
  tabIndex?: 0 | -1;
}

interface ImageOverlayState {
  alt: string | null;
  buttonStyles?: React.CSSProperties;
  imagePos: number;
  imageSize: number;
  left: number;
  src: string | null;
  title: string | null;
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

function findImageAtSelection(
  editor: Editor,
): { node: ProseMirrorNode; pos: number } | null {
  const selection = editor.state.selection as typeof editor.state.selection & {
    node?: ProseMirrorNode;
  };

  if (selection.node?.type.name === 'image') {
    return {
      node: selection.node,
      pos: selection.from,
    };
  }

  if (!selection.empty) {
    return null;
  }

  const nodeAfter = selection.$from.nodeAfter;
  if (nodeAfter?.type.name === 'image') {
    return {
      node: nodeAfter,
      pos: selection.from,
    };
  }

  const nodeBefore = selection.$from.nodeBefore;
  if (nodeBefore?.type.name === 'image') {
    return {
      node: nodeBefore,
      pos: selection.from - nodeBefore.nodeSize,
    };
  }

  return null;
}

function getOverlayState(editor: Editor): ImageOverlayState | null {
  if (!editor || editor.isDestroyed) return null;
  if (typeof document !== 'undefined') {
    if (document.querySelector('.menu-dropdown:not(.hidden)')) return null;
    if (document.querySelector('.modal:not(.hidden)')) return null;
  }

  if (!isElementTreeVisible(editor.view.dom as HTMLElement | null)) {
    return null;
  }

  const imageMatch = findImageAtSelection(editor);
  if (!imageMatch) return null;

  const imageDom = editor.view.nodeDOM(imageMatch.pos);
  const imageElement =
    imageDom instanceof HTMLImageElement
      ? imageDom
      : imageDom instanceof HTMLElement
      ? (imageDom.querySelector('img') as HTMLImageElement | null)
      : null;
  if (!imageElement) return null;

  const imageRect = imageElement.getBoundingClientRect();
  const top = Math.max(8, imageRect.top + 8);
  const left = Math.max(8, imageRect.right - 8);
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
    alt: typeof imageMatch.node.attrs?.alt === 'string' ? imageMatch.node.attrs.alt : null,
    buttonStyles,
    imagePos: imageMatch.pos,
    imageSize: imageMatch.node.nodeSize,
    left,
    src: typeof imageMatch.node.attrs?.src === 'string' ? imageMatch.node.attrs.src : null,
    title: typeof imageMatch.node.attrs?.title === 'string' ? imageMatch.node.attrs.title : null,
    top,
  };
}

export function ImageEditOverlay({ editor, className = '', tabIndex = -1 }: ImageEditOverlayProps) {
  const [overlayState, setOverlayState] = useState<ImageOverlayState | null>(null);
  const scrollParents = useMemo(
    () => getScrollParents(editor.view.dom as HTMLElement | null),
    [editor],
  );

  useEffect(() => {
    // @spec AI-COPILOT-083
    // ProseMirror's click timer only sees editor events. Intervening portal
    // interactions can leave an ordinary native click classified as a double
    // or triple click. Recover only that mismatch; real multi-clicks and
    // modified clicks retain their existing handlers and browser behavior.
    const selectionPluginKey = new PluginKey('gpdoc-image-native-click');
    const recoverNativeSingleClick: NonNullable<EditorProps['handleDoubleClickOn']> = (
      view, _pos, node, nodePos, event, direct,
    ) => {
      if (!editor.isEditable || editor.isDestroyed || !direct || node.type.name !== 'image'
        || event.detail !== 1 || event.button !== 0
        || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey
        || view.state.doc.nodeAt(nodePos) !== node) return false;
      const selection = NodeSelection.create(view.state.doc, nodePos);
      view.focus();
      if (!view.state.selection.eq(selection)) {
        view.dispatch(view.state.tr.setSelection(selection).setMeta('pointer', true));
      }
      return true;
    };
    editor.registerPlugin(new Plugin({
      key: selectionPluginKey,
      props: {
        handleDoubleClickOn: recoverNativeSingleClick,
        handleTripleClickOn: recoverNativeSingleClick,
      },
    }));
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
      if (!editor.isDestroyed) editor.unregisterPlugin(selectionPluginKey);
    };
  }, [editor, scrollParents]);

  if (!overlayState || typeof document === 'undefined') return null;

  const handleMouseDown = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const handleEditClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(
      new CustomEvent('gpdoc-beta-edit-image', {
        detail: {
          sourceEditor: editor.view.dom,
          kind: 'image',
          alt: overlayState.alt,
          imagePos: overlayState.imagePos,
          imageSize: overlayState.imageSize,
          src: overlayState.src,
          title: overlayState.title,
        },
      }),
    );
  };

  const handleRemoveClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(
      new CustomEvent('gpdoc-beta-remove-image', {
        detail: {
          sourceEditor: editor.view.dom,
          kind: 'image',
          alt: overlayState.alt,
          imagePos: overlayState.imagePos,
          imageSize: overlayState.imageSize,
          src: overlayState.src,
          title: overlayState.title,
        },
      }),
    );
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
        onClick={handleEditClick}
        tabIndex={tabIndex}
        style={overlayState.buttonStyles}
      >
        Edit Image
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
    </div>,
    document.body,
  );
}
