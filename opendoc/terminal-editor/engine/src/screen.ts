import { EventEmitter } from 'node:events';
import { fail, ok, validUnicode, type Result } from './errors.js';
import { printable, displaySegments } from './unicode.js';
import { colorParameters } from './theme.js';
import type { SyntaxStyle } from './syntax.js';
type Style = 'text' | 'heading' | 'strong' | 'emphasis' | 'strike' | 'code' | 'muted' | 'link' | 'quote' | 'selected' | 'chrome' | SyntaxStyle;
export type ScreenCell = { text: string; style: Style; continuation?: boolean; foreground?: string; background?: string; selected?: boolean };
export type ScreenFrame = { width: number; height: number; rows: ScreenCell[][]; cursor: { row: number; column: number } | null; version: number; generation: number; mode: 'edit' | 'split' | 'preview'; color: boolean; colorDepth: 4 | 8 | 24; foreground: string; background: string; unpositionedNotice?: 'size' };
type FrameInput = Omit<ScreenFrame, 'foreground' | 'background'> & { foreground?: string; background?: string };
type Output = { write: (text: string, callback?: (error?: Error | null) => void) => boolean; on: (event: string, listener: (...args: any[]) => void) => any; off: (event: string, listener: (...args: any[]) => void) => any; destroyed?: boolean };
const issued = new WeakSet<ScreenFrame>();
const encodedRows = new WeakMap<ScreenFrame, string[]>();
const styles: Record<Style, number> = { text: 0, heading: 1, strong: 1, emphasis: 3, strike: 9, code: 0, muted: 2, link: 4, quote: 2, selected: 7, chrome: 7, 'code-keyword': 1, 'code-string': 0, 'code-number': 0, 'code-comment': 0 };
const validColor = (value: unknown): value is string => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const enter = '\u001b[?1049h\u001b[?2004h\u001b[?25l', leave = '\u001b[?2004l\u001b[0m\u001b[?25h\u001b[?1049l';

// @spec CLI-TERMINAL-068, CLI-TERMINAL-074, CLI-TERMINAL-075, CLI-TERMINAL-076
export function createScreenFrame(input: FrameInput): Result<ScreenFrame> {
  try {
    if (!input || !Number.isInteger(input.width) || input.width < 0 || input.width > 240 || !Number.isInteger(input.height) || input.height < 0 || input.height > 120
      || !Array.isArray(input.rows) || input.rows.length > input.height || !Number.isSafeInteger(input.version) || input.version < 0 || !Number.isSafeInteger(input.generation) || input.generation < 0
      || !['edit', 'split', 'preview'].includes(input.mode) || typeof input.color !== 'boolean' || ![4, 8, 24].includes(input.colorDepth)
      || (input.foreground !== undefined && !validColor(input.foreground)) || (input.background !== undefined && !validColor(input.background))
      || (input.unpositionedNotice !== undefined && input.unpositionedNotice !== 'size')) return fail('USAGE');
    if (input.cursor !== null && (!input.cursor || !Number.isInteger(input.cursor.row) || input.cursor.row < 0 || input.cursor.row >= input.height
      || !Number.isInteger(input.cursor.column) || input.cursor.column < 0 || input.cursor.column >= input.width)) return fail('USAGE');
    let total = 0;
    const rows: ScreenCell[][] = [];
    for (const source of input.rows) {
      if (!Array.isArray(source) || source.length > input.width) return fail('USAGE');
      const row: ScreenCell[] = [];
      for (const cell of source) {
        if (!cell || !validUnicode(cell.text) || typeof cell.style !== 'string' || !Object.hasOwn(styles, cell.style)
          || (cell.foreground !== undefined && !validColor(cell.foreground)) || (cell.background !== undefined && !validColor(cell.background))
          || (cell.continuation !== undefined && typeof cell.continuation !== 'boolean') || (cell.selected !== undefined && typeof cell.selected !== 'boolean')) return fail('USAGE');
        total += Buffer.byteLength(cell.text); if (total > 2 * 1048576) return fail('RENDER_LIMIT');
        if (cell.continuation) { if (cell.text !== '') return fail('USAGE'); continue; }
        for (const segment of displaySegments(cell.text)) {
          const visible = printable(segment, row.length), expanded = visible.width > 2 || segment === '\t';
          for (const text of expanded ? [...visible.text] : [visible.text]) {
            const width = expanded ? 1 : visible.width;
            if (row.length + width > input.width) break;
            const clean: ScreenCell = { text, style: cell.style, selected: cell.selected, foreground: cell.foreground, background: cell.background };
            row.push(Object.freeze(clean));
            if (width === 2) row.push(Object.freeze({ ...clean, text: '', continuation: true }));
          }
          if (row.length >= input.width) break;
        }
      }
      Object.freeze(row); rows.push(row);
    }
    while (rows.length < input.height) rows.push(Object.freeze([]) as unknown as ScreenCell[]);
    Object.freeze(rows);
    const frame: ScreenFrame = { width: input.width, height: input.height, rows, cursor: input.cursor ? Object.freeze({ row: input.cursor.row, column: input.cursor.column }) : null,
      version: input.version, generation: input.generation, mode: input.mode, color: input.color, colorDepth: input.colorDepth,
      foreground: input.foreground ?? '#e5e7eb', background: input.background ?? '#18212b', unpositionedNotice: input.unpositionedNotice };
    Object.freeze(frame); issued.add(frame); return ok(frame);
  } catch { return fail('USAGE'); }
}
function cellStyle(cell: ScreenCell, frame: ScreenFrame): string {
  const parameters = [0, cell.selected ? 7 : styles[cell.style]];
  if (frame.color) parameters.push(...colorParameters(cell.foreground ?? frame.foreground, frame.colorDepth), ...colorParameters(cell.background ?? frame.background, frame.colorDepth, true));
  return '\u001b[' + parameters.join(';') + 'm';
}
function styledRow(row: ScreenCell[], frame: ScreenFrame): string {
  let previous = '', output = '';
  let end = row.length;
  const tail = row.at(-1);
  if (row.length === frame.width && tail?.text === ' ' && tail.style === 'text' && !tail.selected) {
    const fill = cellStyle(tail, frame);
    while (end > 0) {
      const cell = row[end - 1];
      if (cell.text !== ' ' || cell.style !== 'text' || cell.selected || cellStyle(cell, frame) !== fill) break;
      end--;
    }
    // ECH preserves the visible background without writing padding through
    // the right margin. Bound it even when the physical terminal is wider.
    output = fill + `\u001b[${frame.width}X`; previous = fill;
  }
  for (let index = 0; index < end; index++) {
    const cell = row[index];
    if (cell.continuation) continue;
    const style = cellStyle(cell, frame);
    if (style !== previous) { output += style; previous = style; }
    output += cell.text;
  }
  return output;
}
function encodeFrame(previous: ScreenFrame | null, next: ScreenFrame): string {
  const lines = (frame: ScreenFrame) => {
    let rows = encodedRows.get(frame);
    if (!rows) { rows = frame.rows.map((row) => styledRow(row, frame)); encodedRows.set(frame, rows); }
    return rows;
  };
  const nextRows = lines(next), previousRows = previous ? lines(previous) : null;
  const reset = !previous || previous.width !== next.width || previous.height !== next.height;
  let output = '\u001b[?25l' + (reset ? '\u001b[H\u001b[2J' : '');
  if (next.unpositionedNotice === 'size') output += '\u001b[H\u001b[0mTerminal size unavailable. Ctrl+S save, Ctrl+Q quit, Ctrl+G help.';
  else for (let row = 0; row < next.height; row++) {
    const line = nextRows[row];
    if (!reset && previousRows && line === previousRows[row]) continue;
    output += `\u001b[${row + 1};1H\u001b[0m\u001b[2K` + line;
  }
  output += '\u001b[0m';
  if (next.cursor) output += `\u001b[${next.cursor.row + 1};${next.cursor.column + 1}H\u001b[?25h`;
  return output;
}

// @spec CLI-TERMINAL-059, CLI-TERMINAL-060, CLI-TERMINAL-068, CLI-TERMINAL-069, CLI-TERMINAL-143
export class ScreenWriter extends EventEmitter {
  #output: Output;
  #active = false;
  #failed = false;
  #disposed = false;
  #blocked = false;
  #writing = false;
  #epoch = 0;
  #pendingWrites = 0;
  #detachScheduled = false;
  #restoring: Promise<Result<void>> | null = null;
  #inflight: ScreenFrame | null = null;
  #accepted: ScreenFrame | null = null;
  #desired: ScreenFrame | null = null;
  constructor(output: Output) { super(); this.#output = output; output.on('drain', this.#drain); output.on('error', this.#error); }
  get pendingFrames() { return this.#inflight || (this.#desired && this.#desired !== this.#accepted) ? 1 : 0; }
  get mappingFrame() { return this.#active && !this.#failed && !this.#inflight && this.#accepted === this.#desired ? this.#accepted : null; }
  enter(): Result<void> {
    if (this.#failed || this.#disposed) return fail('TTY_LOST');
    if (this.#active) return ok(undefined);
    this.#active = true; this.#epoch++;
    this.#blocked = this.#write(enter) === false;
    return this.#failed ? fail('TTY_LOST') : ok(undefined);
  }
  submit(frame: ScreenFrame): Result<void> {
    if (!issued.has(frame)) return fail('USAGE');
    if (!this.#active || this.#failed || this.#disposed) return fail('TTY_LOST');
    this.#desired = frame; this.#pump(); return this.#failed ? fail('TTY_LOST') : ok(undefined);
  }
  #pump() {
    if (!this.#active || this.#blocked || this.#writing || this.#inflight || this.#failed || !this.#desired || this.#desired === this.#accepted) return;
    const frame = this.#desired, epoch = this.#epoch; this.#inflight = frame; this.#writing = true;
    try {
      const ready = this.#write(encodeFrame(this.#accepted, frame), (error) => {
        if (error) { this.#error(); return; }
        if (!this.#active || this.#disposed || this.#failed || this.#epoch !== epoch || this.#inflight !== frame) return;
        this.#inflight = null; this.#accepted = frame; this.emit('flushed', frame); this.#pump();
      });
      this.#blocked = ready === false;
    } catch { this.#error(); }
    this.#writing = false; this.#pump();
  }
  #drain = () => { if (!this.#failed && !this.#disposed) { this.#blocked = false; this.#pump(); } };
  #write(text: string, complete?: (error?: Error | null) => void): boolean {
    this.#pendingWrites++;
    let settled = false;
    const done = (error?: Error | null) => {
      if (settled) return; settled = true; this.#pendingWrites--;
      if (error) this.#error();
      try { complete?.(error); } catch { this.#error(); }
      this.#detach();
      if (!this.#pendingWrites) this.emit('settled');
    };
    try { return this.#output.write(text, done); }
    catch { done(new Error('TTY_LOST')); return false; }
  }
  #detach() {
    if (!this.#disposed || this.#pendingWrites || this.#detachScheduled) return;
    this.#detachScheduled = true;
    // Node Writable emits error after invoking failed write callbacks. Retain
    // one owned guard until all queued writes and that emission have settled.
    setImmediate(() => { this.#detachScheduled = false; if (this.#disposed && !this.#pendingWrites) this.#output.off('error', this.#error); });
  }
  #error = () => {
    if (this.#failed || this.#disposed) return;
    this.#failed = true; this.leave(); this.emit('failure', fail('TTY_LOST'));
  };
  leave(): Result<void> {
    const active = this.#active; this.#active = false; this.#epoch++; this.#desired = null; this.#inflight = null; this.#accepted = null;
    if (active && !this.#output.destroyed) this.#write(leave);
    return ok(undefined);
  }
  // @spec CLI-TERMINAL-060, CLI-TERMINAL-063, CLI-TERMINAL-143
  restore(): Promise<Result<void>> {
    this.leave();
    if (!this.#pendingWrites) return Promise.resolve(this.#failed ? fail('TTY_LOST') : ok(undefined));
    if (this.#restoring) return this.#restoring;
    this.#restoring = new Promise((resolve) => {
      const done = (timeout = false) => {
        clearTimeout(timer); this.off('settled', settled);
        resolve(timeout || this.#failed ? fail('TTY_LOST') : ok(undefined));
      };
      const settled = () => done();
      const timer = setTimeout(() => done(true), 2000);
      this.on('settled', settled);
    }).then((result) => { this.#restoring = null; return result as Result<void>; });
    return this.#restoring;
  }
  dispose() {
    if (this.#disposed) return;
    this.leave(); this.#disposed = true; this.#output.off('drain', this.#drain); this.#detach();
  }
}
