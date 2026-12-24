import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import type { EditorProps } from '@tiptap/pm/view';
import { Node, nodeInputRule } from '@tiptap/core';
import type MarkdownIt from 'markdown-it';
import type { MarkdownSerializerState } from 'prosemirror-markdown';

// @spec EDITOR-GPDOC-PREVIEW-008
// Keep escape intent through markdown-it's HTML boundary instead of guessing
// whether a dollar in the decoded ProseMirror text was escaped in Markdown.
export const EscapedDollar = Node.create({
  name: 'escapedDollar',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  parseHTML: () => [{ tag: 'span[data-gpdoc-escaped-dollar]' }],
  renderHTML: () => ['span', { 'data-gpdoc-escaped-dollar': '' }, '$'],
  renderText: () => '$',
  extendNodeSchema(extension) {
    return extension.name === this.name ? { leafText: () => '$' } : {};
  },
  addProseMirrorPlugins() {
    const type = this.type;
    return [new Plugin({
      props: {
        // Match tiptap-markdown's null fallback so the next parser can handle
        // Markdown/code paste. ProseMirror's public type omits this runtime case.
        clipboardTextParser: ((text, context, plainText) => {
          if (!plainText || context.parent.type.spec.code || !text.includes('\\$')) return null;
          let preservedEscape = false;
          const paragraphs = text.split(/(?:\r\n?|\n)+/).map((line) => {
            const nodes: ProseMirrorNode[] = [];
            let start = 0;
            for (let index = 0; index < line.length; index += 1) {
              if (line[index] !== '$') continue;
              let slashes = 0;
              for (let cursor = index - 1; cursor >= 0 && line[cursor] === '\\'; cursor -= 1) slashes += 1;
              if (slashes % 2 === 0) continue;
              // Plain-text paste retains the visible backslash as text, while
              // retaining literal-dollar intent on serialization and reload.
              if (index > start) nodes.push(type.schema.text(line.slice(start, index)));
              nodes.push(type.create());
              start = index + 1;
              preservedEscape = true;
            }
            if (start < line.length) nodes.push(type.schema.text(line.slice(start)));
            return type.schema.nodes.paragraph.create(null, nodes);
          });
          return preservedEscape ? new Slice(Fragment.fromArray(paragraphs), 1, 1) : null;
        }) as EditorProps['clipboardTextParser'],
      },
    })];
  },
  addInputRules() {
    return [nodeInputRule({
      type: this.type,
      find: (text) => {
        const slashes = text.match(/\\+\$$/);
        if (!slashes || (slashes[0].length - 1) % 2 === 0) return null;
        return { index: text.length - 2, text: '\\$' };
      },
    })];
  },
  addStorage() {
    return {
      markdown: {
        serialize: (state: MarkdownSerializerState) => state.write('\\$'),
        parse: {
          setup(md: MarkdownIt) {
            md.inline.ruler.before('escape', 'gpdoc_escaped_dollar', (state, silent) => {
              if (state.src.slice(state.pos, state.pos + 2) !== '\\$') return false;
              if (!silent) {
                const token = state.push('html_inline', '', 0);
                token.content = '<span data-gpdoc-escaped-dollar="">$</span>';
              }
              state.pos += 2;
              return true;
            });
          },
        },
      },
    };
  },
});
