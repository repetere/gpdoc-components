import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { frontmatter } from 'micromark-extension-frontmatter';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { math } from 'micromark-extension-math';
import { mathFromMarkdown } from 'mdast-util-math';
import { fail, ok, validUnicode, type Result } from './errors.js';
export type Node = { type: string; position: { start: { offset: number }; end: { offset: number } }; children?: Node[]; [key: string]: any };
export type ParsedMarkdown = { root: Node; version: number; definitions: Record<string, Node>; nodeCount: number; length: number };
const issued = new WeakMap<ParsedMarkdown, string>();
export function matchingMarkdown(tree: ParsedMarkdown | null, text: string, version: number): tree is ParsedMarkdown {
  return !!tree && issued.get(tree) === text && tree.version === version;
}
// Private worker-channel admission, intentionally absent from engine exports.
// Only the scheduler's matching owned Worker reply may call this boundary. Copy
// whitelisted data, rebuild definitions, and bind immutable mappings to the
// exact source/version captured when that request was dispatched.
export function admitWorkerMarkdown(raw: any, text: string, version: number): Result<ParsedMarkdown> {
  try {
    if (!raw || raw.version !== version || raw.length !== text.length || !Number.isInteger(raw.nodeCount) || raw.nodeCount < 1 || raw.nodeCount > 50000 || raw.root?.type !== 'root') return fail('RENDER_UNAVAILABLE');
    const seen = new Set<object>(); let count = 0, stringBytes = 0, alignments = 0;
    const copy = (input: any, depth: number, parent: { start: number; end: number }): Node => {
      if (!input || typeof input !== 'object' || seen.has(input) || ++count > 50000 || depth > 128) throw new Error(); seen.add(input);
      const start = input.position?.start?.offset, end = input.position?.end?.offset;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < parent.start || end < start || end > parent.end || typeof input.type !== 'string' || !/^[a-z][a-zA-Z0-9-]{0,39}$/.test(input.type)) throw new Error();
      const node: Node = { type: input.type, position: { start: { offset: start }, end: { offset: end } } };
      if (['root', 'paragraph', 'heading', 'list', 'listItem', 'blockquote', 'table', 'tableRow', 'tableCell', 'link', 'linkReference', 'emphasis', 'strong', 'delete'].includes(node.type) && !Array.isArray(input.children)) throw new Error();
      if (['paragraph', 'list', 'table', 'tableRow', 'emphasis', 'strong', 'delete'].includes(node.type) && !input.children.length) throw new Error();
      if (['text', 'code', 'inlineCode', 'html', 'yaml', 'toml', 'math', 'inlineMath'].includes(node.type) && typeof input.value !== 'string') throw new Error();
      for (const field of ['value', 'identifier', 'label', 'url', 'title', 'alt', 'lang', 'meta', 'referenceType']) if (input[field] !== undefined && input[field] !== null) {
        const value = input[field]; if (!validUnicode(value) || (stringBytes += Buffer.byteLength(value)) > 4 * 1048576) throw new Error(); node[field] = value;
      }
      for (const field of ['ordered', 'checked', 'spread']) if (input[field] !== undefined && input[field] !== null) { if (typeof input[field] !== 'boolean') throw new Error(); node[field] = input[field]; }
      for (const field of ['depth', 'start']) if (input[field] !== undefined && input[field] !== null) { if (!Number.isSafeInteger(input[field]) || input[field] < 0 || input[field] > 999999999) throw new Error(); node[field] = input[field]; }
      if (node.type === 'heading' && (!Number.isInteger(node.depth) || node.depth < 1 || node.depth > 6)) throw new Error();
      if (input.align !== undefined) { if (!Array.isArray(input.align) || (alignments += input.align.length) > 50000 || input.align.some((align: unknown) => ![null, 'left', 'right', 'center'].includes(align as any))) throw new Error(); node.align = [...input.align]; }
      if (input.children !== undefined) {
        if (!Array.isArray(input.children) || input.children.length > 50000) throw new Error();
        node.children = input.children.map((child: any) => copy(child, depth + 1, { start, end }));
        for (let i = 1; i < node.children!.length; i++) if (node.children![i].position.start.offset < node.children![i - 1].position.end.offset) throw new Error();
      }
      Object.freeze(node.position.start); Object.freeze(node.position.end); Object.freeze(node.position); if (node.align) Object.freeze(node.align); if (node.children) Object.freeze(node.children); Object.freeze(node); return node;
    };
    const root = copy(raw.root, 0, { start: 0, end: text.length });
    if (count !== raw.nodeCount || root.position.start.offset !== 0 || root.position.end.offset !== text.length) return fail('RENDER_UNAVAILABLE');
    const definitions: Record<string, Node> = Object.create(null), stack = [root];
    while (stack.length) { const node = stack.pop()!; if (node.type === 'definition' && typeof node.identifier === 'string' && !Object.hasOwn(definitions, node.identifier)) definitions[node.identifier] = node; for (let i = (node.children?.length ?? 0) - 1; i >= 0; i--) stack.push(node.children![i]); }
    Object.freeze(definitions); const tree = Object.freeze({ root, version, definitions, nodeCount: count, length: text.length }); issued.set(tree, text); return ok(tree);
  } catch { return fail('RENDER_UNAVAILABLE'); }
}
// @spec CLI-TERMINAL-014, CLI-TERMINAL-044, CLI-TERMINAL-083
export function parseMarkdown(text: unknown, version: number): Result<ParsedMarkdown> {
  if (!validUnicode(text) || !Number.isSafeInteger(version) || version < 0) return fail('USAGE');
  if (text.length > 1048576 || Buffer.byteLength(text) > 1048576) return fail('FILE_TOO_LARGE');
  try {
    // An unambiguous first block already exceeds the tree-depth ceiling.
    if (text.startsWith('> '.repeat(129))) return fail('RENDER_LIMIT');
    let root: Node;
    if (/^[\p{L}\p{N}]/u.test(text) && !/[^\p{L}\p{N}\p{M} ]/u.test(text) && !text.endsWith(' ')) {
      // Syntax-free single-line paragraphs have exactly three MDAST nodes.
      // Keep UTF-16 positions and the normal immutable admission path below.
      const position = () => ({ start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: text.length + 1, offset: text.length } });
      root = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: text, position: position() }], position: position() }], position: position() };
    } else {
      root = fromMarkdown(text, { extensions: [gfm(), frontmatter(['yaml', 'toml']), math()],
        mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(['yaml', 'toml']), mathFromMarkdown()] }) as Node;
    }
    const definitions: Record<string, Node> = Object.create(null), stack = [{ node: root, depth: 0 }]; let nodeCount = 0;
    while (stack.length) {
      const { node, depth } = stack.pop()!;
      if (++nodeCount > 50000 || depth > 128) return fail('RENDER_LIMIT');
      if (!node.position || !Number.isInteger(node.position.start.offset) || !Number.isInteger(node.position.end.offset)
        || node.position.start.offset < 0 || node.position.end.offset > text.length) return fail('RENDER_UNAVAILABLE');
      if (node.type === 'definition' && !Object.hasOwn(definitions, node.identifier)) definitions[node.identifier] = node;
      for (let i = (node.children?.length ?? 0) - 1; i >= 0; i--) stack.push({ node: node.children![i], depth: depth + 1 });
    }
    // Only immutable, source-bound trees may control mappings. Worker results
    // must pass the separate worker admission boundary before reaching layout.
    const tree = { root, version, definitions, nodeCount, length: text.length };
    const objects: object[] = [tree];
    while (objects.length) {
      const object = objects.pop()!;
      if (Object.isFrozen(object)) continue;
      Object.freeze(object);
      for (const value of Object.values(object)) if (value && typeof value === 'object') objects.push(value);
    }
    issued.set(tree, text);
    return ok(tree);
  } catch { return fail('RENDER_UNAVAILABLE'); }
}
