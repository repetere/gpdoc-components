import { fail, ok, validUnicode, type Result } from './errors.js';
import { lineAt, lineOffsets } from './unicode.js';

const TEXT_LIMIT = 65_536;
const ITEM_LIMIT = 500;
const identifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,256}$/.test(value);
const record = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)!);

export type ReviewSuggestion = { id: string; lineNumber: number; logicalBlockNumber: number; oldContent: string; newContent: string; changeType: 'added' | 'modified' | 'deleted' };

// @spec CLI-TERMINAL-149, CLI-TERMINAL-153
export function addReviewComment(input: any): Result<{ comments: Record<string, any>; threadId: string }> {
  try {
    if (!record(input) || !validUnicode(input.text) || !validUnicode(input.commentText) || !input.commentText.trim()
      || input.commentText.length > TEXT_LIMIT || !validUnicode(input.now) || !input.now || !identifier(input.operationId)
      || !Number.isSafeInteger(input.anchor) || !Number.isSafeInteger(input.head)) return fail('INPUT_REJECTED');
    const start = Math.min(input.anchor, input.head), end = Math.max(input.anchor, input.head);
    if (start < 0 || end > input.text.length) return fail('INPUT_REJECTED');
    const lines = lineOffsets(input.text), row = lineAt(lines, start), lineStart = lines[row], rawEnd = lines[row + 1] ?? input.text.length;
    const lineEnd = rawEnd > lineStart && input.text[rawEnd - 1] === '\n' ? rawEnd - (input.text[rawEnd - 2] === '\r' ? 2 : 1) : rawEnd;
    const existing = record(input.comments) ? input.comments : {};
    const currentThreads = record(existing.threads) ? existing.threads : {};
    if (Object.keys(currentThreads).length >= ITEM_LIMIT) return fail('INPUT_REJECTED');
    const threadId = identifier(input.threadId) ? input.threadId : `thread-${input.operationId}`;
    const current = record(currentThreads[threadId]) ? currentThreads[threadId] : null;
    const previous = Array.isArray(current?.comments) ? current.comments.filter(record) : [];
    if (previous.length >= ITEM_LIMIT) return fail('INPUT_REJECTED');
    const post = { id: `comment-${input.operationId}`, text: input.commentText.trim(), author: { userId: 'opendoc-cli-user', name: 'OpenDoc CLI User', email: '', avatar: null }, createdAt: input.now, updatedAt: input.now };
    const comments = [...previous, post];
    const position = current?.position ?? { lineNumber: row + 1, column: start - lineStart + 1, from: start, to: end,
      ...(end > start ? { selectedText: input.text.slice(start, end) } : {}), lineContent: input.text.slice(lineStart, lineEnd) };
    const threads = { ...currentThreads, [threadId]: current ? { ...current, comments, updatedAt: input.now }
      : { id: threadId, position, resolved: false, resolvedBy: null, resolvedAt: null, createdAt: input.now, updatedAt: input.now, comments } };
    const values = Object.values(threads).filter(record);
    return ok({ threadId, comments: { ...existing, threads, metadata: { ...(record(existing.metadata) ? existing.metadata : {}),
      totalComments: values.reduce((sum, thread) => sum + (Array.isArray(thread.comments) ? thread.comments.length : 0), 0),
      resolvedComments: values.filter(thread => thread.resolved === true).length, lastCommentAt: input.now } } });
  } catch { return fail('INPUT_REJECTED'); }
}

// @spec CLI-TERMINAL-154, CLI-TERMINAL-153
export function editReviewComment(input: any): Result<{ comments: Record<string, any>; threadId: string }> {
  try {
    if (!record(input) || !record(input.comments) || !record(input.comments.threads) || !identifier(input.threadId) || !identifier(input.commentId)
      || !validUnicode(input.commentText) || !input.commentText.trim() || input.commentText.length > TEXT_LIMIT || !validUnicode(input.now) || !input.now) return fail('INPUT_REJECTED');
    const thread = input.comments.threads[input.threadId];
    if (!record(thread) || thread.resolved === true || !Array.isArray(thread.comments)) return fail('INPUT_REJECTED');
    const index = thread.comments.findIndex((comment: any) => record(comment) && comment.id === input.commentId);
    const current = thread.comments[index];
    if (index < 0 || !record(current) || current.author?.userId !== 'opendoc-cli-user') return fail('INPUT_REJECTED');
    const posts = thread.comments.map((comment: any, position: number) => position === index ? { ...comment, text: input.commentText.trim(), updatedAt: input.now } : comment);
    const threads = { ...input.comments.threads, [input.threadId]: { ...thread, comments: posts, updatedAt: input.now } };
    return ok({ threadId: input.threadId, comments: { ...input.comments, threads, metadata: { ...(record(input.comments.metadata) ? input.comments.metadata : {}), lastCommentAt: input.now } } });
  } catch { return fail('INPUT_REJECTED'); }
}

// @spec CLI-TERMINAL-150, CLI-TERMINAL-153
export function deriveReviewSuggestions(before: unknown, after: unknown, operationId: unknown): Result<{ enabled: true; items: Record<string, ReviewSuggestion> }> {
  if (!validUnicode(before) || !validUnicode(after) || !identifier(operationId)) return fail('INPUT_REJECTED');
  const oldLines = before.replace(/\r\n?/g, '\n').split('\n'), newLines = after.replace(/\r\n?/g, '\n').split('\n');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let oldEnd = oldLines.length, newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
  const oldMiddle = oldLines.slice(prefix, oldEnd), newMiddle = newLines.slice(prefix, newEnd), count = Math.max(oldMiddle.length, newMiddle.length);
  if (count > ITEM_LIMIT) return fail('INPUT_REJECTED');
  const items: Record<string, ReviewSuggestion> = {};
  for (let index = 0; index < count; index++) {
    const oldContent = oldMiddle[index] ?? '', newContent = newMiddle[index] ?? '';
    if (oldContent === newContent) continue;
    if (oldContent.length > TEXT_LIMIT || newContent.length > TEXT_LIMIT) return fail('INPUT_REJECTED');
    const id = `suggestion-${operationId}-${index + 1}`, lineNumber = prefix + index + 1;
    items[id] = { id, lineNumber, logicalBlockNumber: lineNumber, oldContent, newContent,
      changeType: oldContent ? newContent ? 'modified' : 'deleted' : 'added' };
  }
  return ok({ enabled: true, items });
}

const projected = (line: string | undefined) => {
  const value = line ?? '', match = /^(\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+)|(?:>\s+))?)(.*)$/.exec(value);
  return { prefix: match?.[1] ?? '', text: match?.[2] ?? value };
};

// @spec CLI-TERMINAL-155, CLI-TERMINAL-153
export function upsertLineSuggestion(input: any): Result<{ suggestions: Record<string, any>; suggestionId: string | null }> {
  try {
    if (!record(input) || !record(input.suggestions) || !record(input.suggestions.items) || !validUnicode(input.source)
      || !validUnicode(input.newContent) || /[\r\n]/.test(input.newContent) || input.newContent.length > TEXT_LIMIT
      || !Number.isInteger(input.lineNumber) || input.lineNumber < 1 || !identifier(input.operationId)) return fail('INPUT_REJECTED');
    const lines = input.source.replace(/\r\n?/g, '\n').split('\n'), current = lines[input.lineNumber - 1];
    if (current === undefined) return fail('INPUT_REJECTED');
    const oldContent = projected(current).text;
    if (!oldContent) return fail('INPUT_REJECTED');
    const matches = Object.values(input.suggestions.items).filter((item: any) => record(item) && item.lineNumber === input.lineNumber);
    if (matches.length > 1) return fail('INPUT_REJECTED');
    const existing: any = matches[0];
    if (existing && (!identifier(existing.id) || existing.oldContent !== oldContent || !['modified', 'deleted'].includes(existing.changeType))) return fail('REVIEW_SUGGESTION_STALE');
    const items = { ...input.suggestions.items };
    if (input.newContent === oldContent) {
      if (!existing) return fail('INPUT_REJECTED');
      delete items[existing.id];
      return ok({ suggestionId: null, suggestions: { ...input.suggestions, enabled: true, items } });
    }
    if (!existing && Object.keys(items).length >= ITEM_LIMIT) return fail('INPUT_REJECTED');
    const id = existing?.id ?? `suggestion-${input.operationId}-1`;
    items[id] = { id, lineNumber: input.lineNumber, logicalBlockNumber: input.lineNumber, oldContent, newContent: input.newContent,
      changeType: input.newContent ? 'modified' : 'deleted' };
    return ok({ suggestionId: id, suggestions: { ...input.suggestions, enabled: true, items } });
  } catch { return fail('INPUT_REJECTED'); }
}

// @spec CLI-TERMINAL-151, CLI-TERMINAL-153
export function applyReviewSuggestion(source: unknown, suggestion: any, action: unknown): Result<string> {
  if (!validUnicode(source) || !record(suggestion) || !['accept', 'reject'].includes(String(action))
    || !Number.isInteger(suggestion.lineNumber) || suggestion.lineNumber < 1 || !['added', 'modified', 'deleted'].includes(suggestion.changeType)
    || !validUnicode(suggestion.oldContent) || !validUnicode(suggestion.newContent)) return fail('INPUT_REJECTED');
  const lines = source.replace(/\r\n?/g, '\n').split('\n'), index = suggestion.lineNumber - 1, current = lines[index], line = projected(current);
  if (suggestion.changeType === 'modified') {
    const expected = action === 'accept' ? suggestion.newContent : suggestion.oldContent;
    const alternate = action === 'accept' ? suggestion.oldContent : suggestion.newContent;
    if (line.text === expected) return ok(lines.join('\n'));
    if (line.text !== alternate) return fail('REVIEW_SUGGESTION_STALE');
    lines[index] = line.prefix + expected;
  } else if (suggestion.changeType === 'added') {
    if (action === 'accept') {
      if (line.text === suggestion.newContent) return ok(lines.join('\n'));
      if (current !== undefined) return fail('REVIEW_SUGGESTION_STALE');
      lines.splice(index, 0, suggestion.newContent);
    } else {
      if (line.text !== suggestion.newContent) return fail('REVIEW_SUGGESTION_STALE');
      lines.splice(index, 1);
    }
  } else if (action === 'accept') {
    if (current === undefined || current === '') return ok(lines.join('\n'));
    if (line.text !== suggestion.oldContent) return fail('REVIEW_SUGGESTION_STALE');
    lines.splice(index, 1);
  } else {
    if (line.text === suggestion.oldContent) return ok(lines.join('\n'));
    if (current !== undefined && current !== '') return fail('REVIEW_SUGGESTION_STALE');
    lines.splice(index, 0, suggestion.oldContent);
  }
  return ok(lines.join('\n'));
}
