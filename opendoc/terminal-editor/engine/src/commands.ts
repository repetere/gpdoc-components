import { fail, ok, validUnicode, type Result } from './errors.js';
import { sealDraft, validDraft, MAX_BYTES, type Draft, type DraftPolicy, type Transaction } from './model.js';
import { graphemeOffsets, sourceOffsets, offsetAt, boundaryIndex, snap, lineAt, displayColumn, atColumn, lineOffsets } from './unicode.js';
export type Command = { type: string; [key: string]: any };
export type Effect = { type: string; [key: string]: any };
const result = (draft: Draft, effects: Effect[] = []) => ok({ draft: sealDraft(draft), effects });
const selection = (d: Draft) => ({ anchor: d.anchor, head: d.head });
const range = (d: Draft) => ({ start: Math.min(d.anchor, d.head), end: Math.max(d.anchor, d.head) });
const transactionBytes = (t: Transaction) => Buffer.byteLength(t.inserted) + Buffer.byteLength(t.removed);
const isBoundary = (d: Draft, n: number) => Number.isSafeInteger(n) && n >= 0 && n <= d.text.length && offsetAt(d.offsets, boundaryIndex(d.offsets, n)) === n;
function candidate(text: string, policy: DraftPolicy): Result<void> {
  if (!validUnicode(text)) return fail('INVALID_ENCODING');
  if (text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES) return fail('FILE_TOO_LARGE');
  try { const checked = policy.checkCandidate(text); return checked?.ok ? ok(undefined) : fail(['INVALID_ENCODING', 'FILE_TOO_LARGE', 'PROTECTED_METADATA'].includes(checked?.error?.code) ? checked.error.code : 'INPUT_REJECTED'); }
  catch { return fail('INPUT_REJECTED'); }
}
// @spec CLI-TERMINAL-016, CLI-TERMINAL-017, CLI-TERMINAL-018, CLI-TERMINAL-020, CLI-TERMINAL-022
function replace(d: Draft, start: number, end: number, inserted: string, policy: DraftPolicy, typing: boolean, time: number) {
  if (!isBoundary(d, start) || !isBoundary(d, end) || start > end || !validUnicode(inserted)) return fail('USAGE');
  const text = d.text.slice(0, start) + inserted + d.text.slice(end);
  const checked = candidate(text, policy); if (!checked.ok) return checked;
  if (text === d.text) return result({ ...d, group: false });
  const offsets = sourceOffsets(text), head = snap(offsets, start + inserted.length);
  const transaction: Transaction = { range: { start, end }, inserted, removed: d.text.slice(start, end), beforeSelection: selection(d), afterSelection: { anchor: head, head }, time, typing };
  const undo = d.undo.slice(), last = undo.at(-1);
  const coalesce = d.group && typing && last?.typing && time >= last.time && time - last.time <= 500
    && !last.removed && !transaction.removed && last.range.start + last.inserted.length === start;
  if (coalesce) undo[undo.length - 1] = { ...last, inserted: last.inserted + inserted, afterSelection: transaction.afterSelection, time };
  else undo.push(transaction);
  let historyBytes = undo.reduce((sum, item) => sum + transactionBytes(item), 0), expired = false;
  while (undo.length > 1000 || historyBytes > 8 * 1024 * 1024) { historyBytes -= transactionBytes(undo.shift()!); expired = true; }
  return result({ ...d, text, offsets, lines: lineOffsets(text), anchor: head, head, version: d.version + 1, dirty: text !== d.savedText,
    undo, redo: [], historyBytes, historyExpired: d.historyExpired || expired, group: typing, selecting: false, preferredColumn: null },
  expired && !d.historyExpired ? [{ type: 'notice', text: 'Older undo history expired' }] : []);
}
export function newlineFor(text: string): string {
  let lf = 0, crlf = 0, first = '';
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') { const kind = text[i - 1] === '\r' ? '\r\n' : '\n'; first ||= kind; kind === '\n' ? lf++ : crlf++; }
  return lf === crlf ? first || '\n' : crlf > lf ? '\r\n' : '\n';
}
function lineEnd(d: Draft, row: number) { const end = d.lines[row + 1] ?? d.text.length; return end > 0 && d.text[end - 1] === '\n' ? end - (d.text[end - 2] === '\r' ? 2 : 1) : end; }
function wordMove(d: Draft, direction: string, count: number): number {
  let index = boundaryIndex(d.offsets, d.head);
  const kind = (i: number) => { const text = d.text.slice(offsetAt(d.offsets, i), offsetAt(d.offsets, i + 1)); return /^\s/u.test(text) ? 0 : /^[\p{L}\p{N}_]/u.test(text) ? 1 : 2; };
  for (let n = 0; n < count; n++) {
    if (direction === 'wordPrev') { index = Math.max(0, index - 1); while (index > 0 && kind(index) === 0) index--; const k = kind(index); while (index > 0 && kind(index - 1) === k) index--; }
    else if (direction === 'wordForward') {
      while (index < d.offsets.length - 1 && kind(index) === 0) index++;
      const k = kind(index); while (index < d.offsets.length - 1 && kind(index) === k) index++;
    }
    else if (direction === 'wordEnd') { index = Math.min(d.offsets.length - 1, index + 1); while (index < d.offsets.length - 2 && kind(index) === 0) index++; const k = kind(index); while (index < d.offsets.length - 2 && kind(index + 1) === k) index++; }
    else { const k = kind(index); while (index < d.offsets.length - 1 && kind(index) === k) index++; while (index < d.offsets.length - 1 && kind(index) === 0) index++; }
  }
  return offsetAt(d.offsets, index);
}
// @spec CLI-TERMINAL-014, CLI-TERMINAL-015, CLI-TERMINAL-016, CLI-TERMINAL-018, CLI-TERMINAL-019, CLI-TERMINAL-021, CLI-TERMINAL-028, CLI-TERMINAL-029, CLI-TERMINAL-032, CLI-TERMINAL-033, CLI-TERMINAL-034, CLI-TERMINAL-036, CLI-TERMINAL-037, CLI-TERMINAL-039
export function applyCommand(d: Draft, c: Command, policy: DraftPolicy): Result<{ draft: Draft; effects: Effect[] }> {
  try { return execute(d, c, policy); } catch { return fail('USAGE'); }
}
function execute(d: Draft, c: Command, policy: DraftPolicy): Result<{ draft: Draft; effects: Effect[] }> {
  if (!validDraft(d) || !c || typeof c.type !== 'string' || !policy || typeof policy.editable !== 'boolean' || typeof policy.checkCandidate !== 'function') return fail('USAGE');
  const count = c.count ?? 1;
  if (!Number.isSafeInteger(count) || count < 1 || count > 9999) return fail('USAGE');
  const mutations = ['insert', 'replace', 'newline', 'delete', 'cut', 'paste', 'undo', 'redo', 'vimInsert', 'vimDelete'];
  if (mutations.includes(c.type) && (!policy.editable || d.presentation === 'preview' || d.focus === 'preview')) return fail('READ_ONLY');
  if (c.type === 'promptText' && !validUnicode(c.text)) return fail('INVALID_ENCODING');
  if (['save', 'quit', 'saveQuit', 'help', 'metadata', 'reload', 'image', 'search', 'repeatSearch', 'ex', 'promptKey', 'promptText', 'hint', 'escape', 'pending'].includes(c.type)) return result({ ...d, group: false }, [c]);
  if (c.type === 'saveBoundary') return result({ ...d, group: false });
  if (c.type === 'confirmedSave') {
    if (!validUnicode(c.text) || Buffer.byteLength(c.text) > MAX_BYTES) return fail('USAGE');
    return result({ ...d, savedText: c.text, dirty: d.text !== c.text, group: false });
  }
  if (c.type === 'presentation' || c.type === 'cycleMode') {
    const modes = ['edit', 'split', 'preview']; const mode = c.type === 'cycleMode' ? modes[(modes.indexOf(d.presentation) + 1) % 3] : c.mode;
    if (!modes.includes(mode)) return fail('USAGE');
    if (!policy.editable && mode !== 'preview') return fail('READ_ONLY');
    const entering = mode === 'preview' && d.presentation !== 'preview', leaving = mode !== 'preview' && d.presentation === 'preview';
    return result({ ...d, presentation: mode, focus: mode === 'preview' ? 'preview' : 'source', group: false, selecting: false,
      ...(leaving && d.editingSelection ? d.editingSelection : {}), editingSelection: entering ? selection(d) : leaving ? null : d.editingSelection });
  }
  if (c.type === 'focus') return result(d.presentation === 'split' ? { ...d, focus: d.focus === 'source' ? 'preview' : 'source', group: false } : d);
  if (c.type === 'toggleSelection') return result({ ...d, selecting: !d.selecting, anchor: d.head, group: false });
  if (c.type === 'endSelection') return result({ ...d, selecting: false, anchor: d.head, group: false });
  if (c.type === 'select') {
    if (!isBoundary(d, c.anchor) || !isBoundary(d, c.head)) return fail('USAGE');
    return result({ ...d, anchor: c.anchor, head: c.head, group: false, preferredColumn: null });
  }
  // @spec CLI-TERMINAL-028, CLI-TERMINAL-029
  if (c.type === 'mappedMove') {
    if (!isBoundary(d, c.head) || !Number.isSafeInteger(c.preferredColumn) || c.preferredColumn < 0 || c.preferredColumn > 240) return fail('USAGE');
    return result({ ...d, head: c.head, anchor: c.extend || d.selecting ? d.anchor : c.head, preferredColumn: c.preferredColumn, group: false });
  }
  if (c.type === 'move') {
    if (c.pageRows !== undefined && (!Number.isSafeInteger(c.pageRows) || c.pageRows < 1 || c.pageRows > 117)) return fail('USAGE');
    let head = d.head, preferredColumn: number | null = null; const index = boundaryIndex(d.offsets, head), row = lineAt(d.lines, head);
    switch (c.motion) {
      case 'left': head = offsetAt(d.offsets, Math.max(0, index - count)); break;
      case 'right': head = offsetAt(d.offsets, Math.min(d.offsets.length - 1, index + count)); break;
      case 'home': head = d.lines[row]; break;
      case 'end': head = lineEnd(d, row); break;
      case 'docStart': head = d.lines[Math.min(d.lines.length - 1, count - 1)]; break;
      case 'docEnd': head = c.count ? d.lines[Math.min(d.lines.length - 1, count - 1)] : d.text.length; break;
      case 'wordNext': case 'wordPrev': case 'wordEnd': case 'wordForward': head = wordMove(d, c.motion, count); break;
      case 'up': case 'down': case 'pageUp': case 'pageDown': {
        const page = c.motion.startsWith('page') ? Math.max(1, Math.min(117, c.pageRows ?? 20)) : 1;
        const target = Math.max(0, Math.min(d.lines.length - 1, row + (['up', 'pageUp'].includes(c.motion) ? -1 : 1) * page * count));
        preferredColumn = d.preferredColumn ?? displayColumn(d.text, d.lines[row], head);
        head = atColumn(d.text, d.lines[target], lineEnd(d, target), preferredColumn); break;
      }
      default: return fail('USAGE');
    }
    return result({ ...d, head, anchor: c.extend || d.selecting ? d.anchor : head, group: false, preferredColumn });
  }
  if (c.type === 'undo' || c.type === 'redo') {
    if (count > 1) {
      let next = d;
      for (let index = 0; index < Math.min(count, c.type === 'undo' ? d.undo.length : d.redo.length); index++) {
        const step = execute(next, { type: c.type }, policy); if (!step.ok) return step; next = step.value.draft;
      }
      return result(next);
    }
    const undoing = c.type === 'undo', source = undoing ? d.undo : d.redo, transaction = source.at(-1);
    if (!transaction) return result({ ...d, group: false });
    const inserted = undoing ? transaction.removed : transaction.inserted, removed = undoing ? transaction.inserted : transaction.removed;
    const text = d.text.slice(0, transaction.range.start) + inserted + d.text.slice(transaction.range.start + removed.length);
    const checked = candidate(text, policy); if (!checked.ok) return checked;
    return result({ ...d, text, offsets: sourceOffsets(text), lines: lineOffsets(text), version: d.version + 1, dirty: text !== d.savedText,
      ...(undoing ? transaction.beforeSelection : transaction.afterSelection), group: false,
      undo: undoing ? d.undo.slice(0, -1) : [...d.undo, transaction], redo: undoing ? [...d.redo, transaction] : d.redo.slice(0, -1) });
  }
  let { start, end } = range(d); let text = '', typing = false;
  const time = c.time ?? 0; if (!Number.isFinite(time) || time < 0) return fail('USAGE');
  if (c.type === 'insert' || c.type === 'replace') {
    if (!validUnicode(c.text)) return fail('INVALID_ENCODING'); text = c.text;
    if (c.type === 'replace') { start = c.start; end = c.end; }
    typing = !c.paste && start === end && !/[\r\n]/.test(text) && text.length > 0;
  } else if (c.type === 'newline') text = newlineFor(d.text);
  else if (c.type === 'paste') {
    if (!validUnicode(d.clipboard)) return fail('USAGE');
    if (Buffer.byteLength(d.clipboard) * count > MAX_BYTES) return fail('FILE_TOO_LARGE');
    text = d.clipboard.repeat(count);
    if (c.after !== undefined) {
      if (d.clipboardLinewise) {
        const row = lineAt(d.lines, d.head), newline = newlineFor(d.text);
        start = end = c.after ? d.lines[row + 1] ?? d.text.length : d.lines[row];
        if (c.after && start === d.text.length && start > 0 && d.text[start - 1] !== '\n') text = newline + text;
        else if (text && !text.endsWith('\n')) text += newline;
      } else if (c.after) start = end = offsetAt(d.offsets, Math.min(d.offsets.length - 1, boundaryIndex(d.offsets, d.head) + 1));
    }
  }
  else if (c.type === 'delete') {
    if (![1, -1].includes(c.direction)) return fail('USAGE');
    if (start === end) { const index = boundaryIndex(d.offsets, start); c.direction < 0 ? start = offsetAt(d.offsets, Math.max(0, index - count)) : end = offsetAt(d.offsets, Math.min(d.offsets.length - 1, index + count)); }
    if (c.yank) {
      const edited = replace(d, start, end, '', policy, false, time);
      return edited.ok ? result({ ...edited.value.draft, clipboard: d.text.slice(start, end), clipboardLinewise: false }, edited.value.effects) : edited;
    }
  } else if (c.type === 'copy' || c.type === 'cut' || c.type === 'vimDelete') {
    const linewise = c.scope === 'line' || (c.type === 'cut' && start === end);
    if (linewise) { const first = lineAt(d.lines, c.visual ? start : d.head), last = c.visual ? lineAt(d.lines, end) + 1 : first + count; start = d.lines[first]; end = c.change ? lineEnd(d, Math.min(d.lines.length - 1, last - 1)) : d.lines[last] ?? d.text.length; }
    else if (c.scope === 'word') {
      start = d.head; end = wordMove(d, 'wordNext', count);
      if (c.change) while (end > start && /^\s+$/u.test(d.text.slice(offsetAt(d.offsets, boundaryIndex(d.offsets, end) - 1), end))) end = offsetAt(d.offsets, boundaryIndex(d.offsets, end) - 1);
    }
    else if (c.scope === 'end') { start = d.head; end = lineEnd(d, Math.min(d.lines.length - 1, lineAt(d.lines, d.head) + count - 1)); }
    else if (c.visual) end = offsetAt(d.offsets, Math.min(d.offsets.length - 1, boundaryIndex(d.offsets, end) + 1));
    const clipboard = d.text.slice(start, end);
    if (c.type === 'copy') return result({ ...d, clipboard, clipboardLinewise: linewise, group: false, ...(c.visual ? { selecting: false, anchor: d.head } : {}) });
    const edited = replace(d, start, end, '', policy, false, time);
    return edited.ok ? result({ ...edited.value.draft, clipboard, clipboardLinewise: linewise }, edited.value.effects) : edited;
  } else if (c.type === 'vimInsert') {
    const row = lineAt(d.lines, d.head);
    if (c.action === 'a') start = end = offsetAt(d.offsets, Math.min(d.offsets.length - 1, boundaryIndex(d.offsets, d.head) + 1));
    else if (c.action === 'I') start = end = d.lines[row];
    else if (c.action === 'A') start = end = lineEnd(d, row);
    else if (c.action === 'o' || c.action === 'O') { start = end = c.action === 'o' ? lineEnd(d, row) : d.lines[row]; text = newlineFor(d.text); }
    else if (c.action !== 'i') return fail('USAGE');
    if (!text) return result({ ...d, anchor: start, head: start, group: false });
    const edited = replace(d, start, end, text, policy, false, time);
    if (edited.ok && c.action === 'O') {
      const next = edited.value.draft, undo = next.undo.slice(), afterSelection = { anchor: start, head: start };
      if (undo.length) undo[undo.length - 1] = { ...undo.at(-1)!, afterSelection };
      return result({ ...next, ...afterSelection, undo }, edited.value.effects);
    }
    return edited;
  } else return fail('USAGE');
  return replace(d, start, end, text, policy, typing, time);
}
// @spec CLI-TERMINAL-014, CLI-TERMINAL-024
export function findLiteral(text: unknown, query: unknown, offset: number, direction: number): Result<{ match: { start: number; end: number } | null; wrapped: boolean }> {
  if (!validUnicode(text) || !validUnicode(query) || !Number.isSafeInteger(offset) || offset < 0 || offset > text.length || ![1, -1].includes(direction)) return fail('USAGE');
  if (!query.length || graphemeOffsets(query).length > 257 || Buffer.byteLength(text) > MAX_BYTES) return fail('USAGE');
  const boundaries = new Set(graphemeOffsets(text));
  const search = (from: number, limit: number) => {
    let position = direction === 1 ? text.indexOf(query, from) : from < 0 ? -1 : text.lastIndexOf(query, from);
    while (position >= 0 && (direction === 1 ? position < limit : position >= limit)) {
      if (boundaries.has(position) && boundaries.has(position + query.length)) return { start: position, end: position + query.length };
      position = direction === 1 ? text.indexOf(query, position + 1) : position === 0 ? -1 : text.lastIndexOf(query, position - 1);
    }
    return null;
  };
  const first = search(direction === 1 ? offset : offset - 1, direction === 1 ? text.length + 1 : 0);
  return ok(first ? { match: first, wrapped: false } : { match: search(direction === 1 ? 0 : text.length, direction === 1 ? offset : offset), wrapped: true });
}
