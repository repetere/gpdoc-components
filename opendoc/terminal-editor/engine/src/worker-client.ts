import { EventEmitter } from 'node:events';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import { fail, ok, validUnicode, type Result } from './errors.js';
import { admitWorkerMarkdown, type ParsedMarkdown } from './markdown.js';
export type ParseRequest = { text: string; version: number; generation: number };
export type MediaRequest = { kind: 'formula' | 'diagram' | 'png'; source?: string; bytes?: Uint8Array; width: number; height: number; color?: boolean; unicode?: boolean; background?: string };
type Job = ParseRequest & { id: string; kind: 'parse' | 'media'; media?: MediaRequest };
type WorkerLike = Pick<Worker, 'on' | 'off' | 'postMessage' | 'terminate'> & Partial<Pick<Worker, 'unref'>>;
type Timers = { setTimeout: (callback: () => void, wait: number) => any; clearTimeout: (timer: any) => void };
type Options = { workerFactory?: (url: URL, options: WorkerOptions) => WorkerLike; timers?: Timers };
type RenderState = 'idle' | 'updating' | 'ready' | 'fallback' | 'closed';
const validRevision = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
function mediaRequest(input: MediaRequest): MediaRequest | null {
  if (!input || !['formula', 'diagram', 'png'].includes(input.kind) || !Number.isInteger(input.width) || input.width < 1 || input.width > 240 || !Number.isInteger(input.height) || input.height < 1 || input.height > 117) return null;
  if (input.kind !== 'png' && (!validUnicode(input.source) || Buffer.byteLength(input.source) > 8192)) return null;
  if (input.kind === 'png' && (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength > 1048576)) return null;
  if ((input.color !== undefined && typeof input.color !== 'boolean') || (input.unicode !== undefined && typeof input.unicode !== 'boolean') || (input.background !== undefined && (typeof input.background !== 'string' || !/^#[\da-f]{6}$/i.test(input.background)))) return null;
  return { kind: input.kind, source: input.kind === 'png' ? undefined : input.source, bytes: input.kind === 'png' ? new Uint8Array(input.bytes!) : undefined, width: input.width, height: input.height, color: input.color, unicode: input.unicode, background: input.background };
}
function mediaResult(raw: any, request: MediaRequest): Result<any> {
  if (!raw || raw.ok !== true) return fail('RENDER_UNAVAILABLE');
  const value = raw.value;
  if (request.kind === 'formula') return validUnicode(value?.text) && value.text.length <= 65536 ? ok({ text: value.text }) : fail('RENDER_UNAVAILABLE');
  if (request.kind === 'diagram') {
    if (!value || !Array.isArray(value.lines) || value.lines.length > 8192 || !Array.isArray(value.nodes) || value.nodes.length > 32 || !Array.isArray(value.edges) || value.edges.length > 64 || !['TD', 'LR'].includes(value.direction)) return fail('RENDER_UNAVAILABLE');
    let size = 0;
    if (value.lines.some((line: unknown) => !validUnicode(line) || (size += (line as string).length) > 65536)
      || value.nodes.some((id: unknown) => typeof id !== 'string' || !/^[A-Za-z0-9_]{1,8192}$/.test(id))
      || value.edges.some((edge: any) => !edge || !value.nodes.includes(edge.from) || !value.nodes.includes(edge.to))) return fail('RENDER_UNAVAILABLE');
    return ok({ lines: [...value.lines], nodes: [...value.nodes], edges: value.edges.map((edge: any) => ({ from: edge.from, to: edge.to })), direction: value.direction });
  }
  if (!Array.isArray(value) || !value.length || value.length > request.height || value.some((row: any) => !Array.isArray(row) || !row.length || row.length !== value[0].length || row.length > request.width || row.some((cell: any) => !cell || cell.text !== '▀' || typeof cell.foreground !== 'string' || typeof cell.background !== 'string' || !/^#[\da-f]{6}$/i.test(cell.foreground) || !/^#[\da-f]{6}$/i.test(cell.background)))) return fail('RENDER_UNAVAILABLE');
  return ok(value.map((row: any[]) => row.map((cell) => ({ text: '▀', foreground: cell.foreground, background: cell.background }))));
}

// @spec CLI-TERMINAL-081, CLI-TERMINAL-082, CLI-TERMINAL-085, CLI-TERMINAL-086, CLI-TERMINAL-121, CLI-TERMINAL-122
export class RenderScheduler extends EventEmitter {
  #factory: NonNullable<Options['workerFactory']>;
  #timers: Timers;
  #worker: WorkerLike | null = null;
  #stopping: Promise<void> | null = null;
  #retiring = false;
  #terminationFailed = false;
  #pending: Job | null = null;
  #parse: ParseRequest | null = null;
  #media: { request: MediaRequest; generation: number; version: number }[] = [];
  #latest: ParseRequest | null = null;
  #tree: ParsedMarkdown | null = null;
  #state: RenderState = 'idle';
  #coalesce: any = null;
  #deadline: any = null;
  #due = false;
  #closed = false;
  #sequence = 0;
  #created = 0;
  constructor(options: Options = {}) {
    super(); this.#factory = options.workerFactory ?? ((url, settings) => new Worker(url, settings));
    this.#timers = options.timers ?? { setTimeout, clearTimeout };
  }
  get tree() { return this.#tree; }
  get snapshot() { return Object.freeze({ state: this.#state, version: this.#latest?.version ?? null, generation: this.#latest?.generation ?? null, runningKind: this.#pending?.kind ?? null, queuedParse: !!this.#parse, queuedMedia: this.#media.length, workersCreated: this.#created }); }
  #status(state: RenderState) { this.#state = state; this.emit('status', this.snapshot); }
  queueParse(request: ParseRequest): Result<void> {
    if (this.#closed || !request || !validUnicode(request.text) || Buffer.byteLength(request.text) > 1048576 || !validRevision(request.version) || !validRevision(request.generation)) return fail('USAGE');
    const previous = this.#latest;
    if (previous) {
      if (request.generation < previous.generation || (request.generation === previous.generation && request.version < previous.version)) return fail('USAGE');
      if (request.generation === previous.generation && request.version === previous.version) return request.text === previous.text ? ok(undefined) : fail('USAGE');
    }
    this.#latest = Object.freeze({ text: request.text, version: request.version, generation: request.generation });
    if (this.#terminationFailed) {
      const captured = this.#latest;
      this.#tree = null; this.#status('fallback');
      if (!this.#closed && this.#latest === captured) this.emit('result', { kind: 'parse', generation: captured.generation, version: captured.version, result: fail('RENDER_UNAVAILABLE') });
      return ok(undefined);
    }
    const queued = this.#latest;
    this.#parse = queued; this.#tree = null; this.#media = []; this.#due = false;
    if (this.#coalesce !== null) this.#timers.clearTimeout(this.#coalesce);
    this.#coalesce = previous ? this.#timers.setTimeout(() => { this.#coalesce = null; this.#due = true; this.#pump(); }, 30) : null;
    this.#status('updating');
    // Keep the first request not-due throughout synchronous notification:
    // listeners may queue media, supersede the source, or close the session.
    if (!previous && !this.#closed && this.#latest === queued && this.#parse === queued) {
      this.#due = true; this.#pump();
    }
    return ok(undefined);
  }
  queueMedia(request: MediaRequest, generation: number, version: number): Result<void> {
    if (this.#closed || !this.#latest || generation !== this.#latest.generation || version !== this.#latest.version || this.#state === 'fallback') return fail('RENDER_UNAVAILABLE');
    let bounded: MediaRequest | null;
    try { bounded = mediaRequest(request); } catch { return fail('USAGE'); }
    if (!bounded) return fail('USAGE');
    if (this.#media.length >= 16) return fail('RENDER_LIMIT');
    this.#media.push({ request: bounded, generation, version }); this.#pump(); return ok(undefined);
  }
  #matches(job: Job) { return this.#latest?.version === job.version && this.#latest?.generation === job.generation && !this.#closed; }
  #pump() {
    if (this.#closed || this.#pending || this.#stopping || this.#retiring || this.#terminationFailed) return;
    let job: Job;
    if (this.#parse) {
      if (!this.#due) return;
      job = { ...this.#parse, id: String(++this.#sequence), kind: 'parse' }; this.#parse = null; this.#due = false;
    } else {
      if (this.#state !== 'ready') return;
      const next = this.#media.shift(); if (!next) return;
      job = { text: '', generation: next.generation, version: next.version, id: String(++this.#sequence), kind: 'media', media: next.request };
    }
    this.#pending = job;
    try {
      if (!this.#worker) {
        this.#worker = this.#factory(new URL('./worker.js', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 }, execArgv: [], env: {} }); this.#created++;
        this.#worker.on('message', this.#message); this.#worker.on('error', this.#error); this.#worker.on('exit', this.#exit);
      }
      this.#deadline = this.#timers.setTimeout(this.#retire, job.kind === 'parse' ? 2000 : 250);
      this.#worker.postMessage(job);
    } catch { this.#retire(); }
  }
  #failure() {
    const job = this.#pending; if (!job) return;
    this.#timers.clearTimeout(this.#deadline); this.#deadline = null; this.#pending = null;
    if (this.#matches(job)) {
      if (job.kind === 'parse') { this.#tree = null; this.#media = []; this.#status('fallback'); }
      if (this.#matches(job)) this.emit('result', { kind: job.kind, version: job.version, generation: job.generation, media: job.media, result: fail('RENDER_UNAVAILABLE') });
    }
  }
  #message = (message: any) => {
    const job = this.#pending;
    if (this.#closed || !job || !message || message.id !== job.id || message.generation !== job.generation || message.version !== job.version) return;
    this.#timers.clearTimeout(this.#deadline); this.#deadline = null; this.#pending = null;
    if (this.#matches(job)) {
      let result: Result<any>;
      try {
        result = job.kind === 'parse'
          ? message.result?.ok === true ? admitWorkerMarkdown(message.result.value, job.text, job.version) : fail(message.result?.error?.code === 'RENDER_LIMIT' ? 'RENDER_LIMIT' : 'RENDER_UNAVAILABLE')
          : mediaResult(message.result, job.media!);
      } catch { result = fail('RENDER_UNAVAILABLE'); }
      if (job.kind === 'parse') { this.#tree = result.ok ? result.value : null; if (!result.ok) this.#media = []; this.#status(result.ok ? 'ready' : 'fallback'); }
      if (this.#matches(job)) this.emit('result', { kind: job.kind, version: job.version, generation: job.generation, media: job.media, result });
    }
    this.#pump();
  };
  #retire = () => { this.#retiring = true; this.#failure(); void this.#stop(); };
  #error = () => { this.#retire(); };
  #exit = () => { this.#retire(); };
  #stop(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    const worker = this.#worker; this.#worker = null;
    if (!worker) { this.#retiring = false; this.#pump(); return Promise.resolve(); }
    worker.off('message', this.#message); worker.off('error', this.#error); worker.off('exit', this.#exit);
    this.#stopping = (async () => {
      let exited = false;
      const onExit = () => { exited = true; worker.off('error', ignoreError); worker.off('exit', onExit); };
      const ignoreError = () => {};
      worker.on('exit', onExit); worker.on('error', ignoreError);
      try { await worker.terminate(); worker.off('exit', onExit); worker.off('error', ignoreError); }
      catch {
        if (!exited) {
          // A failed stop does not establish that the thread is gone. Never
          // create a replacement in this scheduler. Source editing may continue
          // with fixed fallback; unref permits best-effort application shutdown.
          this.#terminationFailed = true; this.#parse = null; this.#media = []; this.#tree = null;
          try { worker.unref?.(); } catch { /* No raw worker error crosses this boundary. */ }
          const captured = this.#latest;
          if (!this.#closed && captured) {
            this.#status('fallback');
            if (!this.#closed && this.#latest === captured) this.emit('result', { kind: 'parse', generation: captured.generation, version: captured.version, result: fail('RENDER_UNAVAILABLE') });
          }
        }
      }
    })().then(() => { this.#stopping = null; this.#retiring = false; this.#pump(); });
    return this.#stopping;
  }
  async close(): Promise<void> {
    if (!this.#closed) {
      this.#closed = true; this.#state = 'closed'; this.#parse = null; this.#pending = null; this.#media = []; this.#tree = null; this.#latest = null;
      if (this.#coalesce !== null) this.#timers.clearTimeout(this.#coalesce);
      if (this.#deadline !== null) this.#timers.clearTimeout(this.#deadline);
    }
    await this.#stop();
  }
}
