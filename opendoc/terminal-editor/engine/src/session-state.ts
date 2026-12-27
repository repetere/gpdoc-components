import { EventEmitter } from 'node:events';
import { applyCommand, findLiteral, type Command } from './commands.js';
import { createDraft, sealDraft, type Draft, type DraftPolicy, type Presentation } from './model.js';
import { interpretKey, type InputEvent, type KeyState } from './keymaps.js';
import { graphemeOffsets, lineAt, sourceOffsets, snap } from './unicode.js';
import { fail, messages, ok, validUnicode, type ErrorCode, type Result } from './errors.js';
import { addReviewComment, editReviewComment, deriveReviewSuggestions, applyReviewSuggestion, upsertLineSuggestion } from './review.js';
export type HostSnapshot = { text: string; revision: string; editable: boolean; reviewable?: boolean; readOnlyReason?: 'protected-review' | 'permissions'; metadataView: Readonly<Record<string, unknown>>; envelope: unknown; policy: DraftPolicy };
export type SaveRequest = { text: string; version: number; generation: number; expectedRevision: string; review?: Readonly<Record<string, unknown>> };
export type SaveReceipt = { text: string; version: number; generation: number; revision: string; warnings: 'FILE_CLEANUP_FAILED'[] };
export type SessionHost = { save: (request: SaveRequest) => Promise<Result<SaveReceipt>>; reload: () => Promise<Result<HostSnapshot>>; readApprovedImage: (reference: string, confirm: (relativeReference: string) => Promise<boolean>) => Promise<Result<Uint8Array>> };
type PromptKind = 'quit' | 'reload' | 'conflict' | 'uncertain' | 'search' | 'ex' | 'help' | 'metadata' | 'image' | 'review' | 'comment' | 'lineSuggestion' | 'thread' | 'suggestion' | 'presence';
export type CollaborationUser = { clientId: string; userName: string; userEmail?: string | null; cursor: { offset: number } | null; selection: { anchor: number; head: number } | null };
export type CollaborationState = { status: 'local' | 'connecting' | 'live' | 'offline'; role: 'owner' | 'editor' | 'commenter' | 'viewer' | null; self?: { userName: string; userEmail?: string | null } | null; users: readonly CollaborationUser[] };
export type Prompt = { kind: PromptKind; title: string; choices: readonly string[]; selected: number; text: string; offset: number };
export type SessionOptions = { snapshot: HostSnapshot; host: SessionHost; mode: Presentation; keymap: 'nano' | 'vim'; navigate?: (command: Command) => Result<Command> };
const revisionValid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const resetKey = (keymap: 'nano' | 'vim'): KeyState => ({ keymap, mode: keymap === 'vim' ? 'normal' : 'insert', pending: '', count: '', prompt: null });
const snapshots = new WeakSet<object>();
const hostSnapshots = new WeakSet<object>();
export const validSessionSnapshot = (snapshot: unknown): snapshot is SessionController['snapshot'] => !!snapshot && typeof snapshot === 'object' && snapshots.has(snapshot);
const fixedError = (result: any, fallback: ErrorCode): ErrorCode => result?.ok === false && typeof result?.error?.code === 'string' && Object.hasOwn(messages, result.error.code) ? result.error.code : fallback;
const projectedLine = (line: string) => /^\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+)|(?:>\s+))?(.*)$/.exec(line)?.[1] ?? line;
// @spec CLI-TERMINAL-014, CLI-TERMINAL-119, CLI-TERMINAL-137
export function prepareSessionSnapshot(input: HostSnapshot): Result<HostSnapshot> {
  try {
    if (hostSnapshots.has(input)) return ok(input);
    if (!input || typeof input !== 'object') return fail('USAGE');
    const fields = Object.getOwnPropertyDescriptors(input), required = ['text', 'revision', 'editable', 'metadataView', 'envelope', 'policy'];
    if (required.some((key) => !fields[key] || !Object.hasOwn(fields[key], 'value')) || fields.readOnlyReason && !Object.hasOwn(fields.readOnlyReason, 'value')) return fail('USAGE');
    input = Object.fromEntries([...required, 'readOnlyReason', 'reviewable'].map((key) => [key, fields[key]?.value])) as HostSnapshot;
    if (!input.policy || typeof input.policy !== 'object') return fail('USAGE');
    const policyFields = Object.getOwnPropertyDescriptors(input.policy);
    if (['editable', 'checkCandidate'].some((key) => !policyFields[key] || !Object.hasOwn(policyFields[key], 'value'))) return fail('USAGE');
    const policyEditable = policyFields.editable!.value, policyCheck = policyFields.checkCandidate!.value;
    if (typeof policyEditable !== 'boolean' || typeof policyCheck !== 'function') return fail('USAGE');
    input.policy = { editable: policyEditable, checkCandidate: policyCheck };
    if (!input || !validUnicode(input.text) || !revisionValid(input.revision) || typeof input.editable !== 'boolean' || !input.policy || typeof input.policy.editable !== 'boolean' || typeof input.policy.checkCandidate !== 'function'
      || (input.reviewable !== undefined && typeof input.reviewable !== 'boolean') || (input.readOnlyReason !== undefined && !['protected-review', 'permissions'].includes(input.readOnlyReason))) return fail('USAGE');
    // Admission validates source bounds without constructing a disposable full
    // grapheme index; the controller creates the single owned editable draft.
    if (input.text.length > 1048576 || Buffer.byteLength(input.text) > 1048576) return fail('FILE_TOO_LARGE');
    const checked = input.policy.checkCandidate(input.text); if (checked?.ok !== true) return fail(fixedError(checked, 'INVALID_GPDOC'));
    let nodes = 0, bytes = 0;
    const copy = (value: any, depth = 0): any => {
      // The parser's 50k render-node ceiling does not apply to FileKit metadata.
      // A bounded source cannot contain more value nodes than source bytes.
      if (++nodes > 1048576 || depth > 128) throw 0;
      // YAML's two-byte \L/\P spellings decode to three UTF-8 bytes. Twice
      // the source budget conservatively includes that bounded expansion.
      if (typeof value === 'string') { if (!validUnicode(value) || (bytes += Buffer.byteLength(value)) > 2097152) throw 0; return value; }
      if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
      if (!value || typeof value !== 'object' || (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) throw 0;
      const target: any = Array.isArray(value) ? [] : Object.create(null);
      for (const key of Object.keys(value)) {
        // Array indices are implicit in the source, not repeated metadata keys.
        if (!Array.isArray(value) && (bytes += Buffer.byteLength(key)) > 2097152) throw 0;
        const descriptor = Object.getOwnPropertyDescriptor(value, key); if (!descriptor || !('value' in descriptor)) throw 0;
        Object.defineProperty(target, key, { value: copy(descriptor.value, depth + 1), enumerable: true, writable: false, configurable: false });
      }
      return Object.freeze(target);
    };
    if (!input.metadataView || typeof input.metadataView !== 'object' || Array.isArray(input.metadataView)) return fail('USAGE');
    const editable = input.editable && input.policy.editable, policy = Object.freeze({ editable, checkCandidate: input.policy.checkCandidate.bind(input.policy) });
    const snapshot = Object.freeze({ text: input.text, revision: input.revision, editable, reviewable: input.reviewable === true, readOnlyReason: input.readOnlyReason, metadataView: copy(input.metadataView), envelope: input.envelope, policy });
    hostSnapshots.add(snapshot); return ok(snapshot);
  } catch { return fail('INVALID_GPDOC'); }
}

// @spec CLI-TERMINAL-014, CLI-TERMINAL-107, CLI-TERMINAL-115, CLI-TERMINAL-116, CLI-TERMINAL-117, CLI-TERMINAL-118, CLI-TERMINAL-119, CLI-TERMINAL-120, CLI-TERMINAL-124
export function createSessionController(options: SessionOptions): Result<SessionController> {
  try {
    if (!options || !['edit', 'split', 'preview'].includes(options.mode) || !['nano', 'vim'].includes(options.keymap) || !options.host
      || ['save', 'reload', 'readApprovedImage'].some((name) => typeof (options.host as any)[name] !== 'function')
      || (options.navigate !== undefined && typeof options.navigate !== 'function')) return fail('USAGE');
    const snapshot = prepareSessionSnapshot(options.snapshot); if (!snapshot.ok) return snapshot;
    if (!snapshot.value.editable && options.mode !== 'preview') return fail('READ_ONLY');
    return ok(new SessionController({ ...options, snapshot: snapshot.value }));
  } catch { return fail('RUNTIME_FAILED'); }
}
// This controller has no path or stream authority. Only the CLI-provided host
// can persist bytes. Runtime rendering and worker callbacks consume snapshots.
class SessionController extends EventEmitter {
  #host: SessionHost;
  #navigate: SessionOptions['navigate'];
  #document: HostSnapshot;
  #draft: Draft;
  #key: KeyState;
  #generation = 0;
  #revision: string;
  #status = 'Ready';
  #prompt: Prompt | null = null;
  #imageConsent: { generation: number; version: number; resolve: (accepted: boolean) => void } | null = null;
  #imageRequest = 0;
  #promptRevision = 0;
  #pending: SaveRequest | null = null;
  #queued = false;
  #quitWaiting: 'quit' | 'saveQuit' | null = null;
  #saveQuit = false;
  #reloading = false;
  #uncertain: SaveRequest | null = null;
  #conflict = false;
  #closed = false;
  #exitCode: number | null = null;
  #small = false;
  #query = '';
  #searchDirection = 1;
  // @spec CLI-TERMINAL-146
  #lineNumbers = true;
  #review: Record<string, any>;
  #reviewDirty = false;
  #suggestionBaseline: string | null = null;
  #reviewSequence = 0;
  #commentThreadId: string | null = null;
  #commentLine: { start: number; end: number } | null = null;
  #editingComment: { threadId: string; commentId: string } | null = null;
  #lineSuggestion: { lineNumber: number } | null = null;
  #activeThreadId: string | null = null;
  #activeSuggestionId: string | null = null;
  #collaboration: CollaborationState = Object.freeze({ status: 'local', role: null, self: null, users: Object.freeze([]) });
  constructor(options: SessionOptions) {
    super(); this.#host = Object.freeze({ save: options.host.save.bind(options.host), reload: options.host.reload.bind(options.host), readApprovedImage: options.host.readApprovedImage.bind(options.host) });
    this.#document = options.snapshot; this.#revision = options.snapshot.revision; this.#key = resetKey(options.keymap); this.#navigate = options.navigate;
    const meta = options.snapshot.metadataView?.meta as any;
    this.#review = { comments: meta?.comments ?? { threads: {} }, suggestions: meta?.suggestions ?? { enabled: true, items: {} } };
    const created = createDraft(options.snapshot.text); if (!created.ok) throw 0;
    const mode = applyCommand(created.value, { type: 'presentation', mode: options.mode }, this.#document.policy); if (!mode.ok) throw 0;
    this.#draft = mode.value.draft;
    if (!this.#document.editable) this.#status = this.#document.readOnlyReason === 'protected-review' ? 'Preview: review/live metadata is protected.' : 'Preview: file permissions are read-only.';
  }
  get snapshot() {
    const snapshot = Object.freeze({ draft: this.#draft, key: Object.freeze({ ...this.#key }), generation: this.#generation, revision: this.#revision, status: this.#status,
      prompt: this.#prompt, saving: !!this.#pending, frozen: this.#saveQuit || this.#reloading, reloading: this.#reloading, closed: this.#closed, exitCode: this.#exitCode,
      uncertain: !!this.#uncertain, conflict: this.#conflict, editable: this.#document.editable, reviewable: this.#document.reviewable === true,
      review: this.#review, reviewDirty: this.#reviewDirty, suggestionRecording: this.#suggestionBaseline !== null,
      metadataView: this.#document.metadataView, small: this.#small, lineNumbers: this.#lineNumbers, collaboration: this.#collaboration });
    snapshots.add(snapshot); return snapshot;
  }
  #changed() { if (!this.#closed) this.emit('change', this.snapshot); }
  #show(kind: PromptKind, title: string, choices: string[] = [], selected: number | undefined = undefined, text = '') {
    this.#promptRevision++;
    this.#settleImage(false);
    this.#prompt = Object.freeze({ kind, title, choices: Object.freeze(choices), selected: selected ?? (choices.length ? 0 : text.length), text, offset: 0 });
    this.#key = { ...this.#key, prompt: kind, pending: '', count: '' };
  }
  #dismiss() { this.#promptRevision++; this.#settleImage(false); this.#prompt = null; this.#key = { ...this.#key, prompt: null, pending: '', count: '' }; }
  #settleImage(accepted: boolean) {
    const consent = this.#imageConsent; this.#imageConsent = null;
    consent?.resolve(accepted && !this.#closed && !this.#small && consent.generation === this.#generation && consent.version === this.#draft.version);
  }
  // @spec CLI-TERMINAL-053, CLI-TERMINAL-055, CLI-TERMINAL-071
  confirmImage(reference: string): Promise<boolean> {
    if (!validUnicode(reference) || !reference || Buffer.byteLength(reference) > 1024 || this.#closed || this.#small || this.#saveQuit || this.#reloading) return Promise.resolve(false);
    this.#show('image', 'Load local PNG?\n' + reference, ['Load', 'Cancel'], 1);
    const answer = new Promise<boolean>((resolve) => { this.#imageConsent = { generation: this.#generation, version: this.#draft.version, resolve }; });
    try { this.#changed(); } catch { this.#settleImage(false); }
    return answer;
  }
  // @spec CLI-TERMINAL-053, CLI-TERMINAL-055, CLI-TERMINAL-071
  async loadImage(reference: string): Promise<Result<Uint8Array>> {
    const generation = this.#generation, version = this.#draft.version;
    if (this.#closed || this.#small || this.#prompt && this.#prompt.kind !== 'image' || !validUnicode(reference) || Buffer.byteLength(reference) > 1024) return fail('MEDIA_DENIED');
    if (this.#prompt?.kind === 'image') this.#dismiss();
    const request = ++this.#imageRequest, promptRevision = this.#promptRevision;
    let prompted = false;
    try {
      const read = await this.#host.readApprovedImage(reference, async (relative) => {
        if (prompted || this.#closed || this.#generation !== generation || this.#draft.version !== version || this.#imageRequest !== request || this.#promptRevision !== promptRevision) return false;
        prompted = true;
        const accepted = await this.confirmImage(relative);
        return accepted && !this.#closed && this.#generation === generation && this.#draft.version === version && this.#imageRequest === request;
      });
      if (this.#closed || this.#generation !== generation || this.#draft.version !== version || this.#imageRequest !== request || read?.ok !== true || !(read.value instanceof Uint8Array) || read.value.byteLength > 1048576) return fail('MEDIA_DENIED');
      return ok(new Uint8Array(read.value));
    } catch { return fail('MEDIA_DENIED'); }
  }
  mediaStatus(status: 'missing' | 'denied' | 'loading') {
    const labels = { missing: 'No supported image at the cursor.', denied: 'Image preview unavailable; permission or validation refused.', loading: 'Image: Updating preview' };
    if (typeof status !== 'string' || !Object.hasOwn(labels, status) || this.#closed) return fail('USAGE');
    this.#status = labels[status]; this.#changed(); return ok(undefined);
  }
  #error(code: ErrorCode) { this.#status = messages[code]; }
  setSmall(value: boolean): Result<void> {
    if (typeof value !== 'boolean') return fail('USAGE'); this.#small = value;
    if (value && this.#prompt?.kind === 'image') this.#dismiss();
    this.#changed(); return ok(undefined);
  }
  input(event: InputEvent, time = 0): Result<void> {
    try {
      if (this.#closed) return fail('TTY_LOST');
      if (!Number.isFinite(time) || time < 0) return fail('USAGE');
      const interpreted = interpretKey(event, this.#key); if (!interpreted.ok) return interpreted;
      const previous = this.#key; this.#key = interpreted.value.state;
      const result = this.command({ ...interpreted.value.command, time });
      if (!result.ok) { this.#key = previous; this.#changed(); }
      return result;
    } catch { return fail('RUNTIME_FAILED'); }
  }
  // @spec CLI-TERMINAL-014, CLI-TERMINAL-024, CLI-TERMINAL-035, CLI-TERMINAL-037, CLI-TERMINAL-040, CLI-TERMINAL-042, CLI-TERMINAL-043, CLI-TERMINAL-071, CLI-TERMINAL-072, CLI-TERMINAL-073, CLI-TERMINAL-154, CLI-TERMINAL-155, CLI-TERMINAL-160, CLI-TERMINAL-161
  command(command: Command): Result<void> {
    try {
      if (this.#closed) return fail('TTY_LOST');
      if (!command || typeof command.type !== 'string' || ['confirmedSave', 'promptText', 'promptKey'].includes(command.type) && !this.#prompt) return fail('USAGE');
      if (command.type === 'confirmedSave') return fail('USAGE');
      if (command.type === 'save') { this.#requestSave(); this.#changed(); return ok(undefined); }
      if (command.type === 'quit' || command.type === 'saveQuit') { this.#requestQuit(command.type); this.#changed(); return ok(undefined); }
      if (this.#saveQuit || this.#reloading) return ok(undefined);
      if (this.#prompt && (command.type === 'promptText' || command.type === 'promptKey')) { this.#promptInput(command); this.#changed(); return ok(undefined); }
      if (command.type === 'help') { this.#show('help', 'OpenDoc terminal help', ['Close', 'Metadata', 'Reload']); this.#changed(); return ok(undefined); }
      if (this.#small) { this.#status = 'Resize to at least 40 columns by 12 rows. Save, Quit and Help remain available.'; this.#changed(); return ok(undefined); }
      switch (command.type) {
        case 'toggleLineNumbers': this.#lineNumbers = !this.#lineNumbers; this.#status = `Line numbers ${this.#lineNumbers ? 'shown' : 'hidden'}.`; break;
        case 'review': this.#openReview(); break;
        case 'lineComment': this.#openLineComment(); break;
        case 'lineSuggestion': this.#openLineSuggestion(); break;
        case 'presence': this.#openPresence(); break;
        case 'cycleKeymap': this.#cycleKeymap(); break;
        case 'reload': this.#requestReload(); break;
        case 'metadata': this.#show('metadata', 'Metadata (read-only)'); break;
        case 'search':
          if (command.direction !== undefined && ![1, -1].includes(command.direction)) return fail('USAGE');
          this.#searchDirection = command.direction ?? 1; this.#show('search', 'Literal search', [], 0, this.#query); break;
        case 'repeatSearch': this.#search(command.opposite ? -this.#searchDirection : command.direction ?? this.#searchDirection, true); break;
        case 'ex': this.#show('ex', ':'); break;
        case 'image': this.emit('image', this.snapshot); break;
        case 'escape': {
          const freshPrefix = command.canceled === false && this.#key.pending === 'escape';
          this.#dismiss();
          if (freshPrefix) this.#key = { ...this.#key, pending: 'escape' };
          break;
        }
        case 'hint': this.#status = 'Unsupported key or command. Ctrl+G shows supported commands.'; break;
        case 'pending': break;
        default: {
          if (this.#collaboration.status !== 'local' && !['owner', 'editor'].includes(this.#collaboration.role ?? '')
            && ['insert', 'replace', 'newline', 'delete', 'cut', 'paste', 'undo', 'redo', 'vimInsert', 'vimDelete'].includes(command.type)) {
            this.#status = 'Your collaboration role cannot edit document content.'; this.#changed(); return ok(undefined);
          }
          if (command.type === 'move' && this.#navigate && !this.#prompt) {
            const draft = this.#draft, generation = this.#generation;
            const mapped = this.#navigate(command);
            if (this.#closed) return fail('TTY_LOST');
            if (draft !== this.#draft || generation !== this.#generation || this.#prompt || this.#saveQuit || this.#reloading || this.#small) return fail('RENDER_UNAVAILABLE');
            if (!mapped.ok) return mapped;
            command = mapped.value;
          }
          const applied = applyCommand(this.#draft, command, this.#document.policy);
          if (!applied.ok) { this.#error(applied.error.code); this.#changed(); return applied; }
          if (applied.value.draft.presentation !== this.#draft.presentation) {
            this.#key = { ...this.#key, pending: '', count: '', mode: this.#key.keymap === 'vim' ? 'normal' : this.#key.mode };
          }
          this.#draft = applied.value.draft;
          for (const effect of applied.value.effects) if (effect.type === 'notice' && effect.text === 'Older undo history expired') this.#status = effect.text;
        }
      }
      this.#changed(); return ok(undefined);
    } catch { return fail('RUNTIME_FAILED'); }
  }
  // @spec CLI-TERMINAL-035, CLI-TERMINAL-071, CLI-TERMINAL-129
  #cycleKeymap() {
    if (this.#small || this.#saveQuit || this.#reloading || this.#prompt && this.#prompt.kind !== 'help') return;
    this.#key = { ...resetKey(this.#key.keymap === 'nano' ? 'vim' : 'nano'), prompt: this.#prompt?.kind ?? null };
    this.#status = this.#key.keymap === 'vim' ? 'Vim Normal keymap. Press i to insert; F2 switches to Nano.' : 'Nano keymap. Type to edit; F2 switches to Vim.';
  }
  #requestSave() {
    if (this.#reloading) { this.#status = 'Reload in progress; retry Save when complete.'; return; }
    if (this.#pending) { if (!this.#quitWaiting && !this.#saveQuit) this.#queued = true; return; }
    if (this.#uncertain) { this.#show('uncertain', 'Verify the submitted save or reload before writing again.', ['Verify', 'Reload', 'Cancel'], 2); return; }
    if (this.#conflict) { this.#show('conflict', messages.REVISION_CONFLICT, ['Keep editing', 'Reload']); return; }
    const request = Object.freeze({ text: this.#draft.text, version: this.#draft.version, generation: this.#generation, expectedRevision: this.#revision,
      ...(this.#reviewDirty ? { review: this.#review } : {}) });
    this.#beginSave(request);
  }
  #beginSave(request: SaveRequest) {
    if (this.#closed || this.#pending || this.#reloading) return;
    this.#pending = request; this.#status = 'Saving';
    const grouped = applyCommand(this.#draft, { type: 'save' }, this.#document.policy); if (grouped.ok) this.#draft = grouped.value.draft;
    let promise: Promise<Result<SaveReceipt>>;
    try { promise = Promise.resolve(this.#host.save(request)); } catch { promise = Promise.resolve(fail('SAVE_UNCERTAIN')); }
    void promise.then((result) => this.#settleSave(request, result), () => this.#settleSave(request, fail('SAVE_UNCERTAIN')));
  }
  #settleSave(request: SaveRequest, result: Result<SaveReceipt>) {
    if (this.#closed || this.#pending !== request || this.#generation !== request.generation) return;
    this.#pending = null;
    let code: ErrorCode | null = null;
    try {
      const receipt = result?.ok === true ? result.value : null;
      if (!receipt) code = result?.ok === false ? fixedError(result, 'SAVE_UNCERTAIN') : 'SAVE_UNCERTAIN';
      else if (receipt.text !== request.text || receipt.version !== request.version || receipt.generation !== request.generation || !revisionValid(receipt.revision)
        || !Array.isArray(receipt.warnings) || receipt.warnings.length > 1 || receipt.warnings.some((warning) => warning !== 'FILE_CLEANUP_FAILED')) code = 'SAVE_UNCERTAIN';
      else {
        const cleanBefore = request.text === this.#draft.savedText;
        const applied = applyCommand(this.#draft, { type: 'confirmedSave', text: request.text }, this.#document.policy);
        if (!applied.ok) code = 'SAVE_UNCERTAIN';
        else {
          this.#draft = applied.value.draft; this.#revision = receipt.revision; this.#uncertain = null; this.#conflict = false;
          if (request.review) this.#reviewDirty = false;
          this.#status = receipt.warnings.length ? messages.FILE_CLEANUP_FAILED : cleanBefore ? 'No changes to save' : this.#draft.dirty ? 'Saved submitted version; newer edits remain unsaved' : 'Saved';
        }
      }
    } catch { code = 'SAVE_UNCERTAIN'; }
    const waiting = this.#quitWaiting; this.#quitWaiting = null;
    if (code) {
      this.#queued = false; this.#saveQuit = false; this.#error(code);
      if (code === 'SAVE_UNCERTAIN') this.#uncertain = request;
      if (code === 'REVISION_CONFLICT') { this.#conflict = true; this.#show('conflict', messages.REVISION_CONFLICT, ['Keep editing', 'Reload']); }
      if (waiting === 'quit') this.#requestQuit('quit');
    } else if (waiting) {
      this.#saveQuit = false;
      if (waiting === 'saveQuit' && !this.#draft.dirty) { this.close(0); return; }
      this.#requestQuit(waiting);
    }
    else if (this.#saveQuit) { this.#saveQuit = false; this.close(0); return; }
    else if (this.#queued) { this.#queued = false; this.#requestSave(); }
    this.#changed();
  }
  #requestQuit(kind: 'quit' | 'saveQuit') {
    if (this.#reloading) { this.#status = 'Reload in progress; retry Quit when complete.'; return; }
    if (this.#pending) { this.#queued = false; this.#quitWaiting = kind; this.#saveQuit = kind === 'saveQuit'; this.#dismiss(); this.#status = 'Waiting for the dispatched save before quitting'; return; }
    this.#dismiss();
    if (kind === 'saveQuit') {
      if (this.#uncertain || this.#conflict) { this.#requestSave(); return; }
      this.#saveQuit = true; this.#requestSave(); return;
    }
    if (!this.#draft.dirty && !this.#reviewDirty && !this.#uncertain) { this.close(0); return; }
    this.#show('quit', 'Unsaved changes. Choose Save, Discard or Cancel.', ['Save', 'Discard', 'Cancel'], 2);
  }
  #requestReload(confirmed = false) {
    if (this.#pending) { this.#status = 'Save in progress; retry reload when complete'; return; }
    if (this.#reloading) return;
    if (!confirmed && (this.#draft.dirty || this.#reviewDirty || this.#uncertain)) { this.#show('reload', 'Discard draft and reload?', ['Reload', 'Cancel'], 1); return; }
    this.#dismiss(); this.#reloading = true; this.#status = 'Reloading';
    const generation = this.#generation;
    let promise: Promise<Result<HostSnapshot>>;
    try { promise = Promise.resolve(this.#host.reload()); } catch { promise = Promise.resolve(fail('INVALID_GPDOC')); }
    void promise.then((result) => {
      if (this.#closed || this.#generation !== generation || !this.#reloading) return;
      this.#reloading = false;
      const checked = result?.ok === true ? prepareSessionSnapshot(result.value) : fail(fixedError(result, 'INVALID_GPDOC'));
      if (!checked.ok) { this.#error(checked.error.code); this.#changed(); return; }
      const created = createDraft(checked.value.text);
      if (!created.ok) { this.#error(created.error.code); this.#changed(); return; }
      const mode = checked.value.editable ? this.#draft.presentation : 'preview';
      const applied = applyCommand(created.value, { type: 'presentation', mode }, checked.value.policy);
      if (!applied.ok) { this.#error(applied.error.code); this.#changed(); return; }
      this.#document = checked.value; this.#revision = checked.value.revision; this.#draft = applied.value.draft; this.#generation++;
      const meta = checked.value.metadataView?.meta as any;
      this.#review = { comments: meta?.comments ?? { threads: {} }, suggestions: meta?.suggestions ?? { enabled: true, items: {} } };
      this.#reviewDirty = false; this.#suggestionBaseline = null;
      this.#key = resetKey(this.#key.keymap); this.#uncertain = null; this.#conflict = false; this.#query = ''; this.#status = 'Reloaded'; this.#changed();
    }, () => { if (!this.#closed && this.#generation === generation) { this.#reloading = false; this.#error('INVALID_GPDOC'); this.#changed(); } });
  }
  // @spec CLI-TERMINAL-158, CLI-TERMINAL-159, CLI-TERMINAL-160, CLI-TERMINAL-161, CLI-TERMINAL-162
  updateCollaboration(input: CollaborationState): Result<void> {
    try {
      if (this.#closed || !input || !['local', 'connecting', 'live', 'offline'].includes(input.status)
        || (input.role !== null && !['owner', 'editor', 'commenter', 'viewer'].includes(input.role)) || !Array.isArray(input.users) || input.users.length > 100) return fail('USAGE');
      const self = input.self == null ? null : input.self;
      if (self && (!validUnicode(self.userName) || self.userName.length > 128 || (self.userEmail != null && (!validUnicode(self.userEmail) || self.userEmail.length > 256)))) return fail('USAGE');
      const users = input.users.map((user) => {
        if (!user || !validUnicode(user.clientId) || !validUnicode(user.userName) || user.clientId.length > 256 || user.userName.length > 128
          || (user.userEmail != null && (!validUnicode(user.userEmail) || user.userEmail.length > 256))) throw 0;
        const bound = (value: number) => Number.isSafeInteger(value) ? Math.max(0, Math.min(this.#draft.text.length, value)) : 0;
        return Object.freeze({ clientId: user.clientId, userName: user.userName, userEmail: user.userEmail ?? null,
          cursor: user.cursor ? Object.freeze({ offset: bound(user.cursor.offset) }) : null,
          selection: user.selection ? Object.freeze({ anchor: bound(user.selection.anchor), head: bound(user.selection.head) }) : null });
      });
      this.#collaboration = Object.freeze({ status: input.status, role: input.role, self: self ? Object.freeze({ userName: self.userName, userEmail: self.userEmail ?? null }) : null, users: Object.freeze(users) });
      this.#changed(); return ok(undefined);
    } catch { return fail('USAGE'); }
  }
  applyRemoteText(text: string): Result<void> {
    try {
      if (!validUnicode(text) || Buffer.byteLength(text) > 1048576) return fail('INVALID_ENCODING');
      if (text === this.#draft.text) return ok(undefined);
      const previous = this.#draft.text; let prefix = 0, oldEnd = previous.length, nextEnd = text.length;
      while (prefix < oldEnd && prefix < nextEnd && previous[prefix] === text[prefix]) prefix++;
      while (oldEnd > prefix && nextEnd > prefix && previous[oldEnd - 1] === text[nextEnd - 1]) { oldEnd--; nextEnd--; }
      const map = (offset: number) => offset <= prefix ? offset : offset >= oldEnd ? Math.max(prefix, offset + nextEnd - oldEnd) : nextEnd;
      const created = createDraft(text); if (!created.ok) return created;
      const versioned = sealDraft({ ...created.value, version: this.#draft.version + 1 });
      let next = applyCommand(versioned, { type: 'presentation', mode: this.#draft.presentation }, this.#document.policy); if (!next.ok) return next;
      if (next.value.draft.presentation === 'split' && this.#draft.focus === 'preview') { next = applyCommand(next.value.draft, { type: 'focus' }, this.#document.policy); if (!next.ok) return next; }
      const offsets = sourceOffsets(text);
      const selected = applyCommand(next.value.draft, { type: 'select', anchor: snap(offsets, map(this.#draft.anchor)), head: snap(offsets, map(this.#draft.head)) }, this.#document.policy); if (!selected.ok) return selected;
      this.#draft = selected.value.draft; this.#status = 'Remote edits applied'; this.#changed(); return ok(undefined);
    } catch { return fail('INVALID_GPDOC'); }
  }
  applyRemoteReview(event: { type: string; data?: Record<string, any> }): Result<void> {
    try {
      if (!event || typeof event.type !== 'string' || !event.data || typeof event.data !== 'object') return fail('USAGE');
      if (event.type === 'offline_recovery') {
        if (!validUnicode(event.data.serverText) || !validUnicode(event.data.localText) || event.data.serverText !== this.#draft.text
          || Buffer.byteLength(event.data.localText) > 1048576) return fail('INVALID_GPDOC');
        const derived = deriveReviewSuggestions(event.data.serverText, event.data.localText, `offline-${this.#generation}-${++this.#reviewSequence}`);
        if (!derived.ok) return derived;
        this.#review = { ...this.#review, suggestions: { enabled: true, items: { ...(this.#review.suggestions?.items ?? {}), ...derived.value.items } } };
        this.#reviewDirty = Object.keys(derived.value.items).length > 0;
        this.#status = this.#reviewDirty ? 'Offline edits retained as suggestions after permission change.' : 'Live document reconciled.';
        this.#changed(); return ok(undefined);
      }
      const encoded = JSON.stringify(event.data); if (Buffer.byteLength(encoded) > 1048576) return fail('INVALID_GPDOC');
      const data = JSON.parse(encoded), bounded = (value: any, key: string) => value && typeof value === 'object' && !Array.isArray(value)
        && value[key] && typeof value[key] === 'object' && !Array.isArray(value[key]) && Object.keys(value[key]).length <= 500;
      const review = data.review;
      if (review && bounded(review.comments, 'threads') && bounded(review.suggestions, 'items')) this.#review = review;
      else if (event.type.startsWith('suggestion_') && data.items && typeof data.items === 'object' && !Array.isArray(data.items) && Object.keys(data.items).length <= 500)
        this.#review = { ...this.#review, suggestions: { ...this.#review.suggestions, items: data.items } };
      else if (event.type.startsWith('comment_') && bounded(data.comments, 'threads'))
        this.#review = { ...this.#review, comments: data.comments };
      else if (event.type.startsWith('comment_')) {
        const threads = { ...(this.#review.comments?.threads ?? {}) }, thread = data.threadId ? threads[data.threadId] : null;
        if (event.type === 'comment_thread_create' && data.thread?.id && typeof data.thread === 'object' && Object.keys(threads).length < 500) threads[data.thread.id] = data.thread;
        else if (event.type === 'comment_add' && thread && data.comment?.id) {
          const comments = Array.isArray(thread.comments) ? thread.comments : [];
          if (!comments.some((comment: any) => comment?.id === data.comment.id) && comments.length < 500) threads[data.threadId] = { ...thread, comments: [...comments, data.comment] };
        } else if (event.type === 'comment_edit' && thread && data.commentId && data.comment) threads[data.threadId] = { ...thread, comments: (thread.comments ?? []).map((comment: any) => comment?.id === data.commentId ? { ...comment, ...data.comment } : comment) };
        else if ((event.type === 'comment_resolve' || event.type === 'comment_unresolve') && thread) threads[data.threadId] = { ...thread, resolved: event.type === 'comment_resolve' };
        else if (event.type === 'comment_delete' && thread) delete threads[data.threadId];
        else return ok(undefined);
        this.#review = { ...this.#review, comments: { ...this.#review.comments, threads } };
      } else return ok(undefined);
      this.#reviewDirty = false; this.#status = 'Remote review changes applied'; this.#changed(); return ok(undefined);
    } catch { return fail('INVALID_GPDOC'); }
  }
  confirmCollaborativeState(text: string, review = false): Result<void> {
    if (!validUnicode(text) || text !== this.#draft.text || typeof review !== 'boolean') return fail('USAGE');
    const confirmed = applyCommand(this.#draft, { type: 'confirmedSave', text }, this.#document.policy); if (!confirmed.ok) return confirmed;
    this.#draft = confirmed.value.draft; if (review) this.#reviewDirty = false;
    this.#status = 'Live changes synchronized'; this.#changed(); return ok(undefined);
  }
  #openPresence() {
    const users = this.#collaboration.users;
    if (this.#collaboration.status === 'local') { this.#status = 'This document is not in a live collaboration room.'; return; }
    if (!users.length) { this.#status = 'No active collaborators.'; return; }
    this.#show('presence', `Presence\n\n${users.map((user, index) => `${index + 1}. ${user.userName}`).join('\n')}`, users.map((user) => user.userName));
  }
  #promptInput(command: Command) {
    const prompt = this.#prompt; if (!prompt) return;
    if (command.type === 'promptText') {
      if (!validUnicode(command.text) || !['search', 'ex', 'comment', 'lineSuggestion'].includes(prompt.kind)) return;
      if (prompt.kind === 'lineSuggestion' && /[\r\n]/.test(command.text)) { this.#error('INPUT_REJECTED'); return; }
      const text = prompt.text.slice(0, prompt.selected) + command.text + prompt.text.slice(prompt.selected);
      if (Buffer.byteLength(text) > 1048576 || graphemeOffsets(text).length > (prompt.kind === 'search' ? 257 : prompt.kind === 'ex' ? 17 : 65537)) { this.#error('INPUT_REJECTED'); return; }
      this.#prompt = Object.freeze({ ...prompt, text, selected: prompt.selected + command.text.length }); return;
    }
    const key = command.key;
    if (key === 'f2' && prompt.kind === 'help') { this.#cycleKeymap(); return; }
    if (key === 'escape') {
      if (prompt.kind === 'comment') { this.#commentLine = null; this.#editingComment = null; this.#commentThreadId = null; }
      if (prompt.kind === 'lineSuggestion') this.#lineSuggestion = null;
      this.#dismiss(); return;
    }
    if (prompt.kind === 'search' || prompt.kind === 'ex' || prompt.kind === 'comment' || prompt.kind === 'lineSuggestion') {
      const offsets = graphemeOffsets(prompt.text), position = Math.max(0, offsets.indexOf(prompt.selected));
      if (key === 'left') this.#prompt = Object.freeze({ ...prompt, selected: offsets[Math.max(0, position - 1)] });
      else if (key === 'right') this.#prompt = Object.freeze({ ...prompt, selected: offsets[Math.min(offsets.length - 1, position + 1)] });
      else if (key === 'home') this.#prompt = Object.freeze({ ...prompt, selected: 0 });
      else if (key === 'end') this.#prompt = Object.freeze({ ...prompt, selected: prompt.text.length });
      else if (key === 'backspace' && position > 0) this.#prompt = Object.freeze({ ...prompt, text: prompt.text.slice(0, offsets[position - 1]) + prompt.text.slice(prompt.selected), selected: offsets[position - 1] });
      else if (key === 'delete' && position < offsets.length - 1) this.#prompt = Object.freeze({ ...prompt, text: prompt.text.slice(0, prompt.selected) + prompt.text.slice(offsets[position + 1]) });
      else if (key === 'enter') {
        this.#dismiss();
        if (prompt.kind === 'search') { this.#query = prompt.text; this.#search(this.#searchDirection); }
        else if (prompt.kind === 'comment') this.#commitComment(prompt.text);
        else if (prompt.kind === 'lineSuggestion') this.#commitLineSuggestion(prompt.text);
        else { const parsed = interpretKey({ type: 'ex', text: prompt.text }, this.#key); if (parsed.ok) this.command(parsed.value.command); }
      } else if (typeof key === 'string' && graphemeOffsets(key).length === 2) this.#promptInput({ type: 'promptText', text: key });
      return;
    }
    if (prompt.kind === 'help' || prompt.kind === 'metadata') {
      if (key === 'enter') {
        this.#dismiss();
        if (prompt.kind === 'help' && prompt.selected === 1 && !this.#small) this.#show('metadata', 'Metadata (read-only)');
        if (prompt.kind === 'help' && prompt.selected === 2 && !this.#small) this.#requestReload();
      }
      else if (prompt.kind === 'help' && ['left', 'right', 'tab'].includes(key)) this.#prompt = Object.freeze({ ...prompt, selected: (prompt.selected + (key === 'left' ? 2 : 1)) % 3 });
      else if (['up', 'down', 'pageUp', 'pageDown'].includes(key)) this.#prompt = Object.freeze({ ...prompt, offset: Math.min(50000, Math.max(0, prompt.offset + (key === 'up' ? -1 : key === 'pageUp' ? -10 : key === 'down' ? 1 : 10))) });
      return;
    }
    if (prompt.kind === 'review') {
      if (['left', 'up', 'right', 'down', 'tab'].includes(key)) {
        const step = key === 'left' || key === 'up' ? -1 : 1;
        this.#prompt = Object.freeze({ ...prompt, selected: (prompt.selected + step + prompt.choices.length) % prompt.choices.length }); return;
      }
      if (key !== 'enter') return;
      const choice = prompt.choices[prompt.selected]; this.#dismiss();
      if (choice === 'Add comment') { this.#commentThreadId = null; this.#commentLine = null; this.#editingComment = null; this.#show('comment', 'Add comment'); }
      else if (choice === 'View thread') this.#openThread();
      else if (choice === 'Review suggestion') this.#openSuggestion();
      else if (choice.includes('suggestions')) this.#toggleSuggestions();
      return;
    }
    if (prompt.kind === 'presence') {
      if (['left', 'up', 'right', 'down', 'tab'].includes(key)) {
        const step = key === 'left' || key === 'up' ? -1 : 1;
        this.#prompt = Object.freeze({ ...prompt, selected: (prompt.selected + step + prompt.choices.length) % prompt.choices.length }); return;
      }
      if (key !== 'enter') return;
      const user = this.#collaboration.users[prompt.selected]; this.#dismiss();
      const offset = user?.cursor?.offset ?? user?.selection?.head;
      if (!Number.isSafeInteger(offset)) { this.#status = 'Collaborator location is unavailable.'; return; }
      const selected = applyCommand(this.#draft, { type: 'select', anchor: offset, head: offset }, this.#document.policy);
      if (selected.ok) { this.#draft = selected.value.draft; this.#status = `Following ${user.userName}.`; }
      return;
    }
    if (prompt.kind === 'thread' || prompt.kind === 'suggestion') {
      if (['left', 'up', 'right', 'down', 'tab'].includes(key)) {
        const step = key === 'left' || key === 'up' ? -1 : 1;
        this.#prompt = Object.freeze({ ...prompt, selected: (prompt.selected + step + prompt.choices.length) % prompt.choices.length }); return;
      }
      if (key !== 'enter') return;
      const choice = prompt.choices[prompt.selected]; this.#dismiss();
      if (prompt.kind === 'thread') {
        if (choice === 'Reply') { this.#commentThreadId = this.#activeThreadId; this.#commentLine = null; this.#editingComment = null; this.#show('comment', 'Reply to comment thread'); }
        else if (choice === 'Resolve' || choice === 'Reopen') this.#setThreadResolved(choice === 'Resolve');
      } else if (choice === 'Accept' || choice === 'Reject') this.#reviewSuggestion(choice.toLowerCase() as 'accept' | 'reject');
      return;
    }
    if (['left', 'up', 'right', 'down', 'tab'].includes(key)) {
      const step = key === 'left' || key === 'up' ? -1 : 1;
      this.#prompt = Object.freeze({ ...prompt, selected: (prompt.selected + step + prompt.choices.length) % prompt.choices.length }); return;
    }
    if (key !== 'enter') return;
    const choice = prompt.choices[prompt.selected];
    if (prompt.kind === 'image') this.#settleImage(choice === 'Load');
    this.#dismiss();
    if (prompt.kind === 'quit') { if (choice === 'Save') this.#requestQuit('saveQuit'); else if (choice === 'Discard') { if (this.#pending) this.#requestQuit('quit'); else this.close(0); } }
    else if (prompt.kind === 'reload' && choice === 'Reload') this.#requestReload(true);
    else if (prompt.kind === 'conflict' && choice === 'Reload') this.#requestReload();
    else if (prompt.kind === 'uncertain') {
      if (choice === 'Reload') this.#requestReload();
      else if (choice === 'Verify' && this.#uncertain) this.#beginSave(this.#uncertain);
    }
  }
  #search(direction: number, repeat = false) {
    if (!this.#query) { this.#status = 'No search query. Open Search first.'; return; }
    if (![1, -1].includes(direction)) return;
    const offset = repeat && direction === -1 ? Math.min(this.#draft.anchor, this.#draft.head) : this.#draft.head;
    const found = findLiteral(this.#draft.text, this.#query, offset, direction);
    if (!found.ok || !found.value.match) { this.#status = 'No matching text'; return; }
    const { start, end } = found.value.match;
    const selected = applyCommand(this.#draft, { type: 'select', anchor: start, head: end }, this.#document.policy);
    if (selected.ok) this.#draft = selected.value.draft;
    this.#status = found.value.wrapped ? 'Search wrapped' : 'Match found';
  }
  // @spec CLI-TERMINAL-148, CLI-TERMINAL-149, CLI-TERMINAL-150, CLI-TERMINAL-153, CLI-TERMINAL-154, CLI-TERMINAL-155
  #openReview() {
    const threadIds = Object.keys(this.#review.comments?.threads ?? {}), suggestionIds = Object.keys(this.#review.suggestions?.items ?? {});
    const threads = threadIds.length, suggestions = suggestionIds.length;
    if (!this.#document.reviewable || this.#collaboration.status !== 'local' && this.#collaboration.role === 'viewer') {
      this.#show('review', 'Review is read-only. Comments and suggestions require a host with review support.', ['Close']); return;
    }
    this.#show('review', `Review\n\n${threads} comment thread(s) | ${suggestions} suggestion(s)`,
      ['Add comment', ...(threads ? ['View thread'] : []), this.#suggestionBaseline === null ? 'Record suggestions' : 'Save suggestions',
        ...(suggestions ? ['Review suggestion'] : []), 'Close']);
  }
  #currentLine() {
    const row = lineAt(this.#draft.lines, this.#draft.head), start = this.#draft.lines[row], rawEnd = this.#draft.lines[row + 1] ?? this.#draft.text.length;
    const end = rawEnd > start && this.#draft.text[rawEnd - 1] === '\n' ? rawEnd - (this.#draft.text[rawEnd - 2] === '\r' ? 2 : 1) : rawEnd;
    return { row, lineNumber: row + 1, start, end, content: this.#draft.text.slice(start, end) };
  }
  #directReviewAllowed() {
    if (!this.#document.reviewable || this.#collaboration.status !== 'local' && this.#collaboration.role === 'viewer') {
      this.#show('review', 'Review is read-only. Comments and suggestions require a host with review support.', ['Close']); return false;
    }
    if (this.#draft.presentation === 'preview' || this.#draft.focus === 'preview') { this.#status = 'Current-line review requires source focus.'; return false; }
    if (this.#pending) { this.#status = 'Save in progress; retry current-line review when complete.'; return false; }
    return true;
  }
  // @spec CLI-TERMINAL-154, CLI-TERMINAL-153
  #openLineComment() {
    if (!this.#directReviewAllowed()) return;
    const line = this.#currentLine(), threads = Object.values(this.#review.comments?.threads ?? {}).filter((thread: any) => thread?.resolved !== true && thread?.position?.lineNumber === line.lineNumber);
    const editable = threads.flatMap((thread: any) => {
      const latest = Array.isArray(thread.comments) ? thread.comments.at(-1) : null;
      return latest?.author?.userId === 'opendoc-cli-user' && typeof latest.id === 'string' && typeof latest.text === 'string' ? [{ thread, latest }] : [];
    });
    if (editable.length > 1) { this.#error('INPUT_REJECTED'); return; }
    this.#commentThreadId = null; this.#commentLine = { start: line.start, end: line.end };
    this.#editingComment = editable.length ? { threadId: editable[0].thread.id, commentId: editable[0].latest.id } : null;
    this.#show('comment', `${editable.length ? 'Edit' : 'Add'} comment on line ${line.lineNumber}`, [], undefined, editable[0]?.latest.text ?? '');
  }
  // @spec CLI-TERMINAL-155, CLI-TERMINAL-153
  #openLineSuggestion() {
    if (!this.#directReviewAllowed()) return;
    const line = this.#currentLine(), original = projectedLine(line.content);
    if (!original) { this.#error('INPUT_REJECTED'); return; }
    const matches = Object.values(this.#review.suggestions?.items ?? {}).filter((item: any) => item?.lineNumber === line.lineNumber) as any[];
    if (matches.length > 1) { this.#error('INPUT_REJECTED'); return; }
    const existing = matches[0];
    if (existing && (existing.oldContent !== original || !validUnicode(existing.newContent) || !['modified', 'deleted'].includes(existing.changeType))) { this.#error('REVIEW_SUGGESTION_STALE'); return; }
    this.#lineSuggestion = { lineNumber: line.lineNumber };
    this.#show('lineSuggestion', `${existing ? 'Edit' : 'Add'} suggestion on line ${line.lineNumber}`, [], undefined, existing?.newContent ?? original);
  }
  #commitLineSuggestion(text: string) {
    const target = this.#lineSuggestion; this.#lineSuggestion = null;
    if (!target) { this.#error('INPUT_REJECTED'); return; }
    const operationId = `${Date.now()}-${++this.#reviewSequence}`;
    const changed = upsertLineSuggestion({ suggestions: this.#review.suggestions, source: this.#draft.text, lineNumber: target.lineNumber, newContent: text, operationId });
    if (!changed.ok) { this.#error(changed.error.code); return; }
    this.#review = { ...this.#review, suggestions: changed.value.suggestions }; this.#reviewDirty = true;
    this.#status = `${changed.value.suggestionId ? 'Suggestion updated' : 'Suggestion removed'}. Save to persist review changes.`;
  }
  #commitComment(text: string) {
    const operationId = `${Date.now()}-${++this.#reviewSequence}`;
    const now = new Date().toISOString();
    const added = this.#editingComment
      ? editReviewComment({ comments: this.#review.comments, ...this.#editingComment, commentText: text, now })
      : addReviewComment({ comments: this.#review.comments, text: this.#draft.text, anchor: this.#commentLine?.start ?? this.#draft.anchor, head: this.#commentLine?.end ?? this.#draft.head,
        commentText: text, now, operationId, ...(this.#commentThreadId ? { threadId: this.#commentThreadId } : {}) });
    if (!added.ok) { this.#error(added.error.code); return; }
    const edited = !!this.#editingComment;
    this.#review = { ...this.#review, comments: added.value.comments }; this.#reviewDirty = true; this.#commentThreadId = null; this.#commentLine = null; this.#editingComment = null;
    this.#status = `Comment ${edited ? 'updated' : 'added'}. Save to persist review changes.`;
  }
  #toggleSuggestions() {
    if (this.#suggestionBaseline === null) { this.#suggestionBaseline = this.#draft.text; this.#status = 'Recording suggestions. Edit normally, then open Review and Save suggestions.'; return; }
    const operationId = `${Date.now()}-${++this.#reviewSequence}`;
    const derived = deriveReviewSuggestions(this.#suggestionBaseline, this.#draft.text, operationId);
    if (!derived.ok) { this.#error(derived.error.code); return; }
    this.#review = { ...this.#review, suggestions: { enabled: true, items: { ...(this.#review.suggestions?.items ?? {}), ...derived.value.items } } };
    this.#suggestionBaseline = null; this.#reviewDirty = true;
    this.#status = `${Object.keys(derived.value.items).length} suggestion(s) recorded. Save to persist review changes.`;
  }
  #openThread() {
    const id = Object.keys(this.#review.comments?.threads ?? {})[0], thread = id ? this.#review.comments.threads[id] : null;
    if (!id || !thread) { this.#status = 'No comment threads.'; return; }
    this.#activeThreadId = id;
    const posts = Array.isArray(thread.comments) ? thread.comments : [], latest = posts.at(-1)?.text ?? '';
    this.#show('thread', `Comment thread at line ${thread.position?.lineNumber ?? '?'}\n\n${latest}`, ['Reply', thread.resolved ? 'Reopen' : 'Resolve', 'Close']);
  }
  #setThreadResolved(resolved: boolean) {
    if (this.#collaboration.status !== 'local' && !['owner', 'editor'].includes(this.#collaboration.role ?? '')) { this.#status = 'Your collaboration role cannot resolve comment threads.'; return; }
    const id = this.#activeThreadId, current = id ? this.#review.comments?.threads?.[id] : null;
    if (!id || !current) { this.#status = 'No comment thread selected.'; return; }
    const now = new Date().toISOString(), threads = { ...this.#review.comments.threads,
      [id]: { ...current, resolved, resolvedBy: resolved ? { userId: 'opendoc-cli-user', name: 'OpenDoc CLI User' } : null, resolvedAt: resolved ? now : null, updatedAt: now } };
    const values = Object.values(threads) as any[];
    this.#review = { ...this.#review, comments: { ...this.#review.comments, threads, metadata: { ...(this.#review.comments.metadata ?? {}),
      resolvedComments: values.filter(thread => thread.resolved === true).length } } };
    this.#reviewDirty = true; this.#status = resolved ? 'Comment thread resolved.' : 'Comment thread reopened.';
  }
  #openSuggestion() {
    const id = Object.keys(this.#review.suggestions?.items ?? {})[0], suggestion = id ? this.#review.suggestions.items[id] : null;
    if (!id || !suggestion) { this.#status = 'No pending suggestions.'; return; }
    this.#activeSuggestionId = id;
    this.#show('suggestion', `Suggestion line ${suggestion.lineNumber} (${suggestion.changeType})\n\n- ${suggestion.oldContent}\n+ ${suggestion.newContent}`, ['Accept', 'Reject', 'Close']);
  }
  #reviewSuggestion(action: 'accept' | 'reject') {
    if (this.#collaboration.status !== 'local' && !['owner', 'editor'].includes(this.#collaboration.role ?? '')) { this.#status = 'Your collaboration role cannot accept or reject suggestions.'; return; }
    const id = this.#activeSuggestionId, suggestion = id ? this.#review.suggestions?.items?.[id] : null;
    if (!id || !suggestion) { this.#status = 'No pending suggestion selected.'; return; }
    const changed = applyReviewSuggestion(this.#draft.text, suggestion, action);
    if (!changed.ok) { this.#error(changed.error.code); return; }
    const applied = applyCommand(this.#draft, { type: 'replace', start: 0, end: this.#draft.text.length, text: changed.value, time: Date.now() }, this.#document.policy);
    if (!applied.ok) { this.#error(applied.error.code); return; }
    const items = { ...this.#review.suggestions.items }; delete items[id];
    this.#draft = applied.value.draft; this.#review = { ...this.#review, suggestions: { ...this.#review.suggestions, items } };
    this.#reviewDirty = true; this.#status = `Suggestion ${action === 'accept' ? 'accepted' : 'rejected'}. Save to persist changes.`;
  }
  close(exitCode = 0): Result<void> {
    if (![0, 1, 129, 130, 143].includes(exitCode)) return fail('USAGE');
    if (this.#closed) return ok(undefined);
    this.#closed = true; this.#exitCode = exitCode; this.#queued = false; this.#quitWaiting = null; this.#dismiss();
    this.emit('close', Object.freeze({ exitCode })); return ok(undefined);
  }
}
export type { SessionController };
