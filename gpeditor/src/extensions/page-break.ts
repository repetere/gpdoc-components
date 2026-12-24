import { mergeAttributes, Node } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { MarkdownSerializerState } from 'prosemirror-markdown';

export const PAGE_BREAK_MARKDOWN = '<div style="page-break-after: always;"></div>';

const PAGE_BREAK_HTML_PATTERN =
  /<div\b(?=[^>]*(?:data-page-break\s*=\s*["']?true["']?|(?:style\s*=\s*["'][^"']*(?:page-break-after\s*:\s*always|break-after\s*:\s*page)[^"']*["'])))[^>]*>\s*<\/div>/gi;
const PAGE_BREAK_WITH_LEGACY_RULE_PATTERN =
  /(^|(?:\r?\n))[\t ]*---[\t ]*(?:\r?\n){2,}(?=<div style="page-break-after: always;"><\/div>)/g;
const WHITESPACE_PATTERN = /\s+/g;

function compactMarkdown(value: string): string {
  return value.replace(WHITESPACE_PATTERN, '').toLowerCase();
}

export function normalizePageBreakMarkdown(markdown: string): string {
  if (!markdown || typeof markdown !== 'string') {
    return markdown;
  }

  return markdown
    .replace(PAGE_BREAK_HTML_PATTERN, PAGE_BREAK_MARKDOWN)
    .replace(PAGE_BREAK_WITH_LEGACY_RULE_PATTERN, '$1');
}

export function isStandalonePageBreakMarkdown(markdown: string): boolean {
  const normalized = normalizePageBreakMarkdown(markdown).trim();
  return compactMarkdown(normalized) === compactMarkdown(PAGE_BREAK_MARKDOWN);
}

function isPageBreakElement(element: Element): boolean {
  if (element.tagName.toLowerCase() !== 'div') {
    return false;
  }

  if (element.getAttribute('data-page-break') === 'true') {
    return true;
  }

  const style = element.getAttribute('style') || '';
  return (
    /page-break-after\s*:\s*always/i.test(style) ||
    /break-after\s*:\s*page/i.test(style)
  );
}

export const PageBreak = Node.create({
  name: 'pageBreak',

  group: 'block',

  atom: true,

  selectable: true,

  isolating: true,

  parseHTML() {
    return [
      {
        tag: 'div',
        getAttrs: (element) =>
          element instanceof Element && isPageBreakElement(element) ? {} : false,
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-page-break': 'true',
        class: 'gpdoc-page-break',
        style: 'break-after: page; page-break-after: always;',
      }),
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize: (state: MarkdownSerializerState, node: ProseMirrorNode) => {
          state.write(PAGE_BREAK_MARKDOWN);
          state.closeBlock(node);
        },
        parse: {},
      },
    };
  },
});
