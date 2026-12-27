import { fail, ok, validUnicode, type Result } from './errors.js';
import { InputDecoder, type InputBatch, type InputNotice } from './input.js';
import { ScreenWriter } from './screen.js';
import { RenderScheduler } from './worker-client.js';
import { createSessionController, type SessionController, type SessionOptions } from './session-state.js';
import { buildSessionFrame, terminalDimensions, type Capabilities, type SessionFrame } from './session-view.js';
import { lineAt, boundaryIndex, offsetAt } from './unicode.js';
import { type Command } from './commands.js';
import { layoutViewport, seekViewportSource, type Cell } from './layout.js';
import { SessionMedia } from './media-session.js';
import { projectTheme } from './theme.js';
import { matchingMarkdown, type ParsedMarkdown } from './markdown.js';
import { matchingPendingMarkdown, projectPendingMarkdown, rebaseSourceOffset } from './pending-markdown.js';
type Emitter = { on: (event: string, listener: (...args: any[]) => void) => any; off: (event: string, listener: (...args: any[]) => void) => any };
type Input = Emitter & { isTTY?: boolean; isRaw?: boolean; readableFlowing?: boolean | null; setRawMode: (enabled: boolean) => any; resume: () => any; pause: () => any };
type Output = Emitter & { isTTY?: boolean; columns?: number; rows?: number; destroyed?: boolean; write: (text: string, callback?: (error?: Error | null) => void) => boolean };
type RuntimeHooks = { signals?: Emitter; platform?: string; suspend?: () => void; now?: () => number; onReady?: (session: SessionController) => void; onFrame?: (frame: SessionFrame) => void; schedulerFactory?: () => RenderScheduler };
type Collaboration = { snapshot: { status: string; role: string | null; self?: { userName: string; userEmail?: string | null } | null; users: readonly any[]; text: string; acknowledgedText?: string | null; reviewRevision?: number }; connect: () => Promise<boolean>; subscribe: (listener: (snapshot: any) => void) => () => void; onReview: (listener: (event: any) => void) => () => void; replaceSource: (text: string) => boolean; publishSelection: (anchor: number, head: number) => boolean; publishReview: (type: string, data: Record<string, any>) => boolean; close: () => void };
export type TerminalOptions = SessionOptions & { input: Input; output: Output; capabilities: Capabilities; basename?: string; displayName?: string; runtime?: RuntimeHooks; collaboration?: Collaboration };
type Exit = { exitCode: number };
const isEmitter = (value: any): value is Emitter => value && typeof value.on === 'function' && typeof value.off === 'function';

// @spec CLI-TERMINAL-059, CLI-TERMINAL-060, CLI-TERMINAL-061, CLI-TERMINAL-062, CLI-TERMINAL-063, CLI-TERMINAL-064, CLI-TERMINAL-065, CLI-TERMINAL-067, CLI-TERMINAL-073, CLI-TERMINAL-074, CLI-TERMINAL-085, CLI-TERMINAL-124, CLI-TERMINAL-127, CLI-TERMINAL-129, CLI-TERMINAL-157, CLI-TERMINAL-158, CLI-TERMINAL-159, CLI-TERMINAL-161, CLI-TERMINAL-162
export async function runTerminalEditor(options: TerminalOptions): Promise<Result<Exit>> {
  try {
    if (!options || !isEmitter(options.input) || !isEmitter(options.output) || options.input.isTTY !== true || options.output.isTTY !== true
      || typeof options.input.setRawMode !== 'function' || typeof options.input.resume !== 'function' || typeof options.input.pause !== 'function' || typeof options.output.write !== 'function') return fail('TTY_REQUIRED');
    if (!options.capabilities || typeof options.capabilities.color !== 'boolean' || typeof options.capabilities.unicode !== 'boolean' || ![4, 8, 24].includes(options.capabilities.colorDepth)) return fail('USAGE');
    if (options.displayName !== undefined && (!validUnicode(options.displayName) || options.displayName.length > 40)) return fail('USAGE');
    if (options.basename !== undefined && (!validUnicode(options.basename) || Buffer.byteLength(options.basename) > 1024)) return fail('USAGE');
    if (options.runtime && (typeof options.runtime !== 'object' || (options.runtime.signals !== undefined && !isEmitter(options.runtime.signals))
      || ['suspend', 'now', 'onReady', 'onFrame', 'schedulerFactory'].some((name) => (options.runtime as any)[name] !== undefined && typeof (options.runtime as any)[name] !== 'function'))) return fail('USAGE');
    if (options.collaboration && (!options.collaboration.snapshot || ['connect', 'subscribe', 'onReview', 'replaceSource', 'publishSelection', 'publishReview', 'close'].some((name) => typeof (options.collaboration as any)[name] !== 'function'))) return fail('USAGE');
    let session: TerminalSession;
    const created = createSessionController({ ...options, navigate: (command) => session.navigate(command) }); if (!created.ok) return created;
    session = new TerminalSession({ ...options, capabilities: Object.freeze({ ...options.capabilities }), runtime: options.runtime ? Object.freeze({ ...options.runtime }) : undefined }, created.value);
    return await session.run();
  } catch { return fail('RUNTIME_FAILED'); }
}
class TerminalSession {
  #options: TerminalOptions;
  #controller: SessionController;
  #writer: ScreenWriter;
  #scheduler: RenderScheduler;
  #media: SessionMedia;
  #decoder = new InputDecoder();
  #signals: Emitter;
  #owned: { emitter: Emitter; event: string; listener: (...args: any[]) => void }[] = [];
  #raw: boolean;
  #flowing: boolean;
  #ending = false;
  #suspended = false;
  #suspensionGeneration = 0;
  #interrupts = 0;
  #resolve!: (result: Result<Exit>) => void;
  #inputTimer: ReturnType<typeof setTimeout> | null = null;
  #renderTask: ReturnType<typeof setImmediate> | null = null;
  #topSource = 0;
  #rowOffset = 0;
  #reading: { row: number; source: number; head: number; column: number } | null = null;
  #lastFrame: SessionFrame | null = null;
  #lastFrameDraft: SessionController['snapshot']['draft'] | null = null;
  #lastFrameTree: RenderScheduler['tree'] = null;
  #baseline: { tree: ParsedMarkdown; text: string; generation: number } | null = null;
  #pendingTree: ParsedMarkdown | null = null;
  #pendingVersion = -1;
  #lastFrameMediaRevision = -1;
  #lastDraft: SessionController['snapshot']['draft'] | null = null;
  #lastGeneration = 0;
  #notice: InputNotice | null = null;
  #collaborationDisposers: (() => void)[] = [];
  #publishedText = '';
  #publishedSelection = '';
  #publishedReview = '';
  #reviewAcknowledgement = 0;
  #applyingRemoteReview = false;
  constructor(options: TerminalOptions, controller: SessionController) {
    this.#options = options; this.#controller = controller; this.#signals = options.runtime?.signals ?? process;
    this.#raw = options.input.isRaw === true; this.#flowing = options.input.readableFlowing === true;
    this.#scheduler = options.runtime?.schedulerFactory?.() ?? new RenderScheduler();
    this.#media = new SessionMedia(controller, this.#scheduler, options.capabilities, this.#requestRender);
    this.#writer = new ScreenWriter(options.output);
    if (options.collaboration) controller.updateCollaboration({ status: 'connecting', role: null, self: options.collaboration.snapshot.self, users: [] });
    this.#publishedText = controller.snapshot.draft.text;
    this.#publishedSelection = `${controller.snapshot.draft.anchor}:${controller.snapshot.draft.head}`;
    this.#publishedReview = JSON.stringify(controller.snapshot.review);
  }
  run(): Promise<Result<Exit>> {
    return new Promise((resolve) => {
      this.#resolve = resolve;
      try {
        this.#listen(this.#controller, 'close', ({ exitCode }) => { void this.#finish(ok({ exitCode })); });
        this.#listen(this.#controller, 'change', this.#changed);
        this.#listen(this.#controller, 'image', () => { void this.#media.inspect(this.#scheduler.tree, this.#lastFrame, this.#background()).catch(() => this.#controller.mediaStatus('denied')); });
        this.#listen(this.#writer, 'failure', () => { void this.#finish(fail('TTY_LOST')); });
        this.#listen(this.#writer, 'flushed', (frame) => { const current = this.#lastFrame; if (current && current.frame === frame) this.#options.runtime?.onFrame?.(current); });
        this.#listen(this.#scheduler, 'status', this.#schedulerChanged);
        this.#listen(this.#scheduler, 'result', this.#requestRender);
        this.#listen(this.#scheduler, 'result', this.#media.result);
        this.#listen(this.#options.input, 'data', this.#data);
        for (const event of ['error', 'end', 'close']) this.#listen(this.#options.input, event, this.#lost);
        this.#listen(this.#options.output, 'resize', this.#resize);
        this.#listen(this.#options.output, 'close', this.#lost);
        this.#listen(this.#signals, 'SIGINT', this.#interrupt);
        this.#listen(this.#signals, 'SIGTERM', () => { void this.#finish(ok({ exitCode: 143 })); });
        this.#listen(this.#signals, 'SIGHUP', () => { void this.#finish(ok({ exitCode: 129 })); });
        if ((this.#options.runtime?.platform ?? process.platform) !== 'win32') { this.#listen(this.#signals, 'SIGTSTP', this.#suspend); this.#listen(this.#signals, 'SIGCONT', this.#resume); }
        this.#options.input.setRawMode(true);
        if (this.#ending) return;
        const entered = this.#writer.enter(); if (!entered.ok) { void this.#finish(entered); return; }
        if (this.#ending) return;
        this.#options.input.resume();
        if (this.#ending) return;
        if (this.#options.collaboration) {
          const adopt = (state: any) => {
            if (this.#ending) return;
            this.#controller.updateCollaboration({ status: state.status, role: state.role, self: state.self, users: state.users });
            if (typeof state.text === 'string' && state.text !== this.#controller.snapshot.draft.text) { this.#publishedText = state.text; this.#controller.applyRemoteText(state.text); }
            if (typeof state.acknowledgedText === 'string' && state.acknowledgedText === this.#controller.snapshot.draft.text) this.#controller.confirmCollaborativeState(state.acknowledgedText, false);
            if (Number.isSafeInteger(state.reviewRevision) && state.reviewRevision > this.#reviewAcknowledgement) { this.#reviewAcknowledgement = state.reviewRevision; this.#controller.confirmCollaborativeState(this.#controller.snapshot.draft.text, true); }
          };
          this.#collaborationDisposers.push(this.#options.collaboration.subscribe(adopt), this.#options.collaboration.onReview((event) => {
            this.#applyingRemoteReview = true;
            try { this.#controller.applyRemoteReview(event); this.#publishedReview = JSON.stringify(this.#controller.snapshot.review); }
            finally { this.#applyingRemoteReview = false; }
          }));
          adopt(this.#options.collaboration.snapshot); void this.#options.collaboration.connect();
        }
        this.#resize(); this.#changed();
        if (!this.#ending) this.#options.runtime?.onReady?.(this.#controller);
      } catch { void this.#finish(fail('RUNTIME_FAILED')); }
    });
  }
  #listen(emitter: Emitter, event: string, listener: (...args: any[]) => void) { this.#owned.push({ emitter, event, listener }); emitter.on(event, listener); }
  #now() { return this.#options.runtime?.now?.() ?? performance.now(); }
  #lost = () => { void this.#finish(fail('TTY_LOST')); };
  #changed = () => {
    if (this.#ending) return;
    try {
      const state = this.#controller.snapshot;
      if (this.#options.collaboration) {
        if (state.draft.text !== this.#publishedText) {
          this.#publishedText = state.draft.text; this.#options.collaboration.replaceSource(state.draft.text);
        }
        const selection = `${state.draft.anchor}:${state.draft.head}`;
        if (selection !== this.#publishedSelection) { this.#publishedSelection = selection; this.#options.collaboration.publishSelection(state.draft.anchor, state.draft.head); }
        const review = JSON.stringify(state.review);
        if (!this.#applyingRemoteReview && review !== this.#publishedReview) {
          const previous = this.#publishedReview; this.#publishedReview = review;
          const before = previous ? JSON.parse(previous) : {};
          if (JSON.stringify(before.comments) !== JSON.stringify(state.review.comments)) this.#publishCommentChanges(before.comments, state.review.comments);
          if (JSON.stringify(before.suggestions) !== JSON.stringify(state.review.suggestions)) this.#options.collaboration.publishReview('suggestion_update', { items: state.review.suggestions?.items ?? {} });
        }
      }
      this.#media.invalidate();
      if (state.generation !== this.#lastGeneration) { this.#baseline = null; this.#pendingTree = null; this.#lastDraft = null; this.#topSource = 0; this.#rowOffset = 0; this.#reading = null; this.#lastFrame = null; this.#notice = null; this.#lastGeneration = state.generation; }
      if (this.#lastDraft) this.#captureBaseline(this.#lastDraft.text, this.#lastDraft.version, state.generation);
      if (this.#lastDraft && (state.draft.version !== this.#lastDraft.version || state.draft.presentation !== this.#lastDraft.presentation || state.draft.focus !== this.#lastDraft.focus)) {
        const before = this.#lastFrame?.state.draft.text ?? this.#lastDraft.text;
        this.#topSource = rebaseSourceOffset(before, state.draft.text, this.#visibleSource()); this.#rowOffset = 0; this.#reading = null;
      }
      if (this.#reading && (state.draft.head !== this.#reading.head || state.draft.preferredColumn === null)) this.#reading = null;
      if (!this.#lastDraft || state.draft.version !== this.#lastDraft.version || state.draft.text !== this.#lastDraft.text || this.#scheduler.snapshot.generation !== state.generation) {
        this.#scheduler.queueParse({ text: state.draft.text, version: state.draft.version, generation: state.generation });
      }
      this.#lastDraft = state.draft; this.#requestRender();
    } catch { void this.#finish(fail('RUNTIME_FAILED')); }
  };
  #publishCommentChanges(before: any, after: any) {
    const previous = before?.threads ?? {}, next = after?.threads ?? {};
    for (const [threadId, thread] of Object.entries(next) as [string, any][]) {
      const old = previous[threadId];
      if (!old) { this.#options.collaboration?.publishReview('comment_thread_create', { thread }); continue; }
      if (old.resolved !== thread.resolved) this.#options.collaboration?.publishReview(thread.resolved ? 'comment_resolve' : 'comment_unresolve', { threadId });
      const oldComments = new Map((Array.isArray(old.comments) ? old.comments : []).map((comment: any) => [comment?.id, comment]));
      for (const comment of Array.isArray(thread.comments) ? thread.comments : []) {
        const prior = oldComments.get(comment?.id);
        if (!prior) this.#options.collaboration?.publishReview('comment_add', { threadId, comment });
        else if (JSON.stringify(prior) !== JSON.stringify(comment)) this.#options.collaboration?.publishReview('comment_edit', { threadId, commentId: comment.id, comment });
      }
    }
    for (const threadId of Object.keys(previous)) if (!Object.hasOwn(next, threadId)) this.#options.collaboration?.publishReview('comment_delete', { threadId });
  }
  #requestRender = () => {
    if (this.#ending || this.#suspended || this.#renderTask) return;
    this.#renderTask = setImmediate(() => { this.#renderTask = null; this.#render(); });
  };
  #schedulerChanged = () => {
    if (this.#scheduler.snapshot.state === 'fallback' || this.#scheduler.snapshot.state === 'closed') {
      this.#baseline = null; this.#pendingTree = null; this.#pendingVersion = -1;
      this.#media.clearFormulas();
    }
    this.#requestRender();
  };
  #render() {
    if (this.#ending || this.#suspended) return;
    try {
      const state = this.#controller.snapshot;
      const render = () => this.#build();
      this.#topSource = Math.min(this.#topSource, state.draft.text.length);
      let built = render(); if (!built.ok) { void this.#finish(built); return; }
      if (!state.prompt && !built.value.small && (state.draft.focus === 'source' || state.draft.presentation === 'preview')) {
        const pane = built.value.panes[0], cursor = pane.viewport.cursor;
        if (!cursor || cursor.row >= pane.height) {
          const visible = cursor && pane.viewport.rows[Math.max(0, cursor.row - pane.height + 1)];
          const source = visible?.find((cell) => cell.mapping !== 'decoration')?.source.start;
          const line = state.draft.lines[lineAt(state.draft.lines, state.draft.head)];
          const fallback = Math.max(line, state.draft.head - Math.max(1, pane.width * (pane.height - 2)));
          this.#topSource = source ?? offsetAt(state.draft.offsets, boundaryIndex(state.draft.offsets, fallback)); this.#rowOffset = 0; this.#reading = null;
          built = render(); if (!built.ok) { void this.#finish(built); return; }
        }
      }
      this.#lastFrame = built.value;
      this.#lastFrameDraft = state.draft; this.#lastFrameTree = this.#presentationTree(); this.#lastFrameMediaRevision = this.#media.revision;
      const written = this.#writer.submit(built.value.frame); if (!written.ok) void this.#finish(written);
      if (!this.#ending) this.#media.sync(this.#scheduler.tree, built.value, this.#background());
    } catch { void this.#finish(fail('RUNTIME_FAILED')); }
  }
  #build() {
    const state = this.#controller.snapshot, scheduler = this.#scheduler.snapshot;
    this.#topSource = Math.min(this.#topSource, state.draft.text.length);
    return buildSessionFrame({ session: state, tree: this.#presentationTree(), columns: this.#options.output.columns, rows: this.#options.output.rows,
      topSource: this.#topSource, rowOffset: this.#rowOffset, capabilities: this.#options.capabilities,
      readingRow: this.#reading?.source === this.#topSource ? this.#reading.row : null,
      readingColumn: this.#reading?.column,
      media: (width, height) => this.#media.presentation(width, height, this.#presentationTree(), this.#background()),
      rendererState: scheduler.state === 'ready' ? 'ready' : scheduler.state === 'fallback' ? 'fallback' : 'updating',
      inputNotice: this.#notice, waitingForPaste: this.#decoder.discardingPaste, basename: this.#options.basename, displayName: this.#options.displayName });
  }
  // @spec CLI-TERMINAL-081, CLI-TERMINAL-082, CLI-TERMINAL-084, CLI-TERMINAL-085
  #captureBaseline(text: string, version: number, generation: number) {
    const tree = this.#scheduler.tree;
    if (this.#scheduler.snapshot.state === 'ready' && this.#scheduler.snapshot.generation === generation && matchingMarkdown(tree, text, version)) {
      if (this.#baseline?.tree !== tree) { this.#baseline = { tree, text, generation }; this.#pendingTree = null; this.#pendingVersion = -1; }
    }
  }
  #presentationTree(): ParsedMarkdown | null {
    const state = this.#controller.snapshot, draft = state.draft, scheduler = this.#scheduler.snapshot;
    if (scheduler.state === 'ready') { this.#captureBaseline(draft.text, draft.version, state.generation); return this.#scheduler.tree; }
    if (scheduler.state !== 'updating') { this.#baseline = null; this.#pendingTree = null; return null; }
    if (!this.#baseline || this.#baseline.generation !== state.generation) return null;
    if (this.#pendingVersion !== draft.version) {
      this.#pendingTree = projectPendingMarkdown(this.#baseline.tree, this.#baseline.text, draft.text, draft.version);
      this.#pendingVersion = draft.version;
    }
    return this.#pendingTree;
  }
  #background() { return projectTheme(this.#controller.snapshot.metadataView, this.#options.capabilities).background; }
  #visibleRowSource(): number | null {
    const pane = this.#lastFrame?.panes.find((pane) => (pane.mode === 'preview') === (this.#lastFrame?.state.draft.focus === 'preview'));
    const row = pane?.viewport.rows[0], literal = row?.find(cell => cell.mapping !== 'decoration');
    if (!literal || !this.#lastFrame) return null;
    const lines = this.#lastFrame.state.draft.lines, line = lineAt(lines, literal.source.start);
    return row!.find(cell => lineAt(lines, cell.source.start) === line)?.source.start ?? literal.source.start;
  }
  #visibleSource() {
    return this.#visibleRowSource() ?? this.#topSource;
  }
  // @spec CLI-TERMINAL-028, CLI-TERMINAL-031, CLI-TERMINAL-034, CLI-TERMINAL-036
  navigate(command: Command): Result<Command> {
    const state = this.#controller.snapshot, draft = state.draft;
    const vertical = ['up', 'down', 'pageUp', 'pageDown'].includes(command.motion);
    if (!vertical && draft.focus !== 'preview') return ok(command);
    if (!['left','right','home','end','docStart','docEnd','wordNext','wordPrev','wordEnd','wordForward','up','down','pageUp','pageDown'].includes(command.motion)
      || (command.count !== undefined && (!Number.isSafeInteger(command.count) || command.count < 1 || command.count > 9999))) return fail('USAGE');
    const tree = this.#presentationTree();
    const built = this.#lastFrame && this.#lastFrameDraft === draft && this.#lastFrameTree === tree && this.#lastFrameMediaRevision === this.#media.revision && this.#writer.mappingFrame === this.#lastFrame.frame
      ? ok(this.#lastFrame) : this.#build(); if (!built.ok) return built;
    const pane = built.value.panes.find((pane) => (pane.mode === 'preview') === (draft.focus === 'preview'));
    if (!pane || state.prompt || state.small) return ok({ type: 'pending' });
    if (draft.focus === 'preview' && !pane.mappings && matchingPendingMarkdown(tree, draft.text, draft.version)) return ok({ type: 'pending' });
    const media = this.#media.presentation(pane.contentWidth, pane.height, tree, this.#background());
    const view = (source: number, rowOffset: number, height = pane.height) => layoutViewport(tree,
      draft, { width: pane.contentWidth, height: pane.height, mode: pane.mode as any, topSource: source, rowOffset, ...this.#options.capabilities, media });
    const direction = ['up','pageUp','left','wordPrev','home','docStart'].includes(command.motion) ? -1 : 1;
    const delta = direction * (command.count ?? 1) * (command.motion.startsWith('page') ? pane.height : 1);
    const retreat = (target: number): Result<number> => {
      if (target >= 0 || this.#topSource === 0) return ok(Math.max(0, target));
      const previous = draft.lines[Math.max(0, lineAt(draft.lines, this.#topSource) + target - 1)];
      const resolved = seekViewportSource(tree, draft,
        { width: pane.contentWidth, height: pane.height, mode: pane.mode as any, topSource: previous, ...this.#options.capabilities, media }, this.#topSource, -target);
      if (resolved.ok) { this.#topSource = previous; this.#rowOffset = 0; }
      return resolved;
    };
    if (draft.presentation === 'split' && draft.focus === 'preview') {
      if (command.motion === 'docStart' || command.motion === 'docEnd') { this.#topSource = command.motion === 'docStart' ? 0 : draft.text.length; this.#rowOffset = 0; }
      else {
        const preceding = retreat(this.#rowOffset + delta); if (!preceding.ok) return preceding;
        const target = preceding.value;
        const probe = view(this.#topSource, target);
        if (probe.ok && probe.value.rows.length) this.#rowOffset = target;
        else if (probe.ok) this.#rowOffset = Math.max(0, probe.value.rowOffset - 1);
      }
      return ok({ type: 'pending' });
    }
    if (!vertical) return ok(command);
    let cursor = pane.viewport.cursor;
    if (!cursor) return ok(command);
    const contentColumn = (row: Cell[], column: number) => {
      let projected = column;
      for (let i = 0; i < Math.min(column, row.length); i++) if (row[i].selectionMarker || row[i].mapping === 'decoration') projected--;
      return projected;
    };
    const preferred = draft.preferredColumn ?? contentColumn(pane.viewport.rows[cursor.row] ?? [], cursor.column);
    const preceding = retreat(this.#rowOffset + cursor.row + delta); if (!preceding.ok) return preceding;
    let target = preceding.value;
    let row = pane.viewport.topSource === this.#topSource ? pane.viewport.rows[target - pane.viewport.rowOffset] : undefined;
    if (!row) {
      let resolved = view(this.#topSource, target, 1); if (!resolved.ok) return resolved;
      if (!resolved.value.rows.length) { target = Math.max(0, resolved.value.rowOffset - 1); resolved = view(this.#topSource, target, 1); if (!resolved.ok) return resolved; }
      row = resolved.value.rows[0];
    }
    if (!row) return ok({ type: 'pending' });
    let nearest = this.#topSource, distance = Infinity, actualColumn = 0;
    const consider = (column: number, source: number, projected: number) => { const next = Math.abs(projected - preferred); if (next < distance) { distance = next; nearest = source; actualColumn = column; } };
    let targetColumn = 0;
    row.forEach((cell, column) => {
      if (cell.selectionMarker || cell.mapping === 'decoration') return;
      if (!cell.continuation) consider(column, cell.source.start, targetColumn);
      targetColumn++;
    });
    const end = (row as Cell[] & { endSource?: number }).endSource, endColumn = Math.min(pane.contentWidth - 1, row.length);
    if (end !== undefined) consider(endColumn, end, contentColumn(row, endColumn));
    nearest = offsetAt(draft.offsets, boundaryIndex(draft.offsets, nearest));
    if (target < this.#rowOffset) this.#rowOffset = target;
    else if (target >= this.#rowOffset + pane.height) this.#rowOffset = target - pane.height + 1;
    if (draft.presentation === 'preview') this.#reading = { source: this.#topSource, row: target, head: nearest, column: actualColumn };
    return ok({ type: 'mappedMove', head: nearest, preferredColumn: preferred, extend: command.extend });
  }
  #resize = () => {
    if (this.#ending) return;
    const { columns, rows } = this.#options.output, dimensions = terminalDimensions(columns, rows);
    if (this.#lastFrame?.frame.width === dimensions.width && this.#lastFrame?.frame.height === dimensions.height) { this.#requestRender(); return; }
    const source = this.#visibleRowSource();
    if (source !== null) { this.#topSource = source; this.#rowOffset = 0; this.#reading = null; }
    this.#lastFrame = null;
    this.#controller.setSmall(dimensions.small);
    this.#requestRender();
  };
  #data = (bytes: unknown) => {
    if (this.#ending || this.#suspended) return;
    try {
      if (!(bytes instanceof Uint8Array)) { this.#notice = 'INPUT_REJECTED'; this.#requestRender(); return; }
      const decoded = this.#decoder.feed(bytes, this.#now());
      if (decoded.ok) this.#batch(decoded.value); else { this.#notice = 'INPUT_REJECTED'; this.#requestRender(); }
    } catch { void this.#finish(fail('RUNTIME_FAILED')); }
  };
  #batch(batch: InputBatch) {
    if (this.#inputTimer) clearTimeout(this.#inputTimer); this.#inputTimer = null;
    if (batch.notice) this.#notice = batch.notice;
    else if (!this.#decoder.discardingPaste && (batch.events.length || this.#notice === 'INCOMPLETE_PASTE' || this.#notice === 'PASTE_TOO_LARGE')) this.#notice = null;
    for (const event of batch.events) {
      if (this.#ending) break;
      this.#controller.input(event, this.#now());
    }
    if (!this.#ending && batch.deadline !== null) this.#inputTimer = setTimeout(() => {
      this.#inputTimer = null;
      if (this.#ending || this.#suspended) return;
      try { const expired = this.#decoder.expire(this.#now()); if (expired.ok) this.#batch(expired.value); }
      catch { void this.#finish(fail('RUNTIME_FAILED')); }
    }, Math.max(0, batch.deadline - this.#now()));
    this.#requestRender();
  }
  #interrupt = () => {
    if (this.#ending) return;
    if (++this.#interrupts >= 2) { void this.#finish(ok({ exitCode: 130 })); return; }
    this.#controller.command({ type: 'quit' });
  };
  #suspend = async () => {
    if (this.#ending || this.#suspended) return;
    const generation = ++this.#suspensionGeneration;
    try {
      this.#suspended = true; this.#lastFrame = null;
      if (this.#renderTask) clearImmediate(this.#renderTask); this.#renderTask = null;
      if (this.#inputTimer) clearTimeout(this.#inputTimer); this.#inputTimer = null;
      const restoring = this.#writer.restore();
      if (this.#ending) return;
      this.#options.input.setRawMode(this.#raw); if (this.#ending) return;
      this.#options.input.pause(); if (this.#ending) return;
      const restored = await restoring;
      if (this.#ending || !this.#suspended || generation !== this.#suspensionGeneration) return;
      if (!restored.ok) { void this.#finish(restored); return; }
      (this.#options.runtime?.suspend ?? (() => process.kill(process.pid, 'SIGSTOP')))();
    } catch { void this.#finish(fail('TTY_LOST')); }
  };
  #resume = () => {
    if (this.#ending || !this.#suspended) return;
    this.#suspensionGeneration++;
    try {
      this.#options.input.setRawMode(true); if (this.#ending) return;
      const entered = this.#writer.enter(); if (!entered.ok) { void this.#finish(entered); return; }
      if (this.#ending) return;
      this.#suspended = false; this.#options.input.resume();
      if (this.#ending) return;
      const expired = this.#decoder.expire(this.#now()); if (expired.ok) this.#batch(expired.value);
      this.#resize();
    } catch { void this.#finish(fail('TTY_LOST')); }
  };
  async #finish(result: Result<Exit>) {
    if (this.#ending) return; this.#ending = true;
    this.#suspensionGeneration++;
    if (this.#renderTask) clearImmediate(this.#renderTask); this.#renderTask = null;
    if (this.#inputTimer) clearTimeout(this.#inputTimer); this.#inputTimer = null;
    for (const { emitter, event, listener } of this.#owned.splice(0)) { try { emitter.off(event, listener); } catch { /* Restore other owned resources. */ } }
    for (const dispose of this.#collaborationDisposers.splice(0)) try { dispose(); } catch {}
    try { this.#options.collaboration?.close(); } catch { /* Collaboration cleanup must not block terminal restoration. */ }
    const restoring = this.#writer.restore();
    try { this.#options.input.setRawMode(this.#raw); } catch { /* The original terminal may no longer exist. */ }
    try { this.#flowing ? this.#options.input.resume() : this.#options.input.pause(); } catch { /* Preserve the exit result. */ }
    this.#decoder.finish(); this.#lastFrame = null;
    this.#media.close();
    try { this.#controller.close(result.ok ? result.value.exitCode : 1); } catch { /* Still complete owned cleanup. */ }
    try { await this.#scheduler.close(); } catch { /* A failed renderer cannot prevent stream cleanup. */ }
    const restored = await restoring;
    try { this.#writer.dispose(); } catch { /* Stream cleanup is best effort. */ }
    if (!restored.ok && result.ok && result.value.exitCode === 0) result = fail('TTY_LOST');
    this.#resolve(result);
  }
}
