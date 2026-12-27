import { fail, ok, validUnicode, type Result } from './errors.js';
import { sourceOffsets, lineOffsets, type OffsetIndex } from './unicode.js';
export type Presentation = 'edit' | 'split' | 'preview';
export type Selection = { anchor: number; head: number };
export type Transaction = { range: { start: number; end: number }; removed: string; inserted: string; beforeSelection: Selection; afterSelection: Selection; time: number; typing: boolean };
export type Draft = Selection & {
  text: string; version: number; savedText: string; dirty: boolean; undo: Transaction[]; redo: Transaction[];
  offsets: OffsetIndex; lines: number[]; historyBytes: number; historyExpired: boolean; group: boolean;
  presentation: Presentation; focus: 'source' | 'preview'; editingSelection: Selection | null;
  clipboard: string; clipboardLinewise: boolean; preferredColumn: number | null; selecting: boolean; scrollAnchor: number;
};
export type DraftPolicy = { editable: boolean; checkCandidate: (text: string) => Result<void> };
export const MAX_BYTES = 1048576;
const issued = new WeakSet<Draft>();
// @spec CLI-TERMINAL-014, CLI-TERMINAL-015, CLI-TERMINAL-016, CLI-TERMINAL-017
export function sealDraft(draft: Draft): Draft {
  if (issued.has(draft)) return draft;
  for (const stack of [draft.undo, draft.redo]) {
    if (Object.isFrozen(stack)) continue;
    for (const transaction of stack) {
      if (Object.isFrozen(transaction)) continue;
      Object.freeze(transaction.range); Object.freeze(transaction.beforeSelection); Object.freeze(transaction.afterSelection); Object.freeze(transaction);
    }
    Object.freeze(stack);
  }
  Object.freeze(draft.offsets); Object.freeze(draft.lines);
  if (draft.editingSelection) Object.freeze(draft.editingSelection);
  Object.freeze(draft); issued.add(draft); return draft;
}
// @spec CLI-TERMINAL-013, CLI-TERMINAL-014, CLI-TERMINAL-015, CLI-TERMINAL-021, CLI-TERMINAL-080
export function createDraft(text: unknown): Result<Draft> {
  if (!validUnicode(text)) return fail('INVALID_ENCODING');
  if (text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES) return fail('FILE_TOO_LARGE');
  return ok(sealDraft({ text, savedText: text, dirty: false, version: 0, anchor: 0, head: 0, undo: [], redo: [],
    offsets: sourceOffsets(text), lines: lineOffsets(text), historyBytes: 0, historyExpired: false, group: false,
    presentation: 'edit', focus: 'source', editingSelection: null, clipboard: '', clipboardLinewise: false, preferredColumn: null, selecting: false, scrollAnchor: 0 }));
}
export function validDraft(value: any): value is Draft {
  return issued.has(value);
}
