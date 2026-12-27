import { fail, ok, validUnicode, type Result } from './errors.js';
import { layoutViewport, paneLayout, type Cell, type Viewport } from './layout.js';
import { matchingMarkdown, type ParsedMarkdown } from './markdown.js';
import { matchingPendingMarkdown } from './pending-markdown.js';
import { validDraft } from './model.js';
import { printable, lineAt } from './unicode.js';
import { createScreenFrame, type ScreenCell, type ScreenFrame } from './screen.js';
import { projectTheme, syntaxColors } from './theme.js';
import { renderTerminalHelp } from './help.js';
import { validSessionSnapshot, type SessionController } from './session-state.js';
import type { MediaView } from './media-view.js';
export type Capabilities = { color: boolean; colorDepth: 4 | 8 | 24; unicode: boolean };
type Pane = { x: number; y: number; width: number; contentWidth: number; height: number; mode: string; viewport: Viewport; mappings: boolean };
export type SessionFrame = { frame: ScreenFrame; state: SessionController['snapshot']; panes: Pane[]; small: boolean; topSource: number };
type Options = { session: SessionController['snapshot']; tree: ParsedMarkdown | null; columns?: number; rows?: number; topSource: number; rowOffset?: number; readingRow?: number | null; readingColumn?: number; media?: (width: number, height: number) => MediaView | undefined; capabilities: Capabilities; rendererState: 'ready' | 'updating' | 'fallback'; inputNotice?: 'INPUT_REJECTED' | 'PASTE_TOO_LARGE' | 'INCOMPLETE_PASTE' | null; waitingForPaste?: boolean; basename?: string; displayName?: string };
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const empty = (): ScreenCell => ({ text: ' ', style: 'text' });
const dimension = (value: unknown, maximum: number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value) ? Math.min(value, maximum) : 0;
export const terminalDimensions = (columns: unknown, rows: unknown) => {
  const width = dimension(columns, 240), height = dimension(rows, 120);
  return Object.freeze({ width, height, small: width < 40 || height < 12 });
};
const cap = (text: string, width: number, style: ScreenCell['style'] = 'text') => textRows(text, width, 1, 0, style)[0] ?? [];
function textRows(text: string, width: number, height: number, skip = 0, style: ScreenCell['style'] = 'text'): ScreenCell[][] {
  if (!width || !height) return [];
  const rows: ScreenCell[][] = []; let row: ScreenCell[] = [], index = 0;
  const push = () => { if (index++ >= skip) rows.push(row); row = []; return rows.length >= height; };
  for (const { segment } of segmenter.segment(text)) {
    if (segment === '\n' || segment === '\r\n') { if (push()) break; continue; }
    const printed = printable(segment, row.length), expanded = printed.width > 2 || segment === '\t';
    for (const piece of expanded ? [...printed.text] : [printed.text]) {
      const cells = expanded ? 1 : printed.width;
      if (row.length + cells > width && push()) return rows;
      if (cells > width) continue;
      row.push({ text: piece, style }); if (cells === 2) row.push({ text: '', style, continuation: true });
    }
  }
  if (rows.length < height && row.length && index >= skip) rows.push(row);
  return rows;
}
function textCursor(text: string, width: number, offset: number) {
  let row = 0, column = 0, consumed = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (consumed >= offset) break;
    consumed += segment.length;
    if (segment === '\n' || segment === '\r\n') { row++; column = 0; continue; }
    const printed = printable(segment, column), cells = printed.width > 2 || segment === '\t' ? [...printed.text].length : printed.width;
    if (column + cells > width) { row++; column = 0; }
    column += Math.min(width, cells);
    if (column >= width) { row++; column = 0; }
  }
  return { row, column };
}
function sealViewport(viewport: Viewport) {
  for (const row of viewport.rows) { for (const cell of row) { Object.freeze(cell.source); Object.freeze(cell); } Object.freeze(row); }
  for (const link of viewport.links) { Object.freeze(link.source); Object.freeze(link); }
  Object.freeze(viewport.rows); Object.freeze(viewport.links); if (viewport.cursor) Object.freeze(viewport.cursor); Object.freeze(viewport);
}
// @spec CLI-TERMINAL-030, CLI-TERMINAL-031, CLI-TERMINAL-067, CLI-TERMINAL-068, CLI-TERMINAL-070, CLI-TERMINAL-071, CLI-TERMINAL-072, CLI-TERMINAL-073, CLI-TERMINAL-074, CLI-TERMINAL-077, CLI-TERMINAL-078, CLI-TERMINAL-085, CLI-TERMINAL-146, CLI-TERMINAL-147, CLI-TERMINAL-154, CLI-TERMINAL-155, CLI-TERMINAL-159, CLI-TERMINAL-160
export function buildSessionFrame(options: Options): Result<SessionFrame> {
  try {
    const session = options?.session, capabilities = options?.capabilities;
    if (!validSessionSnapshot(session) || !validDraft(session.draft) || !capabilities || typeof capabilities.color !== 'boolean' || typeof capabilities.unicode !== 'boolean' || ![4, 8, 24].includes(capabilities.colorDepth)
      || !['ready', 'updating', 'fallback'].includes(options.rendererState) || !Number.isInteger(options.topSource) || options.topSource < 0 || options.topSource > session.draft.text.length
      || (options.basename !== undefined && (!validUnicode(options.basename) || Buffer.byteLength(options.basename) > 1024))
      || (options.waitingForPaste !== undefined && typeof options.waitingForPaste !== 'boolean')
      || (options.readingRow !== undefined && options.readingRow !== null && (!Number.isSafeInteger(options.readingRow) || options.readingRow < 0 || options.readingRow > 2097152))
      || (options.readingColumn !== undefined && (!Number.isSafeInteger(options.readingColumn) || options.readingColumn < 0 || options.readingColumn > 240))
      || (options.inputNotice !== undefined && options.inputNotice !== null && !['INPUT_REJECTED', 'PASTE_TOO_LARGE', 'INCOMPLETE_PASTE'].includes(options.inputNotice))) return fail('USAGE');
    const draft = session.draft, { width: columns, height } = terminalDimensions(options.columns, options.rows);
    const layout = paneLayout(columns, height, draft.presentation); if (!layout.ok) return layout;
    const { width, small } = layout.value, rows: ScreenCell[][] = Array.from({ length: height }, () => []), panes: Pane[] = [];
    const theme = projectTheme(session.metadataView, capabilities), matching = matchingMarkdown(options.tree, draft.text, draft.version) && options.rendererState === 'ready';
    const pending = options.rendererState === 'updating' && matchingPendingMarkdown(options.tree, draft.text, draft.version);
    const key = session.key.keymap === 'nano' ? 'Nano' : 'Vim:' + ({ normal: 'N', insert: 'I', visual: 'V' }[session.key.mode]);
    const people = session.collaboration.users.length + (session.collaboration.self ? 1 : 0);
    const collaboration = session.collaboration.status === 'local' ? '' : ` | ${session.collaboration.status === 'live' ? 'Live' : session.collaboration.status === 'connecting' ? 'Connecting' : 'Offline'}${session.collaboration.status === 'live' ? ` ${people}` : ''}`;
    const top = `${options.displayName || 'OpenDoc'} ${draft.presentation} ${key} ${draft.focus === 'source' ? 'Src' : 'Pre'} ${session.editable ? 'editable' : 'read-only'}${draft.dirty || session.reviewDirty ? '*' : ''}${collaboration}${options.basename ? ' | ' + options.basename : ''}`;
    const syntax = capabilities.color ? syntaxColors(theme, capabilities.colorDepth) : null;
    if (height) {
      const band = cap(top, width, capabilities.color ? 'strong' : 'chrome');
      while (band.length < width) band.push({ text: ' ', style: capabilities.color ? 'text' : 'chrome' });
      rows[0] = band.map(cell => ({ ...cell, ...(capabilities.color ? { foreground: theme.background, background: theme.accent } : {}) }));
    }
    let cursor: ScreenFrame['cursor'] = null;
    if (!small && !session.prompt) {
      const ordered = [...layout.value.panes].sort((a) => (a.mode === 'preview') === (draft.focus === 'preview') ? -1 : 1);
      let synchronizedSource = options.topSource;
      for (const pane of ordered) {
        const focused = draft.presentation !== 'split' || (pane.mode === 'preview') === (draft.focus === 'preview');
        const gutter = session.lineNumbers && pane.mode !== 'preview' ? Math.min(pane.width - 1, String(draft.lines.length).length + 1) : 0;
        const presenceGutter = pane.mode !== 'preview' && session.collaboration.users.length
          ? Math.min(Math.max(0, pane.width - gutter - 1), Math.min(4, String(session.collaboration.users.length).length + 1)) : 0;
        const contentWidth = Math.max(1, pane.width - gutter - presenceGutter);
        const rendered = layoutViewport(matching || pending ? options.tree : null, draft, { width: contentWidth, height: pane.height, mode: pane.mode as any,
          topSource: focused ? options.topSource : synchronizedSource, rowOffset: focused ? options.rowOffset : 0, color: capabilities.color, unicode: capabilities.unicode, media: matching || pending ? options.media?.(contentWidth, pane.height) : undefined });
        if (!rendered.ok) return rendered;
        const viewport = rendered.value, preview = pane.mode === 'preview';
        if (gutter) {
          const gutterSources = viewport.rows.map(row => {
            const literal = row.find(cell => cell.mapping !== 'decoration');
            const emptySource = !row.length ? (row as Cell[] & { endSource?: number }).endSource : undefined;
            return literal?.source.start ?? (emptySource !== undefined && /[\r\n]/.test(draft.text[emptySource] ?? '') ? emptySource : undefined);
          });
          const gutterLines = gutterSources.map(source => source === undefined ? -1 : lineAt(draft.lines, source));
          for (let start = 0; start < gutterLines.length;) {
            if (gutterLines[start] >= 0) { start++; continue; }
            let end = start + 1; while (end < gutterLines.length && gutterLines[end] < 0) end++;
            const before = start ? gutterLines[start - 1] : -1, after = end < gutterLines.length ? gutterLines[end] : -1;
            if (before >= 0 && after - before - 1 === end - start)
              for (let index = start; index < end; index++) gutterLines[index] = before + index - start + 1;
            start = end;
          }
          let previous = -1;
          for (let index = 0; index < viewport.rows.length; index++) {
            const row = viewport.rows[index], source = gutterSources[index], sourceLine = gutterLines[index];
            const label = sourceLine < 0 || sourceLine === previous ? ' '.repeat(gutter) : String(sourceLine + 1).padStart(gutter - 1) + ' ';
            if (sourceLine >= 0) previous = sourceLine;
            const gutterSource = source ?? draft.lines[Math.max(0, sourceLine, previous)] ?? 0;
            row.unshift(...[...label].map(text => ({ text, source: { start: gutterSource, end: gutterSource }, mapping: 'decoration' as const, style: 'muted' as const })));
          }
          if (viewport.cursor) viewport.cursor.column += gutter;
        }
        if (presenceGutter) {
          const markerRows = new Map<number, number>();
          for (let userIndex = 0; userIndex < session.collaboration.users.length; userIndex++) {
            const user = session.collaboration.users[userIndex], offset = user.selection?.head ?? user.cursor?.offset;
            if (offset === undefined) continue;
            for (let rowIndex = 0; rowIndex < viewport.rows.length; rowIndex++) {
              const row = viewport.rows[rowIndex];
              if (!row.some(cell => cell.mapping !== 'decoration' && cell.source.start <= offset && cell.source.end >= offset)) continue;
              if (!markerRows.has(rowIndex)) markerRows.set(rowIndex, userIndex + 1);
              break;
            }
          }
          for (let rowIndex = 0; rowIndex < viewport.rows.length; rowIndex++) {
            const marker = markerRows.get(rowIndex), suffix = capabilities.unicode ? '›' : '>';
            const label = marker === undefined ? ' '.repeat(presenceGutter) : `${String(marker).slice(-Math.max(1, presenceGutter - 1)).padStart(presenceGutter - 1)}${suffix}`;
            const source = viewport.rows[rowIndex].find(cell => cell.mapping !== 'decoration')?.source.start ?? options.topSource;
            viewport.rows[rowIndex].unshift(...[...label].map(text => ({ text, source: { start: source, end: source }, mapping: 'decoration' as const, style: marker === undefined ? 'muted' as const : 'strong' as const })));
          }
          if (viewport.cursor) viewport.cursor.column += presenceGutter;
        }
        if (draft.presentation === 'preview' && options.readingRow !== undefined && options.readingRow !== null) {
          const row = options.readingRow - viewport.rowOffset;
          viewport.cursor = row >= 0 && row < viewport.rows.length ? { row, column: Math.min(pane.width - 1, options.readingColumn ?? 0), source: draft.head } : null;
        }
        if (focused) synchronizedSource = viewport.rows[0]?.find((cell) => cell.mapping !== 'decoration')?.source.start ?? viewport.rows[0]?.[0]?.source.start ?? options.topSource;
        const map = !preview || matching;
        for (let y = 0; y < pane.height; y++) {
          const cells = viewport.rows[y] ?? [], target = rows[pane.y + y];
          while (target.length < pane.x) target.push(empty());
          for (let x = 0; x < pane.width; x++) {
            const cell = cells[x]; target[pane.x + x] = cell ? { text: cell.text, style: cell.style, continuation: cell.continuation, selected: cell.selected,
              foreground: cell.foreground ?? (syntax && Object.hasOwn(syntax, cell.style) ? syntax[cell.style as keyof typeof syntax] : ['heading', 'link'].includes(cell.style) ? theme.accent : undefined), background: cell.background } : empty();
          }
        }
        if (!preview) for (const user of session.collaboration.users) {
          const start = Math.min(user.selection?.anchor ?? user.cursor?.offset ?? -1, user.selection?.head ?? user.cursor?.offset ?? -1);
          const end = Math.max(user.selection?.anchor ?? user.cursor?.offset ?? -1, user.selection?.head ?? user.cursor?.offset ?? -1);
          if (start < 0) continue;
          for (let y = 0; y < Math.min(pane.height, viewport.rows.length); y++) for (let x = 0; x < Math.min(pane.width, viewport.rows[y].length); x++) {
            const source = viewport.rows[y][x]?.source; if (!source || viewport.rows[y][x]?.mapping === 'decoration') continue;
            const hit = end > start ? source.end > start && source.start < end : source.start <= start && source.end >= start;
            if (!hit) continue;
            const cell = rows[pane.y + y]?.[pane.x + x]; if (cell) rows[pane.y + y][pane.x + x] = { ...cell, selected: true, style: 'strong', foreground: syntax ? theme.accent : undefined };
          }
        }
        if (focused && map && viewport.cursor && viewport.cursor.row < pane.height) cursor = { row: pane.y + viewport.cursor.row, column: pane.x + viewport.cursor.column };
        sealViewport(viewport); panes.push(Object.freeze({ ...pane, contentWidth, viewport, mappings: map }));
      }
      panes.sort((a, b) => a.y - b.y || a.x - b.x);
      if (layout.value.orientation === 'columns') for (let y = 1; y < height - 2; y++) rows[y][layout.value.panes[1].x - 1] = { text: capabilities.unicode ? '│' : '|', style: 'muted' };
      if (layout.value.orientation === 'stacked') rows[layout.value.panes[1].y - 1] = cap((capabilities.unicode ? '─' : '-').repeat(width), width, 'muted');
    }
    let body: string | null = small ? 'Terminal too small. Resize to at least 40 columns by 12 rows.\nSave, Quit and Help remain available.' : null, skip = 0;
    if (session.prompt) {
      const prompt = session.prompt; skip = prompt.offset;
      body = prompt.title + '\n\n' + (prompt.kind === 'metadata' ? JSON.stringify(session.metadataView, null, 2) : ['search', 'ex', 'comment', 'lineSuggestion'].includes(prompt.kind) ? prompt.text : '');
      if (['search', 'ex', 'comment', 'lineSuggestion'].includes(prompt.kind) && width > 0) {
        const position = textCursor(body, width, prompt.title.length + 2 + prompt.selected), available = Math.max(1, height - 3);
        skip = Math.max(0, position.row - available + 1);
        if (position.row - skip < available) cursor = { row: 1 + position.row - skip, column: Math.min(width - 1, position.column) };
      }
    }
    const waitingForPaste = options.waitingForPaste ?? options.inputNotice === 'INCOMPLETE_PASTE';
    if (waitingForPaste) { body = 'Paste discarded; waiting for paste terminator.\n\nExternal process interruption can exit if the terminator never arrives.\n\nPayload bytes cannot activate editor commands.'; skip = 0; cursor = null; }
    if (body !== null) {
      const visible = session.prompt?.kind === 'help' && !waitingForPaste
        ? [...textRows(session.prompt.title, width, 120, 0, 'strong'), [], ...renderTerminalHelp(width)].slice(skip, skip + Math.max(0, height - 3))
        : textRows(body, width, Math.max(0, height - 3), skip);
      for (let y = 1; y < height - 2; y++) rows[y] = visible[y - 1] ?? [];
    }
    const notices = { INPUT_REJECTED: 'Input rejected; draft unchanged.', PASTE_TOO_LARGE: 'Paste exceeds 1 MiB; discarded.', INCOMPLETE_PASTE: 'Incomplete paste discarded; waiting for paste terminator' };
    let status = options.inputNotice ? notices[options.inputNotice] : session.status;
    if (!options.inputNotice && !session.prompt && session.collaboration.status === 'live' && people)
      status += ` | ${people} editing: ` + [session.collaboration.self ? `${session.collaboration.self.userName} (you)` : '', ...session.collaboration.users.slice(0, 3).map((user, index) => `${index + 1}:${user.userName}`)].filter(Boolean).join(' ');
    if (!session.prompt && !small) status += matching ? '' : options.rendererState === 'updating' ? ' | Updating Preview' : ' | Source fallback: renderer unavailable';
    let help = width >= 106 ? '^S Save ^Q Quit ^T Mode F2 Keymap F3 Lines F7 Review F8 Comment F9 Suggest F10 Presence ^G Help'
      : width >= 76 ? '^S Save ^Q Quit F3 Lines F7 Review F8 Comment F9 Suggest F10 Presence ^G Help'
        : '^S Save ^Q Quit F7-F10 ^G Help';
    if (options.inputNotice === 'INCOMPLETE_PASTE') help = 'External process interruption can exit if no terminator arrives.';
    if (session.prompt) {
      const prompt = session.prompt;
      if (prompt.choices.length) status = (session.saving ? 'Saving | ' : '') + prompt.choices.map((choice, i) => i === prompt.selected ? `[${choice}]` : choice).join('  ');
      help = prompt.kind === 'help' ? width >= 72 ? 'Up/Down PgUp/Dn scroll | Tab choose | Enter open | Esc close' : 'Up/Dn/Pg scroll Tab choose Enter/Esc'
        : prompt.kind === 'metadata' ? 'Up/Down scroll; Enter/Esc close'
          : prompt.kind === 'comment' ? 'Edit comment; arrows/Home/End move; Enter save; Esc cancel'
            : prompt.kind === 'lineSuggestion' ? 'Edit replacement; arrows/Home/End move; Enter save; Esc cancel'
              : 'Arrows/Tab choose; Enter accept; Esc cancel';
    }
    if (waitingForPaste) { status = 'Waiting for paste terminator'; help = 'External process interruption can exit'; }
    if (height >= 2) rows[height - 2] = cap(status, width);
    if (height >= 1) rows[height - 1] = cap(help, width, 'muted');
    const frame = createScreenFrame({ width, height, rows, cursor, version: draft.version, generation: session.generation, mode: draft.presentation,
      color: capabilities.color, colorDepth: capabilities.colorDepth, foreground: theme.foreground, background: theme.background,
      unpositionedNotice: width === 0 || height === 0 ? 'size' : undefined });
    if (!frame.ok) return frame;
    Object.freeze(panes); return ok(Object.freeze({ frame: frame.value, state: session, panes, small, topSource: options.topSource }));
  } catch { return fail('RENDER_UNAVAILABLE'); }
}
