import React from 'react';
import { TextSelection } from '@tiptap/pm/state';
import { BubbleMenu, type Editor } from '@tiptap/react';
import { MessageSquarePlus } from 'lucide-react';
import type {
  GpdocCommentCreateHandler,
  GpdocCommentCreateSelection,
} from '../types';

const MessageSquarePlusIcon = MessageSquarePlus as unknown as React.ComponentType<
  React.SVGProps<SVGSVGElement>
>;

interface BubbleToolbarProps {
  editor: Editor;
  tableEditMode?: 'toolbar' | 'modal';
  onCommentCreate?: GpdocCommentCreateHandler;
}

interface ToolbarButtonProps {
  onClick: () => void;
  active?: boolean;
  title: string;
  children: React.ReactNode;
  wide?: boolean;
}

function TbBtn({ onClick, active, title, children, wide }: ToolbarButtonProps) {
  const handleMouseDown = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleClick = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  }, [onClick]);

  return (
    <button
      type="button"
      className={`gpdoc-tb-btn${active ? ' active' : ''}${wide ? ' gpdoc-tb-btn-wide' : ''}`}
      contentEditable={false}
      tabIndex={-1}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      title={title}
      aria-label={title}
    >
      {children}
    </button>
  );
}

function Sep() {
  return <span className="gpdoc-tb-sep" />;
}

function isTextSelection(editor: Editor): boolean {
  const selection = editor.state.selection;
  return selection instanceof TextSelection || selection?.constructor?.name === 'TextSelection';
}

function isEligibleTextSelection(editor: Editor): boolean {
  const selection = editor.state.selection;
  if (!selection || selection.empty || !isTextSelection(editor)) return false;
  if (!Number.isFinite(selection.from) || !Number.isFinite(selection.to)) return false;
  if (selection.from > selection.to) return false;

  const testSelectionText = (selection as unknown as { selectedText?: unknown }).selectedText;
  if (typeof testSelectionText === 'string') {
    return Boolean(testSelectionText.trim());
  }

  const from = selection.$from;
  const to = selection.$to;
  if (from?.parent === to?.parent && typeof from?.parent?.textBetween === 'function') {
    return Boolean(from.parent.textBetween(from.parentOffset, to.parentOffset, '\n', '\n').trim());
  }

  return true;
}

type PlainTextNode = {
  content?: { size?: number };
  textBetween?: (from: number, to: number, blockSeparator?: string, leafText?: string) => string;
  textContent?: string;
};

function getNodePlainText(node?: PlainTextNode): string {
  const size = node?.content?.size;
  if (node?.textBetween && typeof size === 'number' && Number.isFinite(size)) {
    return node.textBetween(0, size, '\n', '\n');
  }
  return String(node?.textContent || '');
}

function captureCommentSelection(editor: Editor): Readonly<GpdocCommentCreateSelection> | null {
  const selection = editor.state.selection;
  if (!selection || !isEligibleTextSelection(editor)) return null;

  const selectedText = editor.state.doc.textBetween(selection.from, selection.to, '\n', '\n');
  const lineIndex = selection.$from?.index?.(0);
  const parentOffset = selection.$from?.parentOffset;
  const lineNumber = Number.isInteger(lineIndex) ? Number(lineIndex) + 1 : 1;
  const resolvedFrom = selection.$from as unknown as {
    depth?: number;
    node?: (depth: number) => PlainTextNode;
    parent?: { textContent?: string };
    start?: (depth: number) => number;
  };
  const topLevelNode =
    Number.isInteger(resolvedFrom.depth) && Number(resolvedFrom.depth) > 0
      ? resolvedFrom.node?.(1)
      : undefined;
  const lineContent = topLevelNode
    ? getNodePlainText(topLevelNode)
    : String(resolvedFrom.parent?.textContent || '');
  let column = Number.isFinite(parentOffset) ? Number(parentOffset) + 1 : 1;
  if (topLevelNode?.textBetween && resolvedFrom.start) {
    const blockStart = resolvedFrom.start(1);
    const relativePosition = Math.max(0, selection.from - blockStart);
    const nodeSize = topLevelNode.content?.size;
    const boundedPosition = typeof nodeSize === 'number'
      ? Math.min(relativePosition, nodeSize)
      : relativePosition;
    column = topLevelNode.textBetween(0, boundedPosition, '\n', '\n').length + 1;
  }
  if (!selectedText.trim() || lineNumber < 1 || column < 1) return null;

  return Object.freeze({
    from: selection.from,
    to: selection.to,
    selectedText,
    lineNumber,
    logicalBlockNumber: lineNumber,
    column,
    lineContent,
  });
}

interface CommentButtonProps {
  editor: Editor;
  onCommentCreate: GpdocCommentCreateHandler;
}

function CommentButton({ editor, onCommentCreate }: CommentButtonProps) {
  const activePointerRef = React.useRef<number | null>(null);

  const activate = React.useCallback(() => {
    const selection = captureCommentSelection(editor);
    if (!selection) return;
    try {
      onCommentCreate(selection);
    } catch {
      console.error('[GPDoc][CommentCreate] Callback failed');
    }
  }, [editor, onCommentCreate]);

  const handlePointerDown = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (typeof event.button === 'number' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    activePointerRef.current = event.pointerId;
    activate();
  }, [activate]);

  const handlePointerCancel = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (activePointerRef.current === event.pointerId) {
      activePointerRef.current = null;
    }
  }, []);

  const handleClick = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.detail === 0) activate();
    activePointerRef.current = null;
  }, [activate]);

  return (
    <button
      type="button"
      className="gpdoc-tb-btn gpdoc-tb-btn-comment"
      contentEditable={false}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerCancel={handlePointerCancel}
      onClick={handleClick}
      title="Add Comment"
      aria-label="Add Comment"
    >
      <MessageSquarePlusIcon aria-hidden="true" />
    </button>
  );
}

// @spec EDITOR-GPDOC-REVIEW-013, EDITOR-GPDOC-REVIEW-014, EDITOR-GPDOC-REVIEW-015, EDITOR-GPDOC-REVIEW-016, EDITOR-GPDOC-REVIEW-017, EDITOR-GPDOC-REVIEW-018, EDITOR-GPDOC-REVIEW-025, EDITOR-GPDOC-REVIEW-026, EDITOR-GPDOC-REVIEW-027, EDITOR-GPDOC-REVIEW-028, EDITOR-GPDOC-REVIEW-030, EDITOR-GPDOC-REVIEW-038, EDITOR-GPDOC-REVIEW-055
export function BubbleToolbar({
  editor,
  tableEditMode = 'toolbar',
  onCommentCreate,
}: BubbleToolbarProps) {
  const textSelection = isEligibleTextSelection(editor);
  const isTableSelection = editor.isActive('table') && !textSelection;
  const showCommentAction = Boolean(onCommentCreate && textSelection);
  const getMenuContainer = () => {
    if (typeof document === 'undefined') return editor.view.dom as HTMLElement;
    return (
      (editor.view.dom.closest('.gpdoc-editor-root') as HTMLElement | null) ||
      editor.view.dom.parentElement ||
      (editor.view.dom as HTMLElement)
    );
  };

  return (
    <BubbleMenu
      editor={editor}
      tippyOptions={{
        duration: 150,
        placement: 'top',
        appendTo: getMenuContainer,
        interactive: true,
        zIndex: 240,
      }}
      className="gpdoc-bubble-toolbar"
      shouldShow={({ editor: currentEditor, state }) => {
        if (typeof document !== 'undefined') {
          if (document.querySelector('.menu-dropdown:not(.hidden)')) return false;
          if (document.querySelector('.modal:not(.hidden)')) return false;
        }
        const currentTextSelection = isEligibleTextSelection(currentEditor);
        if (currentEditor.isActive('table') && !currentTextSelection) {
          return tableEditMode === 'toolbar';
        }
        return !state.selection.empty && currentTextSelection;
      }}
    >
      <div className="gpdoc-bubble-toolbar-content" contentEditable={false}>
        {isTableSelection && tableEditMode === 'toolbar' ? (
          <>
            <TbBtn
              onClick={() => editor.chain().focus().addColumnBefore().run()}
              title="Add Column Before"
              wide
            >
              +Col
            </TbBtn>
            <TbBtn
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              title="Add Column After"
              wide
            >
              Col+
            </TbBtn>
            <TbBtn
              onClick={() => editor.chain().focus().deleteColumn().run()}
              title="Delete Column"
              wide
            >
              -Col
            </TbBtn>
            <Sep />
            <TbBtn
              onClick={() => editor.chain().focus().addRowBefore().run()}
              title="Add Row Above"
              wide
            >
              +Row
            </TbBtn>
            <TbBtn
              onClick={() => editor.chain().focus().addRowAfter().run()}
              title="Add Row Below"
              wide
            >
              Row+
            </TbBtn>
            <TbBtn
              onClick={() => editor.chain().focus().deleteRow().run()}
              title="Delete Row"
              wide
            >
              -Row
            </TbBtn>
            <Sep />
            <TbBtn
              onClick={() => editor.chain().focus().toggleHeaderRow().run()}
              title="Toggle Header Row"
              wide
            >
              Head
            </TbBtn>
            <TbBtn
              onClick={() => editor.chain().focus().deleteTable().run()}
              title="Delete Table"
              wide
            >
              Drop
            </TbBtn>
          </>
        ) : (
          <>
          <TbBtn
            onClick={() => editor.chain().focus().toggleBold().run()}
            active={editor.isActive('bold')}
            title="Bold (Cmd+B)"
          >
            B
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleItalic().run()}
            active={editor.isActive('italic')}
            title="Italic (Cmd+I)"
          >
            <em>I</em>
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            active={editor.isActive('underline')}
            title="Underline (Cmd+U)"
          >
            <u>U</u>
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleStrike().run()}
            active={editor.isActive('strike')}
            title="Strikethrough"
          >
            <s>S</s>
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleCode().run()}
            active={editor.isActive('code')}
            title="Inline Code"
          >
            {'<>'}
          </TbBtn>

          <Sep />

          <TbBtn
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            active={editor.isActive('heading', { level: 1 })}
            title="Heading 1"
          >
            H1
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            active={editor.isActive('heading', { level: 2 })}
            title="Heading 2"
          >
            H2
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
            active={editor.isActive('heading', { level: 3 })}
            title="Heading 3"
          >
            H3
          </TbBtn>

          <Sep />

          <TbBtn
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            active={editor.isActive('bulletList')}
            title="Bullet List"
          >
            &#8226;
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            active={editor.isActive('orderedList')}
            title="Ordered List"
          >
            1.
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            active={editor.isActive('blockquote')}
            title="Blockquote"
          >
            &ldquo;
          </TbBtn>
          <TbBtn
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            active={editor.isActive('codeBlock')}
            title="Code Block"
          >
            {'{ }'}
          </TbBtn>
          {showCommentAction && onCommentCreate && (
            <>
              <Sep />
              <CommentButton editor={editor} onCommentCreate={onCommentCreate} />
            </>
          )}
          </>
        )}
      </div>
    </BubbleMenu>
  );
}
