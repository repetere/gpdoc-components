import type { SyntaxStyle } from './syntax.js';
type Capabilities = { color?: boolean; colorDepth?: number };
const builtIn = { foreground: '#e5e7eb', background: '#18212b', accent: '#8ac4d0', fallback: true };
const ansi16 = ['#000000', '#800000', '#008000', '#808000', '#000080', '#800080', '#008080', '#c0c0c0', '#808080', '#ff0000', '#00ff00', '#ffff00', '#0000ff', '#ff00ff', '#00ffff', '#ffffff'];
const colorHex = (rgb: number[]) => '#' + rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('');
const ansi256 = [...ansi16];
for (const r of [0, 95, 135, 175, 215, 255]) for (const g of [0, 95, 135, 175, 215, 255]) for (const b of [0, 95, 135, 175, 215, 255]) ansi256.push(colorHex([r, g, b]));
for (let gray = 8; gray <= 238; gray += 10) ansi256.push(colorHex([gray, gray, gray]));
const paletteIndexes = new Map(ansi256.map((color, index) => [color, index]));
const parameterCache = new Map<string, number[]>();
function hex(value: unknown): string | null {
  if (typeof value !== 'string' || !/^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(value)) return null;
  return (value.length === 4 ? '#' + [...value.slice(1)].map((c) => c + c).join('') : value).toLowerCase();
}
function project(color: string, depth: number): string {
  if (depth >= 24) return color;
  const rgb = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16));
  const distance = (candidate: string) => [1, 3, 5].reduce((sum, offset, i) => sum + (parseInt(candidate.slice(offset, offset + 2), 16) - rgb[i]) ** 2, 0);
  return (depth >= 8 ? ansi256 : ansi16).reduce((best, item) => distance(item) < distance(best) ? item : best);
}
// Internal screen-writer helper: inputs have passed immutable frame admission.
export function colorParameters(color: string, depth: number, background = false): number[] {
  const key = `${depth}:${background}:${color}`, cached = parameterCache.get(key);
  if (cached) return cached;
  const exact = paletteIndexes.get(color);
  const selected = exact !== undefined && (depth >= 8 || exact < 16) ? color : project(color, depth);
  const index = (depth === 8 ? ansi256 : ansi16).indexOf(selected);
  const parameters = depth === 24 ? [background ? 48 : 38, 2, ...[1, 3, 5].map((offset) => parseInt(selected.slice(offset, offset + 2), 16))]
    : depth === 8 ? [background ? 48 : 38, 5, index] : [(background ? 40 : 30) + index % 8 + (index >= 8 ? 60 : 0)];
  if (parameterCache.size >= 4096) parameterCache.clear();
  Object.freeze(parameters); parameterCache.set(key, parameters); return parameters;
}
function luminance(color: string) { const rgb = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16) / 255).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4); return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]; }
export function contrast(a: string, b: string): number { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
const syntaxCache = new Map<string, Readonly<Record<SyntaxStyle, string>>>();
// @spec CLI-TERMINAL-049, CLI-TERMINAL-079
export function syntaxColors(theme: { foreground: string; background: string }, depth: number): Readonly<Record<SyntaxStyle, string>> {
  const key = `${theme.foreground}:${theme.background}:${depth}`, cached = syntaxCache.get(key);
  if (cached) return cached;
  const colors = luminance(theme.background) < .4 ? ['#c4b5fd', '#a7d89a', '#f5c17b', '#9eacba'] : ['#6d28d9', '#166534', '#92400e', '#526071'];
  const roles: SyntaxStyle[] = ['code-keyword', 'code-string', 'code-number', 'code-comment'];
  const palette = Object.freeze(Object.fromEntries(roles.map((role, index) => {
    const color = project(colors[index], depth); return [role, contrast(color, theme.background) >= 4.5 ? color : theme.foreground];
  })) as Record<SyntaxStyle, string>);
  if (syntaxCache.size >= 128) syntaxCache.clear();
  syntaxCache.set(key, palette); return palette;
}
// @spec CLI-TERMINAL-078, CLI-TERMINAL-079, CLI-TERMINAL-144
export function projectTheme(metadata: any, capabilities: Capabilities) {
  const depth = [4, 8, 24].includes(capabilities?.colorDepth ?? 0) ? capabilities.colorDepth! : 4;
  const fallback = () => {
    const background = project(builtIn.background, depth), foreground = project(builtIn.foreground, depth), accent = project(builtIn.accent, depth);
    return { foreground, background, accent: contrast(accent, background) >= 4.5 ? accent : foreground, fallback: true };
  };
  try {
    const design = metadata?.meta?.designTheme;
    const colors = design !== undefined ? design?.tokens?.colors : metadata?.meta?.theme?.palette;
    const foreground = hex(colors?.text ?? colors?.primaryText ?? colors?.foreground), background = hex(colors?.background);
    if (!capabilities?.color || ![4, 8, 24].includes(capabilities.colorDepth ?? 0) || !foreground || !background) return fallback();
    const fg = project(foreground, depth), bg = project(background, depth);
    const accent = project(hex(colors.accent) ?? fg, depth);
    return contrast(fg, bg) < 4.5 || contrast(accent, bg) < 4.5 ? fallback() : { foreground: fg, background: bg, accent, fallback: false };
  } catch { return fallback(); }
}
