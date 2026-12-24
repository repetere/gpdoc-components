import { Node } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { MarkdownSerializerState } from 'prosemirror-markdown';

export function parseGpdocReference(source: string): {type: string; target: string} | null {
  const match = source.trim().match(/^<gpdoc\s+(document|slides)=["'](file:[^\s"'<>]+)["']\s*(?:\/>|>\s*<\/gpdoc>)$/i);
  return match ? {type:match[1].toLowerCase(),target:match[2]} : null;
}

// @spec EDITOR-GPDOC-EMBED-001
export const GpdocReference = Node.create({
  name: 'gpdocReference', group: 'block', atom: true, selectable: true,
  addAttributes() { return {type:{default:'document'},target:{default:''}}; },
  parseHTML() { return [{tag:'gpdoc',getAttrs:(element)=>{
    if (!(element instanceof Element)) return false;
    const attrs = parseGpdocReference(element.outerHTML);
    return attrs || false;
  }}, {tag:'div[data-gpdoc-reference]',getAttrs:(element)=>{
    if (!(element instanceof Element)) return false;
    const type=element.getAttribute('data-gpdoc-reference');
    const target=element.getAttribute('data-gpdoc-target');
    return type&&target ? parseGpdocReference(`<gpdoc ${type}="${target}"></gpdoc>`) || false : false;
  }}]; },
  renderHTML({node}) {return ['div',{'data-gpdoc-reference':node.attrs.type,'data-gpdoc-target':node.attrs.target},'Embedded GPDoc'];},
  addStorage() {return {markdown:{
    serialize:(state:MarkdownSerializerState,node:ProseMirrorNode)=>{
      state.write(`<gpdoc ${node.attrs.type}="${node.attrs.target}"></gpdoc>`);
      state.closeBlock(node);
    }, parse:{},
  }};},
});
