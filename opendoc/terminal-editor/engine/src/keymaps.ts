import { fail, ok, validUnicode, type Result } from './errors.js';
import type { Command } from './commands.js';
import { graphemeOffsets } from './unicode.js';
export type KeyState = { keymap: 'nano' | 'vim'; mode: 'normal' | 'insert' | 'visual'; pending: string; count: string; prompt: string | null; linewise?: boolean };
export type InputEvent = { type: 'key' | 'text' | 'paste' | 'ex'; key?: string; text?: string; shift?: boolean };
const shared: Record<string, string> = { 'ctrl+s': 'save', 'ctrl+q': 'quit', 'ctrl+c': 'quit', 'ctrl+t': 'cycleMode', f2: 'cycleKeymap', f3: 'toggleLineNumbers', f6: 'focus', f7: 'review', f8: 'lineComment', f9: 'lineSuggestion', f10: 'presence', 'ctrl+g': 'help', f4: 'metadata', f5: 'reload', 'ctrl+o': 'image' };
const motions: Record<string, string> = { left: 'left', right: 'right', up: 'up', down: 'down', home: 'home', end: 'end', pageUp: 'pageUp', pageDown: 'pageDown', wordLeft: 'wordPrev', wordRight: 'wordForward' };
const vimMotions: Record<string, string> = { h: 'left', l: 'right', k: 'up', j: 'down', w: 'wordNext', b: 'wordPrev', e: 'wordEnd', '0': 'home', '$': 'end', G: 'docEnd' };
const lookup = (map: Record<string, string>, key: string) => Object.hasOwn(map, key) ? map[key] : undefined;
// @spec CLI-TERMINAL-014, CLI-TERMINAL-035, CLI-TERMINAL-036, CLI-TERMINAL-037, CLI-TERMINAL-038, CLI-TERMINAL-039, CLI-TERMINAL-040, CLI-TERMINAL-041, CLI-TERMINAL-042, CLI-TERMINAL-043, CLI-TERMINAL-147, CLI-TERMINAL-148, CLI-TERMINAL-154, CLI-TERMINAL-155, CLI-TERMINAL-160
export function interpretKey(event: InputEvent, previous: KeyState): Result<{ command: Command; state: KeyState }> {
  if (!previous || !['nano', 'vim'].includes(previous.keymap) || !['normal', 'insert', 'visual'].includes(previous.mode)
    || !event || !['key', 'text', 'paste', 'ex'].includes(event.type) || typeof previous.pending !== 'string' || !/^\d{0,4}$/.test(previous.count)) return fail('USAGE');
  let state = { ...previous };
  const done = (command: Command, clear = true) => { if (clear) state = { ...state, pending: '', count: '' }; return ok({ command, state }); };
  if (event.type === 'ex') return done({ type: lookup({ w: 'save', q: 'quit', wq: 'saveQuit', x: 'saveQuit' }, event.text ?? '') ?? 'hint' });
  if (event.type === 'paste' || event.type === 'text') {
    if (!validUnicode(event.text)) return fail('INVALID_ENCODING');
    if (state.prompt) return done({ type: 'promptText', text: event.text });
    return done(event.type === 'text' && state.keymap === 'vim' && state.mode !== 'insert' ? { type: 'hint' } : { type: 'insert', text: event.text, paste: event.type === 'paste' });
  }
  const name = event.key;
  if (!validUnicode(name)) return fail('USAGE');
  if (name === 'ctrl+s' || name === 'ctrl+q' || name === 'ctrl+c') return done({ type: shared[name] });
  if (state.prompt) return done({ type: 'promptKey', key: name });
  if (lookup(shared, name)) { if (name === 'ctrl+t' && state.keymap === 'vim') state.mode = 'normal'; return done({ type: shared[name] }); }
  if (name === 'escape') {
    if (state.keymap === 'vim' && state.mode !== 'normal') { state.mode = 'normal'; return done({ type: 'endSelection' }); }
    const pending = state.pending;
    if (pending || state.count) return done({ type: 'escape', canceled: true });
    state.pending = 'escape'; state.count = '';
    return done({ type: 'escape', canceled: !!pending }, false);
  }
  if (state.pending === 'escape') return done({ type: name === 'tab' ? 'focus' : name === 'c' ? 'copy' : name === 'm' ? 'cycleKeymap' : 'hint' });
  if (['ctrl+n', 'ctrl+p'].includes(name)) return done({ type: 'repeatSearch', direction: name === 'ctrl+n' ? 1 : -1 });
  if (['ctrl+z', 'ctrl+y'].includes(name)) return done({ type: name === 'ctrl+z' ? 'undo' : 'redo' });
  if (lookup(motions, name)) return done({ type: 'move', motion: motions[name], extend: event.shift === true || state.mode === 'visual' });
  if (state.keymap === 'nano' || state.mode === 'insert') {
    if (name === 'enter') return done({ type: 'newline' });
    if (name === 'tab') return done({ type: 'insert', text: '\t' });
    if (['backspace', 'delete'].includes(name)) return done({ type: 'delete', direction: name === 'backspace' ? -1 : 1 });
    if (name === 'ctrl+space') return done({ type: 'toggleSelection' });
    if (name === 'ctrl+f') return done({ type: 'search', direction: 1 });
    const commands: Record<string, string> = { 'ctrl+k': 'cut', 'ctrl+u': 'paste' };
    if (lookup(commands, name)) return done({ type: commands[name] });
    return done(name.length > 0 && !/^(ctrl\+|alt\+|f\d+$)/.test(name) && graphemeOffsets(name).length === 2 ? { type: 'insert', text: name } : { type: 'hint' });
  }
  if (/^[0-9]$/.test(name) && (name !== '0' || state.count)) {
    if (state.pending) return done({ type: 'hint' });
    const count = state.count + name;
    if (Number(count) > 9999 || count.length > 4) return done({ type: 'hint', overflow: true });
    state.count = count; return done({ type: 'pending' }, false);
  }
  const count = state.count ? Number(state.count) : undefined;
  if (state.pending) {
    const op = state.pending;
    if (op === 'g' && name === 'g') return done({ type: 'move', motion: 'docStart', count, extend: state.mode === 'visual' });
    if (['d', 'c', 'y'].includes(op) && (name === op || name === 'w')) {
      if (op === 'c') state.mode = 'insert';
      return done({ type: op === 'y' ? 'copy' : 'vimDelete', scope: name === 'w' ? 'word' : 'line', change: op === 'c', count });
    }
    return done({ type: 'hint' });
  }
  if (lookup(vimMotions, name)) return done({ type: 'move', motion: vimMotions[name], count, extend: state.mode === 'visual' });
  if (name === 'ctrl+f' || name === 'ctrl+b') return done({ type: 'move', motion: name === 'ctrl+f' ? 'pageDown' : 'pageUp', count });
  if (name === '/' || name === '?') return done({ type: 'search', direction: name === '/' ? 1 : -1 });
  if (name === 'n' || name === 'N') return done({ type: 'repeatSearch', opposite: name === 'N' });
  if (name === ':') return done({ type: 'ex' });
  if (name === 'u' || name === 'ctrl+r') return done({ type: name === 'u' ? 'undo' : 'redo', count });
  if (name === 'p' || name === 'P') return done({ type: 'paste', after: name === 'p', count });
  if (state.mode === 'visual' && ['d', 'c', 'y', 'x'].includes(name)) {
    state.mode = name === 'c' ? 'insert' : 'normal';
    return done({ type: name === 'y' ? 'copy' : 'vimDelete', visual: true, scope: state.linewise ? 'line' : 'selection', count });
  }
  if (name === 'v' || name === 'V') { state.mode = 'visual'; state.linewise = name === 'V'; return done({ type: 'toggleSelection' }); }
  if (['g', 'd', 'c', 'y'].includes(name)) { state.pending = name; return done({ type: 'pending' }, false); }
  if (['i', 'a', 'I', 'A', 'o', 'O'].includes(name)) { state.mode = 'insert'; return done({ type: 'vimInsert', action: name, count }); }
  if (name === 'x') return done({ type: 'delete', direction: 1, count, yank: true });
  if (name === 'D' || name === 'C') { if (name === 'C') state.mode = 'insert'; return done({ type: 'vimDelete', scope: 'end', count }); }
  return done({ type: 'hint' });
}
