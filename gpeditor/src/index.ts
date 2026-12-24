import './styles/editor.css';

export { GpdocEditor } from './GpdocEditor';
export type {
  GpdocEditorProps,
  GpdocEditorRef,
  GpdocCommentMarkerGroup,
  GpdocCommentCreateHandler,
  GpdocCommentCreateLineTarget,
  GpdocCommentCreateSelection,
  GpdocGutterCommentCreateHandler,
  GpdocGutterLineCommentCreateHandler,
  GpdocGutterLineCommentTarget,
  GpdocCommentThreadOpenHandler,
  GpdocCommentThreadSummary,
  GpdocCommentThreadTarget,
  LiveEditorSelectionChange,
} from './types';
export {
  buildInlineSuggestionDecorations,
  normalizeGpdocSuggestionSummaries,
} from './extensions/inline-suggestions';
export type {
  GpdocSuggestionChangeType,
  GpdocSuggestionSummary,
  InlineSuggestionDecorationResult,
} from './extensions/inline-suggestions';
export type { LiveCollaboratorAwareness } from './extensions/live-collaboration-awareness';
export type { GpdocDesignTheme, GpdocDesignThemeStyle } from './design-theme';
export { getDesignThemeStyle } from './design-theme';
export { formatVariableValue, resolveVariablePath } from './variable-data';
export type { SearchOptions, SearchResult } from './extensions/search';

// CSS should be imported separately:
// import '@gpdoc/editor/styles'
// or in non-bundler environments, the CSS is injected by the IIFE wrapper
