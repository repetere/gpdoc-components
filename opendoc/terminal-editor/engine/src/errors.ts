// @spec CLI-TERMINAL-014, CLI-TERMINAL-125, CLI-TERMINAL-126, CLI-TERMINAL-128
export const messages = Object.freeze({
  USAGE: 'Invalid terminal editor option or command.', TTY_REQUIRED: 'An interactive input and output terminal is required.',
  TERMINAL_UNSUPPORTED: 'This terminal does not support cursor addressing.', INVALID_ENCODING: 'Text must contain valid Unicode.',
  RUNTIME_UNSUPPORTED: 'Windows terminal editing requires Node 22.17+ within 22.x or Node 24.2+. macOS/Linux require Node 20+. Use a current security-patched release.',
  FILE_TOO_LARGE: 'The complete encoded document exceeds the 1 MiB limit.', INVALID_GPDOC: 'The managed envelope cannot be preserved safely.',
  UNSUPPORTED_FORMAT: 'Terminal editing supports Markdown documents only.', UNSAFE_PATH: 'The selected path cannot be authorized safely.',
  PROTECTED_METADATA: 'Review or live metadata requires read-only Preview.', READ_ONLY: 'Content changes are unavailable in this view.',
  FILE_BUSY: 'Another cooperating writer holds the file lock. Retry after it finishes.', REVISION_CONFLICT: 'The file changed. Keep editing or reload; force overwrite is unavailable.',
  SAVE_DENIED: 'The filesystem denied the required save permissions.', SAVE_FAILED: 'Saving failed before replacement.',
  SAVE_UNCERTAIN: 'Replacement may have completed. Verify the submitted save or reload before writing again.',
  FILE_CLEANUP_FAILED: 'Saving succeeded, but an owned save artifact could not be cleaned up.',
  RENDER_LIMIT: 'Source fallback: renderer limit', RENDER_UNAVAILABLE: 'Source fallback: renderer unavailable',
  MEDIA_DENIED: 'Image: preview unavailable; permission or validation failed.', INPUT_REJECTED: 'Input was rejected without changing the draft.',
  REVIEW_SUGGESTION_STALE: 'The review suggestion no longer matches the document.',
  AUTH_REQUIRED: 'Authenticate to the configured OpenDoc service before opening a remote document.',
  SHARED_DOCUMENT_UNAVAILABLE: 'The remote OpenDoc document could not be opened. Check the link, access, and service availability.',
  TTY_LOST: 'The terminal connection was lost.', RUNTIME_FAILED: 'The terminal editor stopped unexpectedly.',
});
export type ErrorCode = keyof typeof messages;
export type Result<T> = { ok: true; value: T } | { ok: false; error: { code: ErrorCode; message: string } };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: ErrorCode = 'USAGE'): Result<never> => {
  const safe = Object.hasOwn(messages, code) ? code : 'USAGE';
  return { ok: false, error: { code: safe, message: messages[safe] } };
};
// @spec CLI-TERMINAL-014, CLI-TERMINAL-092, CLI-TERMINAL-093
export function validUnicode(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!/[\ud800-\udfff]/.test(value)) return true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) { const next = value.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) return false; }
    else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
