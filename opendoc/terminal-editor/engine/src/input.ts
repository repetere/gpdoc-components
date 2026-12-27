import { fail, ok, type Result } from './errors.js';
import type { InputEvent } from './keymaps.js';
export type InputNotice = 'INPUT_REJECTED' | 'PASTE_TOO_LARGE' | 'INCOMPLETE_PASTE';
export type InputBatch = { events: InputEvent[]; notice: InputNotice | null; deadline: number | null };
const escape = '\u001b', pasteStart = escape + '[200~', pasteEnd = escape + '[201~', maxPaste = 1048576;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const key = (name: string, shift = false): InputEvent => shift ? { type: 'key', key: name, shift: true } : { type: 'key', key: name };
const sequences = new Map<string, InputEvent>();
for (const [suffix, name] of Object.entries({ A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end' })) {
  sequences.set(escape + '[' + suffix, key(name)); sequences.set(escape + 'O' + suffix, key(name)); sequences.set(escape + '[1;2' + suffix, key(name, true));
}
for (const [suffix, name] of Object.entries({ '1~': 'home', '7~': 'home', '4~': 'end', '8~': 'end', '3~': 'delete', '5~': 'pageUp', '6~': 'pageDown', '13~': 'f3', '14~': 'f4', '15~': 'f5', '17~': 'f6', '18~': 'f7', '19~': 'f8', '20~': 'f9', '21~': 'f10', '[D': 'f4', '[E': 'f5' })) sequences.set(escape + '[' + suffix, key(name));
sequences.set(escape + 'OS', key('f4')); sequences.set(escape + '[Z', key('tab', true));
sequences.set(escape + 'OQ', key('f2')); sequences.set(escape + '[12~', key('f2'));
sequences.set(escape + 'OR', key('f3'));
// @spec CLI-TERMINAL-036, CLI-TERMINAL-064
sequences.set(escape + 'b', key('wordLeft')); sequences.set(escape + 'f', key('wordRight'));
for (const modifier of [3, 5, 4, 6]) for (const [suffix, name] of [['D', 'wordLeft'], ['C', 'wordRight']]) {
  sequences.set(`${escape}[1;${modifier}${suffix}`, key(name!, modifier === 4 || modifier === 6));
}
const known = [...sequences.keys(), pasteStart];
const issued = new WeakSet<InputDecoder>();

// @spec CLI-TERMINAL-064, CLI-TERMINAL-065, CLI-TERMINAL-066, CLI-TERMINAL-067, CLI-TERMINAL-142, CLI-TERMINAL-147, CLI-TERMINAL-148, CLI-TERMINAL-154, CLI-TERMINAL-155, CLI-TERMINAL-160
// This state machine owns only bytes and protocol framing. It dispatches no
// editor commands and uses no timers, terminal output, filesystem or network.
export class InputDecoder {
  #escape = '';
  #escapeTime = 0;
  #unknown: '' | 'csi' | 'osc' = '';
  #oscEscape = false;
  #utf8: number[] = [];
  #expected = 0;
  #paste = false;
  #discard = false;
  #buffer: Buffer | null = null;
  #used = 0;
  #terminator = '';
  #pasteTime = 0;
  #time = 0;
  constructor() { issued.add(this); }
  get bufferedBytes() { return this.#used + this.#terminator.length + this.#escape.length + this.#utf8.length; }
  get discardingPaste() { return this.#paste && this.#discard; }
  #batch(events: InputEvent[] = [], notice: InputNotice | null = null): Result<InputBatch> {
    const deadline = this.#paste && !this.#discard ? this.#pasteTime + 5000 : this.#escape || this.#unknown ? this.#escapeTime + 50 : null;
    return ok({ events, notice, deadline });
  }
  expire(now: number): Result<InputBatch> {
    if (!Number.isFinite(now) || now < this.#time) return fail('USAGE'); this.#time = now;
    if (this.#paste && !this.#discard && now >= this.#pasteTime + 5000) {
      this.#discard = true; this.#buffer = null; this.#used = 0;
      return this.#batch([], 'INCOMPLETE_PASTE');
    }
    if ((this.#escape || this.#unknown) && now >= this.#escapeTime + 50) {
      const name = this.#escape === escape ? 'escape' : 'unknown'; this.#escape = ''; this.#unknown = ''; this.#oscEscape = false;
      return this.#batch([key(name)]);
    }
    return this.#batch();
  }
  feed(bytes: Uint8Array, now: number): Result<InputBatch> {
    if (!(bytes instanceof Uint8Array)) return fail('USAGE');
    const expired = this.expire(now); if (!expired.ok) return expired;
    const events = expired.value.events; let notice = expired.value.notice;
    const appendPaste = (byte: number) => {
      if (this.#discard) return;
      if (this.#used === maxPaste) { this.#discard = true; this.#buffer = null; this.#used = 0; notice = 'PASTE_TOO_LARGE'; return; }
      if (!this.#buffer) this.#buffer = Buffer.allocUnsafe(maxPaste);
      this.#buffer[this.#used++] = byte;
    };
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index], character = String.fromCharCode(byte);
      if (this.#paste) {
        this.#pasteTime = now; this.#terminator += character;
        while (!pasteEnd.startsWith(this.#terminator)) { appendPaste(this.#terminator.charCodeAt(0)); this.#terminator = this.#terminator.slice(1); }
        if (this.#terminator === pasteEnd) {
          if (!this.#discard) {
            try { events.push({ type: 'paste', text: utf8.decode(this.#buffer?.subarray(0, this.#used) ?? new Uint8Array()) }); }
            catch { notice = 'INPUT_REJECTED'; }
          }
          this.#paste = false; this.#discard = false; this.#buffer = null; this.#used = 0; this.#terminator = '';
        }
        continue;
      }
      if (this.#unknown) {
        if (this.#unknown === 'osc' && this.#oscEscape && byte !== 92) {
          this.#unknown = ''; this.#oscEscape = false; this.#escape = escape; this.#escapeTime = now; events.push(key('unknown')); index--; continue;
        }
        if (byte === 27) {
          this.#escapeTime = now;
          if (this.#unknown === 'osc') this.#oscEscape = true;
          else { this.#unknown = ''; this.#escape = escape; events.push(key('unknown')); }
          continue;
        }
        const complete = this.#unknown === 'csi' ? byte >= 0x40 && byte <= 0x7e : byte === 7 || (this.#oscEscape && byte === 92);
        this.#oscEscape = byte === 27;
        if (complete) { this.#unknown = ''; this.#oscEscape = false; events.push(key('unknown')); }
        continue;
      }
      if (this.#escape) {
        if (byte === 27 && this.#escape.length > 1) { this.#escape = escape; this.#escapeTime = now; events.push(key('unknown')); continue; }
        if (this.#escape === escape && character !== '[' && character !== 'O' && character !== ']') {
          const meta = sequences.get(escape + character);
          if (meta) { this.#escape = ''; events.push({ ...meta }); continue; }
          this.#escape = ''; events.push(key('escape')); index--; continue;
        }
        this.#escape += character;
        if (this.#escape === pasteStart) {
          this.#escape = ''; this.#paste = true; this.#discard = false; this.#pasteTime = now; continue;
        }
        const complete = sequences.get(this.#escape);
        if (complete) { events.push({ ...complete }); this.#escape = ''; continue; }
        if (this.#escape === escape + ']') { this.#unknown = 'osc'; this.#escape = ''; continue; }
        if (known.some((sequence) => sequence.startsWith(this.#escape))) continue;
        if ((byte >= 0x40 && byte <= 0x7e) || this.#escape.startsWith(escape + 'O')) { this.#escape = ''; events.push(key('unknown')); }
        else if (this.#escape.length > 64) { this.#unknown = 'csi'; this.#escape = ''; }
        continue;
      }
      if (this.#utf8.length) {
        if ((byte & 0xc0) !== 0x80) { this.#utf8 = []; this.#expected = 0; notice = 'INPUT_REJECTED'; index--; continue; }
        this.#utf8.push(byte);
        if (this.#utf8.length === this.#expected) {
          try { events.push(key(utf8.decode(Uint8Array.from(this.#utf8)))); } catch { notice = 'INPUT_REJECTED'; }
          this.#utf8 = []; this.#expected = 0;
        }
        continue;
      }
      if (byte === 27) { this.#escape = escape; this.#escapeTime = now; }
      else if (byte === 0) events.push(key('ctrl+space'));
      else if (byte === 8 || byte === 127) events.push(key('backspace'));
      else if (byte === 9) events.push(key('tab'));
      else if (byte === 10 || byte === 13) events.push(key('enter'));
      else if (byte < 27) events.push(key('ctrl+' + String.fromCharCode(96 + byte)));
      else if (byte < 32) events.push(key('unknown'));
      else if (byte < 127) events.push(key(character));
      else if (byte >= 0xc2 && byte <= 0xf4) { this.#utf8 = [byte]; this.#expected = byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4; }
      else notice = 'INPUT_REJECTED';
    }
    return this.#batch(events, notice);
  }
  finish(): Result<InputBatch> {
    let notice: InputNotice | null = this.#utf8.length ? 'INPUT_REJECTED' : null;
    if (this.#paste) { notice = 'INCOMPLETE_PASTE'; this.#discard = true; this.#buffer = null; this.#used = 0; }
    this.#utf8 = []; this.#expected = 0; this.#escape = ''; this.#unknown = '';
    return this.#batch([], notice);
  }
}
export function decodeInput(bytes: Uint8Array, state: InputDecoder, now: number): Result<InputBatch> {
  return issued.has(state) ? state.feed(bytes, now) : fail('USAGE');
}
