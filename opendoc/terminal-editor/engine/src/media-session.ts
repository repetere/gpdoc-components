import { createHash } from 'node:crypto';
import { embeddedPng } from './renderers.js';
import { matchingMarkdown, type Node, type ParsedMarkdown } from './markdown.js';
import type { SessionController } from './session-state.js';
import type { Capabilities, SessionFrame } from './session-view.js';
import type { MediaRequest, RenderScheduler } from './worker-client.js';
import { issueMediaView, type MediaView, type MediaPresentation, type FormulaRecord } from './media-view.js';
type Entry = { offset: number; key: string; result: MediaPresentation; size: number; width: number; height: number; background: string };
type CachedFormula = { request: MediaRequest; result: FormulaRecord[1]; size: number };
const start = (node: Node) => node.position.start.offset;
const end = (node: Node) => node.position.end.offset;
const identity = (request: MediaRequest) => createHash('sha256').update(request.kind).update(request.source ?? request.bytes ?? '').update(JSON.stringify([request.width, request.height, request.color, request.unicode, request.background])).digest('hex');
const imageUrl = (node: Node, tree: ParsedMarkdown) => node.type === 'image' ? node.url : node.type === 'imageReference' ? tree.definitions[node.identifier]?.url : undefined;
function* mediaNodes(node: Node, low: number, high: number): Generator<Node> {
  if (end(node) < low || start(node) > high) return;
  if (['image','imageReference','math','inlineMath'].includes(node.type) || node.type === 'code' && node.lang === 'mermaid') { yield node; return; }
  for (const child of node.children ?? []) { if (start(child) > high) break; yield* mediaNodes(child, low, high); }
}
// @spec CLI-TERMINAL-051, CLI-TERMINAL-052, CLI-TERMINAL-053, CLI-TERMINAL-055, CLI-TERMINAL-056, CLI-TERMINAL-058, CLI-TERMINAL-081, CLI-TERMINAL-085, CLI-TERMINAL-086, CLI-TERMINAL-089, CLI-TERMINAL-144
export class SessionMedia {
  #controller: SessionController;
  #scheduler: RenderScheduler;
  #notify: () => void;
  #capabilities: Capabilities;
  #generation = -1;
  #version = -1;
  #entries = new Map<number, Entry>();
  #approved = new Map<string, Uint8Array>();
  #bytes = 0;
  #epoch = 0;
  #closed = false;
  #revision = 0;
  #views = new Map<string, MediaView | undefined>();
  #viewTree: ParsedMarkdown | null = null;
  #formulas = new Map<string, CachedFormula>();
  #formulaBytes = 0;
  #limits: { tree: ParsedMarkdown; width: number; height: number; background: string; range: [number, number] } | null = null;
  constructor(controller: SessionController, scheduler: RenderScheduler, capabilities: Capabilities, notify: () => void) {
    this.#controller = controller; this.#scheduler = scheduler; this.#capabilities = capabilities; this.#notify = notify;
  }
  invalidate() {
    const state = this.#controller.snapshot;
    if (this.#generation === state.generation && this.#version === state.draft.version) return;
    if (this.#generation !== state.generation) this.clearFormulas();
    this.#generation = state.generation; this.#version = state.draft.version; this.#epoch++;
    this.#entries.clear(); this.#approved.clear(); this.#views.clear(); this.#limits = null; this.#bytes = 0; this.#revision++;
  }
  get revision() { return this.#revision; }
  clearFormulas() { this.#formulas.clear(); this.#formulaBytes = 0; this.#views.clear(); this.#limits = null; this.#revision++; }
  presentation(width: number, height: number, tree: ParsedMarkdown | null, background: string): MediaView | undefined {
    this.invalidate();
    if (this.#viewTree !== tree) { this.#views.clear(); this.#viewTree = tree; }
    const key = `${width}:${height}:${background}`;
    if (!this.#views.has(key)) {
      const state = this.#controller.snapshot;
      const records: [number, MediaPresentation][] = matchingMarkdown(tree, state.draft.text, state.draft.version)
        ? [...this.#entries].filter(([,entry]) => entry.width === width && entry.height === height && entry.background === background).map(([offset, entry]) => [offset, entry.result]) : [];
      const formulas: FormulaRecord[] = [...this.#formulas.values()].filter(({ request }) => request.width === width && request.height === height && request.background === background
        && request.color === this.#capabilities.color && request.unicode === this.#capabilities.unicode).map(({ request, result }) => [request.source!, result]);
      if (this.#views.size >= 2) this.#views.delete(this.#views.keys().next().value!);
      const coverage = this.#limits, limits = coverage?.tree === tree && coverage?.width === width && coverage?.height === height && coverage?.background === background ? coverage.range : undefined;
      this.#views.set(key, issueMediaView(tree, state.draft.text, state.draft.version, width, height, records, formulas, limits));
    }
    return this.#views.get(key);
  }
  #changed() { this.#views.clear(); this.#revision++; this.#notify(); }
  sync(tree: ParsedMarkdown | null, frame: SessionFrame, background: string) {
    this.invalidate();
    const state = this.#controller.snapshot;
    if (this.#closed || state.prompt || frame.small || !matchingMarkdown(tree, state.draft.text, state.draft.version)) return;
    const pane = frame.panes.find((pane) => pane.mode === 'preview') ?? frame.panes.find((pane) => pane.mode === 'edit');
    if (!pane) return;
    let low = Infinity, high = -1;
    for (const row of pane.viewport.rows) for (const cell of row) { low = Math.min(low, cell.source.start); high = Math.max(high, cell.source.end); }
    const visible = [...mediaNodes(tree.root, low, high)];
    const previous = this.#limits;
    const limits = visible.length > 16 ? { tree, width: pane.contentWidth, height: pane.height, background, range: [start(visible[16]), end(visible.at(-1)!)] as [number, number] } : null;
    if (previous?.tree !== limits?.tree || previous?.width !== limits?.width || previous?.height !== limits?.height || previous?.background !== limits?.background
      || previous?.range[0] !== limits?.range[0] || previous?.range[1] !== limits?.range[1]) { this.#limits = limits; this.#changed(); }
    const offsets = new Set(visible.map(start));
    for (const [offset, entry] of this.#entries) if (!offsets.has(offset)) { this.#bytes -= entry.size; this.#entries.delete(offset); this.#views.clear(); this.#revision++; }
    for (const node of visible.slice(0, 16)) this.#request(node, tree, pane.contentWidth, pane.height, background);
  }
  #request(node: Node, tree: ParsedMarkdown, width: number, height: number, background: string) {
    const url = imageUrl(node, tree), image = ['image','imageReference'].includes(node.type), offset = start(node);
    let request: MediaRequest | null = null, reason: 'permission' | 'unsupported' | 'limits' = 'unsupported';
    if (image && this.#capabilities.color && this.#capabilities.unicode && typeof url === 'string') {
      const local = this.#approved.get(url), embedded = url.startsWith('data:') ? embeddedPng(url) : null;
      const bytes = local ?? (embedded?.ok ? embedded.value : null);
      if (bytes) request = { kind: 'png', bytes, width, height, ...this.#capabilities, background };
      else reason = /^(?:\.\/)?[^:/\\]+(?:\/[^:/\\]+)*\.png$/i.test(url) ? 'permission' : url.startsWith('data:image/png;') ? 'limits' : 'unsupported';
    } else if (!image && (node.type === 'code' || this.#capabilities.unicode)) {
      request = { kind: node.type === 'code' ? 'diagram' : 'formula', source: node.value, width, height, ...this.#capabilities, background };
    }
    const key = request ? identity(request) : `${width}:${height}:${background}:${reason}`;
    const previous = this.#entries.get(offset); if (previous?.key === key) return;
    if (previous) this.#bytes -= previous.size;
    else if (this.#entries.size >= 16) {
      const oldest = this.#entries.keys().next().value!, entry = this.#entries.get(oldest)!;
      this.#bytes -= entry.size; this.#entries.delete(oldest);
    }
    const cached = request?.kind === 'formula' ? this.#formulas.get(key) : undefined;
    const size = cached ? cached.result.text.length * 2 : 0;
    const reuse = cached && this.#bytes + this.#formulaBytes + size <= 4 * 1048576;
    this.#entries.set(offset, { offset, key, width, height, background, size: reuse ? size : 0, result: reuse ? cached.result : Object.freeze({ kind: 'fallback', reason: cached ? 'limits' : request ? 'updating' : reason }) });
    if (reuse) this.#bytes += size;
    if (request && !cached) {
      const queued = this.#scheduler.queueMedia(request, this.#generation, this.#version);
      if (!queued.ok) this.#entries.get(offset)!.result = Object.freeze({ kind: 'fallback', reason: 'limits' });
    }
    this.#changed();
  }
  result = (event: any) => {
    if (this.#closed || event.kind !== 'media' || event.generation !== this.#generation || event.version !== this.#version || !event.media) return;
    let key: string; try { key = identity(event.media); } catch { return; }
    for (const entry of this.#entries.values()) {
      if (entry.key !== key) continue;
      this.#bytes -= entry.size; entry.size = 0;
      let result: MediaPresentation = { kind: 'fallback', reason: 'limits' }, size = 0;
      if (event.result?.ok === true) {
        if (event.media.kind === 'png') { result = { kind: 'png', rows: event.result.value }; size = result.rows.reduce((sum, row) => sum + row.length * 128, 0); }
        else { result = { kind: event.media.kind, text: event.media.kind === 'formula' ? event.result.value.text : event.result.value.lines.join('\n') }; size = (result as { text: string }).text.length * 2; }
      }
      if (this.#bytes + this.#formulaBytes + size > 4 * 1048576) { result = { kind: 'fallback', reason: 'limits' }; size = 0; }
      if (result.kind === 'png') { for (const row of result.rows) { for (const cell of row) Object.freeze(cell); Object.freeze(row); } Object.freeze(result.rows); }
      entry.result = Object.freeze(result); entry.size = size; this.#bytes += size;
      if (result.kind === 'formula' && event.media.kind === 'formula') this.#remember(key, event.media, Object.freeze({ kind: 'formula', text: result.text }));
    }
    this.#changed();
  };
  #remember(key: string, request: MediaRequest, result: FormulaRecord[1]) {
    const size = ((request.source?.length ?? 0) + result.text.length) * 2 + 256;
    if (size > 128 * 1024) return;
    const previous = this.#formulas.get(key);
    if (previous) { this.#formulaBytes -= previous.size; this.#formulas.delete(key); }
    while (this.#formulas.size && (this.#formulas.size >= 16 || this.#formulaBytes + size > 128 * 1024 || this.#bytes + this.#formulaBytes + size > 4 * 1048576)) {
      const oldest = this.#formulas.keys().next().value!;
      this.#formulaBytes -= this.#formulas.get(oldest)!.size; this.#formulas.delete(oldest);
    }
    if (this.#bytes + this.#formulaBytes + size <= 4 * 1048576) { this.#formulas.set(key, { request: Object.freeze({ ...request }), result, size }); this.#formulaBytes += size; }
  }
  async inspect(tree: ParsedMarkdown | null, frame: SessionFrame | null, background: string) {
    this.invalidate();
    const state = this.#controller.snapshot;
    if (this.#closed || !matchingMarkdown(tree, state.draft.text, state.draft.version)) { this.#controller.mediaStatus('missing'); return; }
    const node = [...mediaNodes(tree.root, state.draft.head, state.draft.head)].find((node) => ['image','imageReference'].includes(node.type));
    const reference = node ? imageUrl(node, tree) : null, pane = frame?.panes.find((pane) => pane.mode === 'preview') ?? frame?.panes[0];
    if (!node || typeof reference !== 'string' || !pane) { this.#controller.mediaStatus('missing'); return; }
    if (!this.#capabilities.color || !this.#capabilities.unicode) { this.#controller.mediaStatus('denied'); return; }
    if (reference.startsWith('data:')) { this.#request(node, tree, pane.contentWidth, pane.height, background); return; }
    const epoch = ++this.#epoch;
    const loaded = await this.#controller.loadImage(reference);
    if (this.#closed || epoch !== this.#epoch || this.#controller.snapshot.generation !== state.generation || this.#controller.snapshot.draft.version !== state.draft.version) return;
    if (!loaded.ok) { this.#controller.mediaStatus('denied'); return; }
    while (this.#approved.size >= 4) this.#approved.delete(this.#approved.keys().next().value!);
    this.#approved.set(reference, loaded.value); this.#controller.mediaStatus('loading');
    this.#request(node, tree, pane.contentWidth, pane.height, background);
  }
  close() { this.#closed = true; this.#epoch++; this.#entries.clear(); this.#approved.clear(); this.clearFormulas(); this.#viewTree = null; this.#bytes = 0; }
}
