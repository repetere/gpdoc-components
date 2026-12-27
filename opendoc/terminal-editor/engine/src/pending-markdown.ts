import { matchingMarkdown, type Node, type ParsedMarkdown } from './markdown.js';
import { validUnicode } from './errors.js';

const issued = new WeakMap<ParsedMarkdown, string>();
// @spec CLI-TERMINAL-081, CLI-TERMINAL-085
export function matchingPendingMarkdown(tree: ParsedMarkdown | null, text: string, version: number): tree is ParsedMarkdown {
  return !!tree && issued.get(tree) === text && tree.version === version;
}
function difference(before: string, text: string) {
  let start = 0, end = before.length, nextEnd = text.length;
  while (start < end && start < nextEnd && before[start] === text[start]) start++;
  while (end > start && nextEnd > start && before[end - 1] === text[nextEnd - 1]) { end--; nextEnd--; }
  return { start, end, nextEnd, delta: text.length - before.length };
}
// @spec CLI-TERMINAL-028, CLI-TERMINAL-074, CLI-TERMINAL-085
export function rebaseSourceOffset(before: string, text: string, offset: number): number {
  const change = difference(before, text);
  return Math.max(0, Math.min(text.length, offset <= change.start ? offset : offset >= change.end ? offset + change.delta : change.start));
}
// Presentation only. Never admit these nodes as Markdown or media authority.
// @spec CLI-TERMINAL-028, CLI-TERMINAL-075, CLI-TERMINAL-081, CLI-TERMINAL-083, CLI-TERMINAL-084, CLI-TERMINAL-085
export function projectPendingMarkdown(tree: ParsedMarkdown | null, before: string, text: string, version: number): ParsedMarkdown | null {
  if (!tree || !matchingMarkdown(tree, before, tree.version) || !Number.isSafeInteger(version) || version <= tree.version
    || !validUnicode(text) || text.length > 1048576 || Buffer.byteLength(text) > 1048576) return null;
  if (before === text) { const pending = Object.freeze({ ...tree, version }); issued.set(pending, text); return pending; }
  const change = difference(before, text), nodes = tree.root.children ?? [];
  let start = change.start, end = change.end;
  for (const node of nodes) {
    const a = node.position.start.offset, b = node.position.end.offset;
    if (b >= change.start && a <= change.end) { start = Math.min(start, a); end = Math.max(end, b); }
  }
  let count = 1;
  const position = (start: number, end: number) => Object.freeze({ start: Object.freeze({ offset: start }), end: Object.freeze({ offset: end }) });
  const copy = (node: Node, delta: number, depth = 1): Node => {
    if (++count > 50000 || depth > 128) throw new Error('projection limit');
    if (delta === 0) { for (const child of node.children ?? []) copy(child, 0, depth + 1); return node; }
    const children = node.children?.map(child => copy(child, delta, depth + 1));
    if (children) Object.freeze(children);
    return Object.freeze({ ...node, position: position(node.position.start.offset + delta, node.position.end.offset + delta), ...(children ? { children } : {}) });
  };
  try {
    const children: Node[] = [];
    for (const node of nodes) if (node.position.end.offset < start) children.push(copy(node, 0));
    if (end + change.delta > start) { children.push(Object.freeze({ type: 'pendingSource', position: position(start, end + change.delta) })); count++; }
    for (const node of nodes) if (node.position.start.offset > end) children.push(copy(node, change.delta));
    if (count > 50000) return null;
    const root = Object.freeze({ type: 'root', position: position(0, text.length), children: Object.freeze(children) }) as Node;
    const definitions: Record<string, Node> = Object.create(null), stack = [...children].reverse();
    while (stack.length) {
      const node = stack.pop()!;
      if (node.type === 'definition' && !Object.hasOwn(definitions, node.identifier)) definitions[node.identifier] = node;
      for (let i = (node.children?.length ?? 0) - 1; i >= 0; i--) stack.push(node.children![i]);
    }
    const pending = Object.freeze({ root, version, length: text.length, nodeCount: count, definitions: Object.freeze(definitions) });
    issued.set(pending, text); return pending;
  } catch { return null; }
}
