import type { CSSProperties } from 'react';

export interface GpdocDesignTheme {
  id?: string;
  name?: string;
  mode?: 'light' | 'dark' | string;
  tokens?: {
    colors?: Record<string, unknown>;
    typography?: Record<string, unknown>;
    layout?: Record<string, unknown>;
    tables?: Record<string, unknown>;
    lists?: Record<string, unknown>;
    callouts?: Record<string, unknown>;
    customCss?: unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type GpdocDesignThemeStyle = CSSProperties & Record<`--gpdoc-${string}`, string>;

const UNSAFE_CSS_VALUE = /[;{}]|url\s*\(|expression\s*\(|javascript\s*:|@import/i;
const COLOR_VALUE = /^(?:#[\da-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([^;{}]+\)|transparent|currentcolor)$/i;
const LENGTH_VALUE = /^(?:0|\d+(?:\.\d+)?(?:px|rem|em|%|pt|ch|vw|vh))$/i;
const FONT_FAMILY_VALUE = /^[\w\s,'".\-]+$/;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function safeString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized && !UNSAFE_CSS_VALUE.test(normalized) ? normalized : null;
}

function color(value: unknown): string | null {
  const normalized = safeString(value);
  return normalized && COLOR_VALUE.test(normalized) ? normalized : null;
}

function length(value: unknown): string | null {
  const normalized = typeof value === 'number' && Number.isFinite(value)
    ? `${value}px`
    : safeString(value);
  return normalized && LENGTH_VALUE.test(normalized) ? normalized : null;
}

function fontFamily(value: unknown): string | null {
  const normalized = safeString(value);
  return normalized && FONT_FAMILY_VALUE.test(normalized) ? normalized : null;
}

function lineHeight(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0.5 && value <= 4) {
    return String(value);
  }
  const normalized = safeString(value);
  if (!normalized) return null;
  const numberValue = Number(normalized);
  if (Number.isFinite(numberValue) && numberValue >= 0.5 && numberValue <= 4) {
    return normalized;
  }
  return LENGTH_VALUE.test(normalized) ? normalized : null;
}

function fontWeight(value: unknown): string | null {
  if (value === 'normal' || value === 'bold') return value;
  const numberValue = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(numberValue) && numberValue >= 100 && numberValue <= 900
    ? String(numberValue)
    : null;
}

function assign(
  style: GpdocDesignThemeStyle,
  property: `--gpdoc-${string}`,
  value: string | null,
): void {
  if (value !== null) style[property] = value;
}

// @spec EDITOR-GPDOC-THEME-001, EDITOR-GPDOC-THEME-002, EDITOR-GPDOC-THEME-004, EDITOR-GPDOC-THEME-005, EDITOR-GPDOC-THEME-007, EDITOR-GPDOC-THEME-008, EDITOR-GPDOC-THEME-017, EDITOR-GPDOC-THEME-025, EDITOR-GPDOC-PREVIEW-007
export function getDesignThemeStyle(theme: GpdocDesignTheme | null | undefined): GpdocDesignThemeStyle {
  const style = {} as GpdocDesignThemeStyle;
  if (!theme) return style;

  const tokens = record(theme.tokens);
  const colors = record(tokens.colors);
  const typography = record(tokens.typography);
  const body = record(typography.body ?? typography.paragraph);
  const heading = record(typography.heading);
  const code = record(typography.code);
  const layout = record(tokens.layout);
  const tables = record(tokens.tables);
  const lists = record(tokens.lists);

  const colorMap: Array<[string, `--gpdoc-${string}`]> = [
    ['background', '--gpdoc-editor-background'],
    ['surface', '--gpdoc-editor-surface'],
    ['text', '--gpdoc-editor-text'],
    ['subtext', '--gpdoc-editor-subtext'],
    ['border', '--gpdoc-editor-border'],
    ['accent', '--gpdoc-document-accent'],
    ['tableHeaderBackground', '--gpdoc-table-header-background'],
    ['tableHeaderText', '--gpdoc-table-header-text'],
    ['tableRowOddBackground', '--gpdoc-table-row-odd-background'],
    ['tableRowEvenBackground', '--gpdoc-table-row-even-background'],
    ['quoteBorder', '--gpdoc-quote-border'],
  ];
  colorMap.forEach(([key, property]) => assign(style, property, color(colors[key])));

  const codeBackground = color(colors.codeBackground);
  const codeText = color(colors.codeText);
  if (codeBackground && codeText) {
    style['--gpdoc-editor-code-bg'] = codeBackground;
    style['--gpdoc-editor-code-text'] = codeText;
  }

  assign(style, '--gpdoc-editor-font-body', fontFamily(body.fontFamily));
  assign(style, '--gpdoc-editor-font-heading', fontFamily(heading.fontFamily ?? body.fontFamily));
  assign(style, '--gpdoc-editor-font-code', fontFamily(code.fontFamily));
  assign(style, '--gpdoc-editor-font-size', length(body.fontSize));
  assign(style, '--gpdoc-editor-line-height', lineHeight(body.lineHeight));
  assign(style, '--gpdoc-heading-font-weight', fontWeight(heading.fontWeight));
  assign(style, '--gpdoc-content-max-width', length(layout.maxWidth));
  assign(style, '--gpdoc-paragraph-spacing', length(layout.paragraphSpacing));
  const codeBlockStyle = safeString(layout.codeBlockStyle);
  if (codeBlockStyle === 'rounded') style['--gpdoc-code-border-radius'] = '0.5rem';
  if (codeBlockStyle === 'square') style['--gpdoc-code-border-radius'] = '0';
  if (codeBlockStyle === 'pill') style['--gpdoc-code-border-radius'] = '20px';
  assign(style, '--gpdoc-list-indent', length(lists.indent));
  assign(style, '--gpdoc-table-border', color(tables.borderColor));
  return style;
}
