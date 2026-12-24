import React, { useEffect, useMemo, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type {
  GpdocCommentMarkerGroup,
  GpdocCommentThreadOpenHandler,
  GpdocCommentThreadSummary,
} from '../types';

type MarkerPlacement = {
  fallback: boolean;
  lineNumber?: number;
  thread: GpdocCommentThreadSummary;
  top: number;
};

type MarkerGroup = GpdocCommentMarkerGroup & {
  count: number;
  threads: GpdocCommentThreadSummary[];
  top: number;
};

const DEFAULT_LINE_HEIGHT = 28;
const MIN_MARKER_TOP = 8;
const GROUP_DISTANCE_PX = 24;

function readFiniteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }

  return value;
}

function readPositiveInteger(value: unknown): number | undefined {
  const numberValue = readFiniteNumber(value);
  if (numberValue === undefined || numberValue <= 0) {
    return undefined;
  }

  return Math.floor(numberValue);
}

function getDocSize(editor: Editor): number {
  const size = editor.state.doc.content?.size;
  return typeof size === 'number' && Number.isFinite(size) ? Math.max(0, size) : 0;
}

function clampPosition(editor: Editor, position: number): number {
  const docSize = getDocSize(editor);
  return Math.max(0, Math.min(position, docSize));
}

function getLineNumberForPosition(editor: Editor, position: number): number {
  const textBefore = editor.state.doc.textBetween(0, clampPosition(editor, position), '\n', '\n');
  return Math.max(1, textBefore.split('\n').length);
}

function findPositionForLineNumber(editor: Editor, lineNumber: number): number {
  const docSize = getDocSize(editor);
  if (docSize <= 1 || lineNumber <= 1) {
    return Math.min(1, docSize);
  }

  let low = 0;
  let high = docSize;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const midLine = getLineNumberForPosition(editor, mid);
    if (midLine < lineNumber) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return clampPosition(editor, low);
}

function findPositionForText(editor: Editor, text?: string): number | undefined {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) {
    return undefined;
  }

  const docSize = getDocSize(editor);
  const documentText = editor.state.doc.textBetween(0, docSize, '\n', '\n');
  const index = documentText.indexOf(trimmed);
  if (index < 0) {
    return undefined;
  }

  return clampPosition(editor, index + 1);
}

function resolveThreadTarget(
  editor: Editor,
  thread: GpdocCommentThreadSummary,
): { fallback: boolean; lineNumber?: number; position: number } {
  const explicitPosition =
    readFiniteNumber(thread.from) ??
    readFiniteNumber(thread.target?.from);
  const explicitLineNumber =
    readPositiveInteger(thread.lineNumber) ??
    readPositiveInteger(thread.line) ??
    readPositiveInteger(thread.target?.lineNumber) ??
    readPositiveInteger(thread.target?.line);
  const selectedText = thread.selectedText || thread.target?.selectedText;
  const lineContent = thread.lineContent || thread.target?.lineContent;

  if (explicitPosition !== undefined) {
    return {
      fallback: false,
      lineNumber: explicitLineNumber,
      position: clampPosition(editor, explicitPosition),
    };
  }

  if (explicitLineNumber !== undefined) {
    return {
      fallback: false,
      lineNumber: explicitLineNumber,
      position: findPositionForLineNumber(editor, explicitLineNumber),
    };
  }

  const textPosition = findPositionForText(editor, selectedText) ?? findPositionForText(editor, lineContent);
  if (textPosition !== undefined) {
    return {
      fallback: false,
      lineNumber: getLineNumberForPosition(editor, textPosition),
      position: textPosition,
    };
  }

  return {
    fallback: true,
    lineNumber: undefined,
    position: Math.min(1, getDocSize(editor)),
  };
}

function estimateFallbackTop(lineNumber?: number): number {
  const safeLineNumber = lineNumber && lineNumber > 0 ? lineNumber : 1;
  return MIN_MARKER_TOP + (safeLineNumber - 1) * DEFAULT_LINE_HEIGHT;
}

function getPlacementTop(
  editor: Editor,
  rootElement: HTMLElement,
  position: number,
  lineNumber?: number,
): { fallback: boolean; top: number } {
  try {
    const coords = editor.view.coordsAtPos(position);
    const rootRect = rootElement.getBoundingClientRect();
    const top = Number(coords?.top) - rootRect.top + rootElement.scrollTop;
    if (Number.isFinite(top)) {
      return {
        fallback: false,
        top: Math.max(MIN_MARKER_TOP, top),
      };
    }
  } catch {
    // Fall back to line-based placement when ProseMirror cannot map a stale anchor.
  }

  return {
    fallback: true,
    top: estimateFallbackTop(lineNumber),
  };
}

function groupPlacements(placements: MarkerPlacement[]): MarkerGroup[] {
  const groups: MarkerGroup[] = [];
  const sorted = [...placements].sort((left, right) => left.top - right.top);

  sorted.forEach((placement) => {
    const previousGroup = groups[groups.length - 1];
    if (previousGroup && Math.abs(previousGroup.top - placement.top) <= GROUP_DISTANCE_PX) {
      previousGroup.threads.push(placement.thread);
      previousGroup.threadIds.push(placement.thread.id);
      previousGroup.count += 1;
      previousGroup.fallback = previousGroup.fallback || placement.fallback;
      previousGroup.resolved = previousGroup.resolved && placement.thread.resolved === true;
      if (!previousGroup.lineNumber && placement.lineNumber) {
        previousGroup.lineNumber = placement.lineNumber;
      }
      return;
    }

    groups.push({
      count: 1,
      fallback: placement.fallback,
      lineNumber: placement.lineNumber,
      resolved: placement.thread.resolved === true,
      threadIds: [placement.thread.id],
      threads: [placement.thread],
      top: placement.top,
    });
  });

  return groups;
}

function getMarkerLabel(group: MarkerGroup): string {
  const lineSuffix = group.lineNumber ? ` on line ${group.lineNumber}` : '';
  const state = group.resolved ? 'resolved' : 'open';
  const threadLabel = group.count === 1 ? 'comment thread' : 'comment threads';
  return `${group.count} ${state} ${threadLabel}${lineSuffix}`;
}

export interface CommentMarkersProps {
  activeCommentThreadId?: string | null;
  commentThreads: GpdocCommentThreadSummary[];
  editor: Editor;
  onCommentThreadOpen?: GpdocCommentThreadOpenHandler;
  rootElement: HTMLElement | null;
  showResolvedComments: boolean;
}

// @spec EDITOR-GPDOC-REVIEW-001, EDITOR-GPDOC-REVIEW-002, EDITOR-GPDOC-REVIEW-003, EDITOR-GPDOC-REVIEW-004, EDITOR-GPDOC-REVIEW-005, EDITOR-GPDOC-REVIEW-006, EDITOR-GPDOC-REVIEW-007, EDITOR-GPDOC-REVIEW-008, EDITOR-GPDOC-REVIEW-009, EDITOR-GPDOC-REVIEW-010, EDITOR-GPDOC-REVIEW-052
export function CommentMarkers({
  activeCommentThreadId = null,
  commentThreads,
  editor,
  onCommentThreadOpen,
  rootElement,
  showResolvedComments,
}: CommentMarkersProps) {
  const visibleThreads = useMemo(
    () =>
      commentThreads.filter((thread) => {
        if (!thread?.id) {
          return false;
        }
        return showResolvedComments || thread.resolved !== true;
      }),
    [commentThreads, showResolvedComments],
  );
  const [groups, setGroups] = useState<MarkerGroup[]>([]);

  useEffect(() => {
    if (!rootElement || !editor || editor.isDestroyed || visibleThreads.length === 0) {
      setGroups([]);
      return undefined;
    }

    let frameId = 0;

    const updateMarkers = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        if (editor.isDestroyed) {
          return;
        }
        const placements = visibleThreads.map((thread) => {
          const target = resolveThreadTarget(editor, thread);
          const placement = getPlacementTop(
            editor,
            rootElement,
            target.position,
            target.lineNumber,
          );

          return {
            fallback: target.fallback || placement.fallback,
            lineNumber: target.lineNumber,
            thread,
            top: placement.top,
          };
        });

        setGroups(groupPlacements(placements));
      });
    };

    updateMarkers();
    editor.on('update', updateMarkers);
    editor.on('selectionUpdate', updateMarkers);
    window.addEventListener('resize', updateMarkers);
    window.addEventListener('scroll', updateMarkers, true);

    return () => {
      cancelAnimationFrame(frameId);
      editor.off('update', updateMarkers);
      editor.off('selectionUpdate', updateMarkers);
      window.removeEventListener('resize', updateMarkers);
      window.removeEventListener('scroll', updateMarkers, true);
    };
  }, [editor, rootElement, visibleThreads]);

  if (groups.length === 0) {
    return null;
  }

  return (
    <div className="gpdoc-comment-markers" aria-hidden={false}>
      {groups.map((group) => {
        const primaryThread = group.threads[0];
        const active = activeCommentThreadId
          ? group.threadIds.includes(activeCommentThreadId)
          : false;
        const markerCount = group.count > 1 ? group.count : Math.max(1, primaryThread.commentCount || 1);

        return (
          <button
            type="button"
            key={group.threadIds.join(':')}
            className={`gpdoc-comment-marker-btn${active ? ' gpdoc-comment-marker-btn-active' : ''}`}
            style={{ top: `${Math.max(MIN_MARKER_TOP, group.top)}px` }}
            aria-label={getMarkerLabel(group)}
            data-fallback={group.fallback ? 'true' : 'false'}
            data-line-number={group.lineNumber || undefined}
            data-resolved={group.resolved ? 'true' : 'false'}
            data-thread-ids={group.threadIds.join(',')}
            onClick={() => onCommentThreadOpen?.(primaryThread.id, primaryThread, group)}
          >
            <span className="gpdoc-comment-marker-dot" aria-hidden="true" />
            <span className="gpdoc-comment-marker-count">{markerCount}</span>
          </button>
        );
      })}
    </div>
  );
}
