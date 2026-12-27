import type { ScreenCell } from './screen.js';

type HelpSection = { title: string; commands?: readonly (readonly [string, string])[]; notes?: readonly string[] };
// Fixed ASCII copy: layout does not accept document text, terminal escapes or paths.
const sections: readonly HelpSection[] = [
  { title: 'Files', commands: [
    ['Ctrl+S', 'Save the current draft.'],
    ['Ctrl+Q / Ctrl+C', 'Quit; choose Save, Discard or Cancel if changes are unsaved.'],
    ['F4', 'Inspect metadata (read-only). Also available below.'],
    ['F5', 'Reload from disk. Also available below.'],
  ] },
  { title: 'Views', commands: [
    ['F2 / Escape then m', 'Switch Nano / Vim. F2 also works in Help; Escape then m starts from the document.'],
    ['Ctrl+T', 'Cycle Edit / Split / Preview.'],
    ['F6 / Escape then Tab', 'Switch Split focus: Src = source, Pre = preview.'],
    ['Ctrl+G / Escape', 'Open Help / close the current prompt.'],
    ['Ctrl+O', 'Inspect the image at the cursor; local images require per-image consent.'],
    ['F3', 'Show or hide source line numbers for this session.'],
    ['F7', 'Open Review when supported by the host.'],
    ['F8', 'Add or edit a comment on the current source line.'],
    ['F9', 'Add or edit a suggestion on the current source line.'],
    ['F10', 'Open presence when supported by the host.'],
  ], notes: [
    'Choose at launch: opendoc open FILE --keymap nano|vim. Switching never saves or changes the draft.',
    'In Vim, first Escape leaves Insert/Visual or cancels a pending command; use a fresh Escape then m to switch.',
  ] },
  { title: 'Shared word navigation', commands: [
    ['Option/Alt+Left/Right', 'Jump to the previous word start / next word end in Nano and Vim.'],
    ['Ctrl+Left/Right', 'Same word jumps. Add Shift to either arrow shortcut to extend selection.'],
  ], notes: ['Requires the terminal to send the shortcut. Meta b/f also work; Split preview focus scrolls without moving the editing cursor.'] },
  { title: 'Nano navigation', commands: [
    ['Arrows / Home / End', 'Move the cursor; Home and End go to the source line boundaries.'],
    ['Page Up / Page Down', 'Move up or down a page.'],
    ['Shift+arrows', 'Extend the selection.'],
    ['Ctrl+Space', 'Toggle selection.'],
  ] },
  { title: 'Nano editing', commands: [
    ['Type / Enter / Tab', 'Insert text / a newline / a tab.'],
    ['Backspace / Delete', 'Remove the previous / next grapheme.'],
    ['Escape then c', 'Copy the selection.'],
    ['Ctrl+K', 'Cut the selection or current source line.'],
    ['Ctrl+U', 'Paste from the in-process clipboard.'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / redo.'],
  ], notes: ['Copy, cut and paste use an in-process clipboard, not the system clipboard.'] },
  { title: 'Nano search', commands: [
    ['Ctrl+F', 'Open Search. Enter finds forward.'],
    ['Ctrl+N / Ctrl+P', 'Find the next / previous match.'],
  ], notes: ['Search is case-sensitive literal text, at most 256 graphemes.'] },
  { title: 'Vim modes & movement', commands: [
    ['Escape', 'Return to Normal (Vim:N) and clear pending commands.'],
    ['i a I A o O', 'Enter Insert (Vim:I).'],
    ['v / V', 'Enter Visual (Vim:V): select graphemes / source lines.'],
    ['h j k l / w b e / 0 $', 'Move by character, word, or source line boundary.'],
    ['gg / G', 'Go to the start / end of the document.'],
    ['Ctrl+F / Ctrl+B', 'Page down / up in Normal mode.'],
  ], notes: ['Vim starts in Normal mode. Counts 1 through 9999 apply to the listed motions and operators.'] },
  { title: 'Vim editing & search', commands: [
    ['x dd D cc C dw cw', 'Delete or change text in Normal mode.'],
    ['d / c (Visual)', 'Delete / change the selection.'],
    ['yy yw / y (Visual)', 'Copy a line, word, or selection.'],
    ['p / P', 'Paste after / before.'],
    ['u / Ctrl+R', 'Undo / redo.'],
    ['/ / ?', 'Search forward / backward.'],
    ['n / N', 'Repeat search / reverse its direction.'],
    [':w / :q / :wq or :x', 'Save / Quit / Save-and-quit.'],
  ], notes: ['No :q!, arbitrary Ex commands, plugins, macros, named registers or external commands.'] },
  { title: 'Prompts & status', commands: [
    ['Up/Down / PgUp/PgDn', 'Scroll Help or metadata.'],
    ['Left/Right / Tab', 'Choose a Help action; Enter opens it, Escape closes Help.'],
    ['Arrows / Tab / Enter', 'Choose / choose / accept a confirmation; Escape cancels.'],
    ['Ctrl+S / Ctrl+Q', 'Save / Quit, including while a prompt is open.'],
  ], notes: [
    'Cancel is initially selected for discard, reload and image decisions.',
    'Preview and Split preview focus refuse content changes. Existing unsaved edits may still be explicitly saved.',
    'Edit reveals the active top-level Markdown block and every selected block. Display decorations never become source.',
    'Square brackets mark selection without color. RO/read-only is not writable; * marks unsaved source.',
  ] },
  { title: 'Saving & conflicts', notes: [
    'Dirty Quit offers Save, Discard, Cancel. Save-and-quit freezes editing until the save finishes.',
    'Quit waits for an active save. Discard cannot undo a write that already completed or is still running.',
    'Reload never merges. A failed reload keeps the existing draft. Conflict offers Keep editing or Reload, never Force overwrite.',
    'Uncertain saves require explicit verification of the submitted snapshot or Reload before another write.',
    'The local lock coordinates cooperating OpenDoc file writers.',
    'Simultaneous editing through uncooperative applications is unsupported: external editors and other writers may not honor this lock.',
    'An external writer can race after the final byte check. Network mounts and metadata/ACL parity are not guaranteed.',
  ] },
  { title: 'Terminal & recovery', notes: [
    'Colors are enabled by default on color-capable terminals. NO_COLOR disables colors.',
    'Syntax colors: JavaScript/TypeScript, JSON, Python, shell and SQL. Unknown, nested/deindented or over-budget code stays plain.',
    'OpenDoc remote files use revision-checked saves; this client does not join live rooms. Local files remain network silent.',
    'No background autosave, telemetry, remote image fetch or clipboard export. Failed remote saves retain private recovery drafts.',
    'Incomplete paste is discarded until its terminator. External process interruption can exit if the terminator never arrives.',
    'A raw Ctrl+C asks to quit. A second external SIGINT exits 130. SIGTERM/SIGHUP exit without saving.',
    'POSIX suspension restores the terminal and retains the draft on resume. Ctrl+Z is Undo, not suspension.',
    'Cleanup is best effort. SIGKILL, power loss or host failure can lose unsaved work; there is no recovery guarantee.',
    'Minimum size: 40 columns by 12 rows. Colors, fonts, images and native screen-reader behavior differ from graphical editors.',
  ] },
];

// @spec CLI-TERMINAL-035, CLI-TERMINAL-036, CLI-TERMINAL-037, CLI-TERMINAL-038, CLI-TERMINAL-039, CLI-TERMINAL-040, CLI-TERMINAL-041, CLI-TERMINAL-042, CLI-TERMINAL-071, CLI-TERMINAL-123, CLI-TERMINAL-129, CLI-TERMINAL-147, CLI-TERMINAL-148, CLI-TERMINAL-154, CLI-TERMINAL-155, CLI-TERMINAL-160
export const terminalHelp = Object.freeze(sections.flatMap(section => [section.title,
  ...(section.commands ?? []).map(([shortcut, action]) => `${shortcut} ${action}`), ...(section.notes ?? []),
]));

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  while (text.length > width) {
    const space = text.lastIndexOf(' ', width), end = space > 0 ? space : width;
    lines.push(text.slice(0, end)); text = text.slice(end).trimStart();
  }
  if (text) lines.push(text);
  return lines;
}
const cells = (text: string, style: ScreenCell['style'] = 'text'): ScreenCell[] => [...text].map(text => ({ text, style }));

// @spec CLI-TERMINAL-071, CLI-TERMINAL-073, CLI-TERMINAL-077, CLI-TERMINAL-078
export function renderTerminalHelp(columns: number): ScreenCell[][] {
  if (!Number.isInteger(columns) || columns <= 0) return [];
  const width = Math.min(columns, 240), wide = width >= 72, indent = width >= 4 ? '  ' : '';
  const rows: ScreenCell[][] = [];
  if (wide) rows.push(cells('SHORTCUT'.padEnd(28) + 'ACTION', 'muted'), []);
  for (const section of sections) {
    const heading = section.title.toUpperCase();
    rows.push(...wrap(heading + ' ' + '-'.repeat(Math.max(0, width - heading.length - 1)), width).map(line => cells(line, 'strong')));
    for (const [shortcut, action] of section.commands ?? []) {
      if (wide) {
        const keys = wrap(shortcut, 26), actions = wrap(action, width - 28);
        for (let row = 0; row < Math.max(keys.length, actions.length); row++) {
          const key = keys[row] ?? '';
          rows.push([...cells(key, 'strong'), ...cells(' '.repeat(28 - key.length) + (actions[row] ?? ''))]);
        }
      } else {
        rows.push(...wrap(shortcut, width).map(line => cells(line, 'strong')),
          ...wrap(action, width - indent.length).map(line => cells(indent + line)));
      }
    }
    for (const note of section.notes ?? []) {
      rows.push(...wrap(note, width - indent.length).map((line, index) => cells((index === 0 && indent ? '- ' : indent) + line)));
    }
    rows.push([]);
  }
  return rows;
}
