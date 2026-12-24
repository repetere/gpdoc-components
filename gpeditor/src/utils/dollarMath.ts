import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

// A one-character placeholder preserves document offsets for literal dollars.
export const LITERAL_DOLLAR = '\ufffc';

export function restoreLiteralDollars(text: string): string {
  return text.split(LITERAL_DOLLAR).join('\\$');
}

// @spec EDITOR-GPDOC-PREVIEW-008, EDITOR-GPDOC-PREVIEW-010
export function formulaText(node: ProseMirrorNode): string {
  if (!node.forEach) return node.textContent || ''; // Lightweight document adapters.
  let text = '';
  node.forEach((child) => {
    if (child.type.name === 'escapedDollar') text += LITERAL_DOLLAR;
    else if (child.marks?.some((mark) => mark.type.name === 'code')) text += '\0'.repeat(child.nodeSize);
    else if (child.isText) text += child.textContent;
    else text += '\0'.repeat(child.nodeSize);
  });
  return text;
}

export function canOpenInlineDollar(text: string, index: number): boolean {
  return !!text[index + 1] && !/[\r\n]/.test(text[index + 1]);
}

export function canCloseInlineDollar(text: string, index: number, start = 0, standalone = false): boolean {
  // Keep the editor's existing optional inner whitespace, including output
  // written by the formula dialog. A closing dollar cannot open an amount.
  if (/[0-9]/.test(text[index + 1] || '')) return false;
  const numericOpening = /^[+-]?[0-9]/.test(text.slice(start + 1));
  return standalone || !numericOpening || !/\s/.test(text[index - 1]);
}

// @spec EDITOR-GPDOC-PREVIEW-009
export function findInlineDollarMath(text: string) {
  // Preserve the editor's established standalone, whitespace-padded formulas.
  if (/^\$[^$\0]+\$$/.test(text) && text.slice(1, -1).trim()) {
    const sourceMarkdown = restoreLiteralDollars(text);
    return [{ start: 0, end: text.length, latex: sourceMarkdown.slice(1, -1).trim(), sourceMarkdown }];
  }
  const matches: Array<{ start: number; end: number; latex: string; sourceMarkdown: string }> = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '$' || text[start - 1] === '$' || text[start + 1] === '$') continue;
    if (!canOpenInlineDollar(text, start)) continue;
    for (let close = start + 1; close < text.length; close += 1) {
      if (/[\r\n\0]/.test(text[close])) break;
      if (text[close] !== '$') continue;
      if (text[close + 1] === '$') break;
      // Currency amounts can open math (e.g. $10$), but a closing dollar
      // immediately before a digit belongs to the next amount in prose.
      if (!canCloseInlineDollar(text, close, start)) break;
      if (!text.slice(start + 1, close).trim()) break;
      const sourceMarkdown = restoreLiteralDollars(text.slice(start, close + 1));
      matches.push({ start, end: close + 1, latex: sourceMarkdown.slice(1, -1), sourceMarkdown });
      start = close;
      break;
    }
  }
  return matches;
}
