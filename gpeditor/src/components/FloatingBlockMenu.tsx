import React from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

interface FloatingBlockMenuProps {
  editor: Editor;
}

interface MenuButtonProps {
  actionKey: string;
  icon: React.ReactNode;
  label: string;
  ownerId: string;
  onActivate: () => void;
}

function FmBtn({ actionKey, icon, label, ownerId, onActivate }: MenuButtonProps) {
  const handleMouseDown = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleClick = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onActivate();
  }, [onActivate]);

  return (
    <button
      type="button"
      className="gpdoc-fm-btn"
      data-gpdoc-menu-action={actionKey}
      data-gpdoc-menu-label={label}
      data-gpdoc-menu-owner={ownerId}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
    >
      <span className="gpdoc-fm-icon">{icon}</span>
      {label}
    </button>
  );
}

function FmGlyph({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <span className={`gpdoc-fm-glyph ${className}`.trim()}>{children}</span>;
}

// @spec AI-COPILOT-082
function dispatchMenuAction(editor: Editor, action: string, fallback: () => void) {
  if (typeof window === 'undefined') {
    fallback();
    return;
  }

  const event = new CustomEvent('gpdoc-beta-menu-action', {
    detail: { action, sourceEditor: editor.view.dom },
    cancelable: true,
  });
  const handledByHost = !window.dispatchEvent(event);
  if (!handledByHost) {
    fallback();
  }
}

export function FloatingBlockMenu({ editor }: FloatingBlockMenuProps) {
  const menuOwnerIdRef = React.useRef(
    `gpdoc-floating-menu-${Math.random().toString(36).slice(2, 10)}`,
  );
  const menuPluginKeyRef = React.useRef(
    new PluginKey(`gpdoc-floating-menu-anchor-${Math.random().toString(36).slice(2, 10)}`),
  );
  const [anchorElement, setAnchorElement] = React.useState<HTMLElement | null>(null);
  const ownerId = menuOwnerIdRef.current;
  const anchorSelector = `.gpdoc-floating-menu-anchor[data-gpdoc-menu-owner="${ownerId}"]`;

  const getEditorRoot = React.useCallback(
    () => (editor.view.dom.closest('.gpdoc-editor-root') as HTMLElement | null) || null,
    [editor],
  );

  const syncAnchorElement = React.useCallback(() => {
    const nextAnchor = editor.view.dom.querySelector(anchorSelector) as HTMLElement | null;
    setAnchorElement((currentAnchor) =>
      currentAnchor === nextAnchor ? currentAnchor : nextAnchor,
    );
  }, [anchorSelector, editor]);

  const runLocalAction = (_label: string, action: () => void) => () => {
    action();
  };

  React.useEffect(() => {
    if (editor.isDestroyed) {
      return undefined;
    }

    const pluginKey = menuPluginKeyRef.current;
    const plugin = new Plugin({
      key: pluginKey,
      props: {
        decorations(state) {
          if (typeof document === 'undefined') {
            return DecorationSet.empty;
          }

          return DecorationSet.create(state.doc, [
            Decoration.widget(
              state.doc.content.size,
              () => {
                const anchor = document.createElement('div');
                anchor.className = 'gpdoc-floating-menu-anchor';
                anchor.setAttribute('data-gpdoc-menu-owner', ownerId);
                anchor.setAttribute('contenteditable', 'false');
                return anchor;
              },
              {
                key: `${ownerId}-anchor`,
                side: 1,
                ignoreSelection: true,
                stopEvent: (event) => {
                  const target = event.target;
                  return (
                    target instanceof Element &&
                    target.closest(`[data-gpdoc-menu-owner="${ownerId}"]`) !== null
                  );
                },
              },
            ),
          ]);
        },
      },
    });

    editor.registerPlugin(plugin);
    syncAnchorElement();
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(syncAnchorElement);
    }

    const observer =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => {
            syncAnchorElement();
          });

    observer?.observe(editor.view.dom, {
      childList: true,
      subtree: true,
    });

    editor.on('update', syncAnchorElement);

    return () => {
      observer?.disconnect();
      editor.off('update', syncAnchorElement);
      setAnchorElement(null);
      if (!editor.isDestroyed) {
        editor.unregisterPlugin(pluginKey);
      }
    };
  }, [editor, ownerId, syncAnchorElement]);

  const runHostAction = (action: string, fallback?: () => void) => () => {
    editor.commands.blur();

    const dispatch = () => {
      dispatchMenuAction(editor, action, () => {
        fallback?.();
      });
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(dispatch);
      return;
    }

    dispatch();
  };

  const actionHandlers = React.useMemo<Record<string, () => void>>(
    () => ({
      heading: runLocalAction('Heading', () => {
        editor.chain().focus().toggleHeading({ level: 1 }).run();
      }),
      list: runLocalAction('List', () => {
        editor.chain().focus().toggleBulletList().run();
      }),
      numbered: runLocalAction('Numbered', () => {
        editor.chain().focus().toggleOrderedList().run();
      }),
      code: runLocalAction('Code', () => {
        editor.chain().focus().toggleCodeBlock().run();
      }),
      quote: runLocalAction('Quote', () => {
        editor.chain().focus().toggleBlockquote().run();
      }),
      table: runHostAction('insert-table', () => {
        editor
          .chain()
          .focus()
          .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
          .run();
      }),
      embed: runHostAction('insert-embed-gpdoc'),
      image: runHostAction('insert-image'),
      formula: runHostAction('insert-formula'),
      variable: runHostAction('insert-variable'),
      diagram: runHostAction('insert-diagram'),
    }),
    [editor],
  );

  const menuStyle = (() => {
    if (typeof window === 'undefined') {
      return {};
    }

    const editorRoot = getEditorRoot();
    if (!editorRoot) {
      return {};
    }

    const computedStyle = window.getComputedStyle(editorRoot);
    return {
      '--gpdoc-menu-bg': computedStyle.getPropertyValue('--gpdoc-toolbar-bg').trim(),
      '--gpdoc-menu-text': computedStyle.getPropertyValue('--gpdoc-toolbar-text').trim(),
      '--gpdoc-menu-border': computedStyle.getPropertyValue('--gpdoc-border').trim(),
      '--gpdoc-menu-hover': computedStyle.getPropertyValue('--gpdoc-toolbar-hover').trim(),
    } as React.CSSProperties;
  })();

  if (!anchorElement) {
    return null;
  }

  return createPortal(
    <div className="gpdoc-floating-menu" contentEditable={false}>
      <div
        className="gpdoc-floating-menu-content"
        contentEditable={false}
        style={menuStyle}
      >
        <FmBtn
          actionKey="heading"
          ownerId={ownerId}
          onActivate={actionHandlers.heading}
          icon={<FmGlyph className="gpdoc-fm-glyph-heading">H</FmGlyph>}
          label="Heading"
        />
        <FmBtn
          actionKey="list"
          ownerId={ownerId}
          onActivate={actionHandlers.list}
          icon={<FmGlyph>&bull;</FmGlyph>}
          label="List"
        />
        <FmBtn
          actionKey="numbered"
          ownerId={ownerId}
          onActivate={actionHandlers.numbered}
          icon={<FmGlyph className="gpdoc-fm-glyph-numbered">1.</FmGlyph>}
          label="Numbered"
        />
        <FmBtn
          actionKey="code"
          ownerId={ownerId}
          onActivate={actionHandlers.code}
          icon={<FmGlyph className="gpdoc-fm-glyph-code">{'</>'}</FmGlyph>}
          label="Code"
        />
        <FmBtn
          actionKey="quote"
          ownerId={ownerId}
          onActivate={actionHandlers.quote}
          icon={<FmGlyph>&ldquo;</FmGlyph>}
          label="Quote"
        />
        <FmBtn
          actionKey="table"
          ownerId={ownerId}
          onActivate={actionHandlers.table}
          icon={<FmGlyph>▦</FmGlyph>}
          label="Table"
        />
        <FmBtn
          actionKey="embed"
          ownerId={ownerId}
          onActivate={actionHandlers.embed}
          icon={<FmGlyph>⧉</FmGlyph>}
          label="Embed File"
        />
        <FmBtn
          actionKey="image"
          ownerId={ownerId}
          onActivate={actionHandlers.image}
          icon={<FmGlyph>🖼</FmGlyph>}
          label="Image"
        />
        <FmBtn
          actionKey="formula"
          ownerId={ownerId}
          onActivate={actionHandlers.formula}
          icon={<FmGlyph>∑</FmGlyph>}
          label="Formula"
        />
        <FmBtn
          actionKey="variable"
          ownerId={ownerId}
          onActivate={actionHandlers.variable}
          icon={<FmGlyph>{'{x}'}</FmGlyph>}
          label="Variable"
        />
        <FmBtn
          actionKey="diagram"
          ownerId={ownerId}
          onActivate={actionHandlers.diagram}
          icon={<FmGlyph>◫</FmGlyph>}
          label="Diagram"
        />
      </div>
    </div>,
    anchorElement,
  );
}
