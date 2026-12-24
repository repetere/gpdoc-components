import type { CSSProperties } from 'react';
import type { Editor } from '@tiptap/core';
import type { BlockGutterRowMetadata } from './extensions/block-gutter';
import type { SearchOptions, SearchResult } from './extensions/search';
import type { SpecialPreviewContext } from './extensions/special-previews';
import type { GpdocDesignTheme } from './design-theme';
import type {
  LiveCollaboratorAwareness,
  LiveCursorPosition,
  LiveSelectionRange,
} from './extensions/live-collaboration-awareness';
import type { GpdocSuggestionSummary } from './extensions/inline-suggestions';

export type LiveEditorSelectionChange = {
  source: 'gpdoc';
  position: LiveCursorPosition;
  selection: LiveSelectionRange;
};

export interface GpdocCommentThreadTarget {
  from?: number;
  to?: number;
  logicalBlockNumber?: number;
  lineNumber?: number;
  line?: number;
  column?: number;
  selectedText?: string;
  lineContent?: string;
}

export interface GpdocCommentThreadSummary {
  id: string;
  resolved?: boolean;
  commentCount?: number;
  createdAt?: string | null;
  latestCommentText?: string;
  latestAuthorName?: string;
  from?: number;
  to?: number;
  logicalBlockNumber?: number;
  lineNumber?: number;
  line?: number;
  column?: number;
  selectedText?: string;
  lineContent?: string;
  target?: GpdocCommentThreadTarget;
}

export interface GpdocCommentMarkerGroup {
  threadIds: string[];
  lineNumber?: number;
  fallback: boolean;
  resolved: boolean;
}

export type GpdocCommentThreadOpenHandler = (
  threadId: string,
  thread: GpdocCommentThreadSummary,
  group: GpdocCommentMarkerGroup,
) => void;

export interface GpdocCommentCreateSelection {
  from: number;
  to: number;
  selectedText: string;
  lineNumber: number;
  logicalBlockNumber: number;
  column: number;
  lineContent: string;
}

export type GpdocCommentCreateHandler = (
  selection: Readonly<GpdocCommentCreateSelection>,
) => void;

export interface GpdocCommentCreateLineTarget {
  logicalBlockNumber: number;
  sourceLineNumber?: number;
  lineContent: string;
}

export type GpdocGutterCommentCreateHandler = (
  target: Readonly<GpdocCommentCreateLineTarget>,
) => void;

export interface GpdocGutterLineCommentTarget {
  lineNumber: number;
  visualLineNumber: number;
  lineContent: string;
}

export type GpdocGutterLineCommentCreateHandler = (
  target: Readonly<GpdocGutterLineCommentTarget>,
) => void;

export interface GpdocEditorProps {
  value?: string;
  onChange?: (markdown: string) => void;
  theme?: 'light' | 'dark';
  designTheme?: GpdocDesignTheme | null;
  gutterVisible?: boolean;
  fitContentToWindow?: boolean;
  allowTablesToOverflow?: boolean;
  tableEditMode?: 'toolbar' | 'modal';
  imageEditMode?: 'disabled' | 'modal';
  placeholder?: string;
  editable?: boolean;
  className?: string;
  overlayClassName?: string;
  overlayTabIndex?: 0 | -1;
  style?: CSSProperties;
  autofocus?: boolean;
  previewContext?: SpecialPreviewContext;
  onDataVariablesOpen?: NonNullable<SpecialPreviewContext['onDataVariablesOpen']>;
  collaborationAwareness?: LiveCollaboratorAwareness[];
  suggestions?: GpdocSuggestionSummary[] | unknown;
  onSelectionChange?: (selection: LiveEditorSelectionChange) => void;
  commentThreads?: GpdocCommentThreadSummary[];
  showResolvedComments?: boolean;
  activeCommentThreadId?: string | null;
  onCommentThreadOpen?: GpdocCommentThreadOpenHandler;
  onCommentCreate?: GpdocCommentCreateHandler;
  onGutterCommentCreate?: GpdocGutterCommentCreateHandler;
  onGutterLineCommentCreate?: GpdocGutterLineCommentCreateHandler;
}

export interface GpdocEditorRef {
  focus: () => void;
  blur: () => void;
  getMarkdown: () => string;
  setMarkdown: (markdown: string) => void;
  getSelectionText: () => string;
  insertMarkdown: (markdown: string) => void;
  insertText: (text: string) => boolean;
  insertTextAtSelection?: (text: string, range: { from: number; to: number }) => boolean;
  toggleBold: () => void;
  toggleItalic: () => void;
  toggleUnderline: () => void;
  toggleStrikethrough: () => void;
  toggleCode: () => void;
  toggleHeading: (level: 1 | 2 | 3 | 4 | 5 | 6) => void;
  toggleBulletList: () => void;
  toggleOrderedList: () => void;
  toggleBlockquote: () => void;
  toggleCodeBlock: () => void;
  getSearchResult: () => SearchResult;
  setSearchQuery: (options: SearchOptions) => SearchResult;
  clearSearch: () => SearchResult;
  selectSearchMatch: (index: number) => SearchResult;
  findNextSearchMatch: (direction?: 1 | -1) => SearchResult;
  replaceCurrentSearchMatch: (replacement: string) => SearchResult;
  replaceAllSearchMatches: (replacement: string) => SearchResult;
  setGutterDecorations: (rowMetadata: BlockGutterRowMetadata[]) => boolean;
  setPreviewContext: (previewContext: SpecialPreviewContext) => boolean;
  setDesignTheme: (designTheme: GpdocDesignTheme | null) => void;
  setCollaborationAwareness: (collaborators: LiveCollaboratorAwareness[]) => boolean;
  setSuggestions: (suggestions: GpdocSuggestionSummary[] | unknown) => boolean;
  getEditor: () => Editor | null;
}
