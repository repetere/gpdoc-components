import { createFormulaDownloadGroup } from '../components/FormulaDownload';
import { findInlineDollarMath, formulaText, restoreLiteralDollars } from '../utils/dollarMath';
import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type DecorationAttrs } from '@tiptap/pm/view';
import { formatVariableValue, resolveVariablePath } from '../variable-data';

declare const window: Window & {
  gpdocData?: {
    meta?: {
      data?: unknown;
    };
    data?: unknown;
  };
  mermaid?: {
    initialize?: (config: Record<string, unknown>) => void;
    render?: (id: string, code: string) => Promise<{ svg: string }>;
  };
  vscode?: {
    postMessage?: (message: unknown) => void;
  };
  katex?: {
    renderToString?: (
      expression: string,
      options: { throwOnError?: boolean; displayMode?: boolean },
    ) => string;
  };
};

type DiagramEditDetail = {
  kind: 'diagram';
  code: string;
  sourceMarkdown: string;
  occurrence: number;
  sourceFrom?: number;
  sourceTo?: number;
};

type FormulaEditDetail = {
  kind: 'formula';
  latex: string;
  displayMode: 'inline' | 'block';
  sourceMarkdown: string;
  occurrence: number;
  sourceFrom?: number;
  sourceTo?: number;
};

type VariableEditDetail = {
  kind: 'variable';
  path: string;
  sourceMarkdown: string;
  resolved: boolean;
  renderedValue: string;
};

type SpecialEditDetail = DiagramEditDetail | FormulaEditDetail;
type SpecialAction = 'edit' | 'remove';

type BlockEntry = {
  node: ProseMirrorNode;
  pos: number;
  parent: ProseMirrorNode | null;
  index: number;
};

type VariableMatch = {
  start: number;
  end: number;
  path: string;
  sourceMarkdown: string;
};

type EmbedLinkMatch = {
  href: string;
  title: string;
  sourceMarkdown: string;
  type?: string;
  attributes?: Record<string, unknown>;
};

type SourceRange = {
  start: number;
  end: number;
};

type TextSegment = {
  start: number;
  end: number;
  from: number;
  to: number;
};

type MermaidPreviewPalette = {
  isDarkMode: boolean;
  fontFamily: string;
};

type MermaidRenderCacheEntry = {
  promise?: Promise<string>;
  svg?: string;
};

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface SpecialPreviewContext {
  data?: unknown;
  sourceMarkdown?: string;
  onDataVariablesOpen?: (detail: Readonly<VariableEditDetail>) => void;
  renderEmbedPreview?: (
    container: HTMLElement,
    embed: {
      target: string;
      title?: string;
      type?: string;
      attributes?: Record<string, unknown>;
      frame?: boolean | number | string;
      sourceMarkdown?: string;
    },
  ) => void | Promise<void>;
}

type SpecialPreviewState = {
  previewContext: SpecialPreviewContext;
  decorations: DecorationSet;
};

const specialPreviewPluginKey = new PluginKey<SpecialPreviewState>('specialPreviews');
let mermaidRenderCounter = 0;
let mermaidPreviewConfigSignature = '';
const MAX_MERMAID_CONNECT_ATTEMPTS = 8;
const MAX_MERMAID_RENDER_CACHE_ENTRIES = 80;
const mermaidRenderCache = new Map<string, MermaidRenderCacheEntry>();
const MERMAID_SHADOW_BASE_CSS = `<style>
  :host {
    display: block;
    width: 100%;
  }

  .gpdoc-preview-placeholder {
    color: var(--gpdoc-gutter-text, #64748b);
  }

  .gpdoc-preview-error {
    color: var(--vscode-errorForeground, #ef4444);
    font-family: var(--gpdoc-editor-font-code, monospace);
    font-size: 0.85em;
    white-space: pre-wrap;
  }

  pre {
    margin: 0.5rem 0 0;
    white-space: pre;
    overflow-x: auto;
  }

  code {
    font-family: var(--gpdoc-editor-font-code, monospace);
  }

  svg {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 0 auto;
  }
</style>`;

function hashString(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 33) ^ value.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getEditorCssVar(
  editorRoot: HTMLElement | null,
  cssVarName: string,
  fallback: string,
): string {
  if (!editorRoot) {
    return fallback;
  }

  const value = window.getComputedStyle(editorRoot).getPropertyValue(cssVarName).trim();
  return value || fallback;
}

function getMermaidPreviewPalette(container: HTMLElement): MermaidPreviewPalette {
  const editorRoot = container.closest('.gpdoc-editor-root') as HTMLElement | null;
  const isDarkMode =
    editorRoot?.classList.contains('gpdoc-dark') ||
    document.documentElement.classList.contains('dark') ||
    document.body.classList.contains('vscode-dark') ||
    document.body.classList.contains('vscode-high-contrast');
  const fontFamily = getEditorCssVar(
    editorRoot,
    '--gpdoc-font-sans',
    'system-ui, -apple-system, sans-serif',
  );

  return {
    isDarkMode,
    fontFamily,
  };
}

function createMermaidPreviewConfig(container: HTMLElement): Record<string, unknown> {
  const { isDarkMode, fontFamily } = getMermaidPreviewPalette(container);

  return {
    startOnLoad: false,
    securityLevel: 'loose',
    theme: isDarkMode ? 'dark' : 'default',
    fontFamily,
    flowchart: { useMaxWidth: true },
  };
}

function getMermaidPreviewConfigSignature(config: Record<string, unknown>): string {
  try {
    return JSON.stringify(config);
  } catch {
    return '';
  }
}

function initializeMermaidPreview(
  mermaidApi: NonNullable<typeof window.mermaid>,
  container: HTMLElement,
): string {
  if (!mermaidApi.initialize) return '';

  const config = createMermaidPreviewConfig(container);
  const signature = getMermaidPreviewConfigSignature(config);
  if (signature && signature === mermaidPreviewConfigSignature) {
    return signature;
  }

  mermaidApi.initialize(config);
  mermaidPreviewConfigSignature = signature;
  return signature;
}

function getMermaidRenderCacheKey(
  detail: DiagramEditDetail,
  configSignature: string,
): string {
  const sourceHash = hashString(detail.sourceMarkdown || detail.code);
  return `${sourceHash}:${detail.occurrence}:${configSignature}`;
}

function rememberMermaidRender(cacheKey: string, entry: MermaidRenderCacheEntry): void {
  mermaidRenderCache.set(cacheKey, entry);
  while (mermaidRenderCache.size > MAX_MERMAID_RENDER_CACHE_ENTRIES) {
    const oldestKey = mermaidRenderCache.keys().next().value;
    if (!oldestKey) break;
    mermaidRenderCache.delete(oldestKey);
  }
}

function createMermaidSvgThemeCss(palette: MermaidPreviewPalette): string {
  const { fontFamily } = palette;

  return `
    svg {
      background: transparent !important;
      font-family: ${fontFamily} !important;
    }
  `;
}

function applyMermaidSvgTheme(container: HTMLElement, content: ParentNode) {
  const svg = content.querySelector('svg');
  if (!svg) {
    return;
  }

  const palette = getMermaidPreviewPalette(container);
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const existingStyle = svg.querySelector('style[data-gpdoc-mermaid-theme="true"]');
  existingStyle?.remove();

  const styleElement = document.createElementNS(svgNamespace, 'style');
  styleElement.setAttribute('data-gpdoc-mermaid-theme', 'true');
  styleElement.textContent = createMermaidSvgThemeCss(palette);
  svg.insertBefore(styleElement, svg.firstChild);

  const existingMaxWidth = svg.style.maxWidth?.trim();
  const viewBoxWidthParts = svg.getAttribute('viewBox')?.split(/\s+/).map(Number);
  const viewBoxWidth = viewBoxWidthParts?.[2];

  svg.style.width = svg.getAttribute('width') || '100%';
  svg.style.maxWidth =
    existingMaxWidth || (Number.isFinite(viewBoxWidth) ? `${viewBoxWidth}px` : '100%');
  svg.style.height = 'auto';
  svg.style.background = 'transparent';
}

function normalizeLatexForPreview(
  latex: string,
  displayMode: 'inline' | 'block',
): string {
  let normalized = typeof latex === 'string' ? restoreLiteralDollars(latex).replace(/\r\n?/g, '\n').trim() : '';
  if (!normalized || !normalized.includes('\\')) return normalized;

  const mayContainMarkdownCollapsedLineBreaks =
    displayMode === 'block' &&
    (normalized.includes('&') ||
      /\\begin\{(?:[bBpvV]?matrix|smallmatrix|array|cases|aligned|align(?:at)?\*?|split|gathered|multline|flalign\*?)\}/.test(
        normalized,
      ));

  if (mayContainMarkdownCollapsedLineBreaks) {
    normalized = normalized.replace(/\\(?=\s+(?:[^\\\s]|\\))/g, '\\\\');
  }

  return normalized;
}

function normalizePreviewContext(
  previewContext?: SpecialPreviewContext,
): SpecialPreviewContext {
  return {
    data: previewContext?.data ?? window.gpdocData?.meta?.data ?? window.gpdocData?.data ?? {},
    sourceMarkdown:
      typeof previewContext?.sourceMarkdown === 'string'
        ? previewContext.sourceMarkdown
        : '',
    renderEmbedPreview:
      typeof previewContext?.renderEmbedPreview === 'function'
        ? previewContext.renderEmbedPreview
        : undefined,
  };
}

function parseLenientJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    try {
      const sanitized = value.replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(sanitized);
    } catch {
      return null;
    }
  }
}

function decodeEmbedTargetValue(value = ''): string {
  if (!value || typeof value !== 'string') {
    return value || '';
  }

  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function normalizeEmbedHref(value = ''): string {
  return decodeEmbedTargetValue(value).trim();
}

function parseEmbedCommentMatch(text: string): EmbedLinkMatch | null {
  if (!text || !text.includes('gpdoc-embed')) return null;

  const match = text.match(/<!--\s*gpdoc-embed\s*({[\s\S]*?})\s*-->/i);
  if (!match?.[1]) return null;

  const parsed = parseLenientJson(match[1].trim());
  if (!parsed || typeof parsed !== 'object') return null;

  const attributes = parsed as Record<string, unknown>;
  const typeRaw = attributes.type || attributes.filetype || attributes.embedType;
  const type = typeof typeRaw === 'string' ? typeRaw.toLowerCase() : '';
  const targetValue = attributes.path || attributes.target || attributes.id || '';
  const href = normalizeEmbedHref(String(targetValue || ''));
  if (!href) return null;

  return {
    href,
    title:
      typeof attributes.title === 'string' && attributes.title.trim().length > 0
        ? attributes.title.trim()
        : 'Embedded GPDoc',
    sourceMarkdown: match[0].trim(),
    type: type || undefined,
    attributes,
  };
}

function findRawEmbedFallbackLinkMatch(text: string): EmbedLinkMatch | null {
  const normalizedText = text.replace(/\s+/g, ' ').trim();
  if (!normalizedText) return null;

  const rawLinkMatch = normalizedText.match(
    /^\[Embedded GPDoc:\s*([^\]]+?)\]\(([^)\r\n]+?)\)$/i,
  );
  if (!rawLinkMatch?.[2]) return null;

  const href = normalizeEmbedHref(rawLinkMatch[2]);
  if (!href) return null;

  return {
    href,
    title: rawLinkMatch[1]?.trim() || 'Embedded GPDoc',
    sourceMarkdown: rawLinkMatch[0],
    attributes: {},
  };
}

function extractSourceEmbedDefinitions(sourceMarkdown: string): EmbedLinkMatch[] {
  if (!sourceMarkdown || typeof sourceMarkdown !== 'string') return [];

  const definitions: Array<EmbedLinkMatch & { order: number; position: number }> = [];
  const consumedFallbackRanges: SourceRange[] = [];
  const commentRegex = /<!--\s*gpdoc-embed\s*({[\s\S]*?})\s*-->/gi;
  const fallbackRegex = /\[Embedded GPDoc:\s*([^\]]+?)\]\(([^)\r\n]+?)\)/gi;

  let commentMatch: RegExpExecArray | null = commentRegex.exec(sourceMarkdown);
  let order = 0;
  while (commentMatch) {
    const embed = parseEmbedCommentMatch(commentMatch[0]);
    if (embed) {
      const remainder = sourceMarkdown.slice(commentRegex.lastIndex);
      const adjacentFallback = remainder.match(
        /^(?:[ \t]*\r?\n)+[ \t]*(\[Embedded GPDoc:\s*([^\]]+?)\]\(([^)\r\n]+?)\))/i,
      );

      if (adjacentFallback?.[1] && adjacentFallback[3]) {
        const fallbackHref = normalizeEmbedHref(adjacentFallback[3]);
        if (!embed.href || embed.href === fallbackHref) {
          const fallbackTitle = adjacentFallback[2]?.trim() || embed.title;
          const combinedSource = `${commentMatch[0].trim()}\n${adjacentFallback[1].trim()}`;
          embed.href = fallbackHref || embed.href;
          embed.title = fallbackTitle || embed.title;
          embed.sourceMarkdown = combinedSource;
          const fallbackStart =
            commentRegex.lastIndex + adjacentFallback[0].lastIndexOf(adjacentFallback[1]);
          consumedFallbackRanges.push({
            start: fallbackStart,
            end: fallbackStart + adjacentFallback[1].length,
          });
        }
      }

      definitions.push({
        ...embed,
        order: order++,
        position: commentMatch.index,
      });
    }
    commentMatch = commentRegex.exec(sourceMarkdown);
  }

  let fallbackMatch: RegExpExecArray | null = fallbackRegex.exec(sourceMarkdown);
  while (fallbackMatch) {
    const start = fallbackMatch.index;
    const end = start + fallbackMatch[0].length;
    const alreadyConsumed = consumedFallbackRanges.some(
      (range) => start >= range.start && end <= range.end,
    );
    if (!alreadyConsumed) {
      const embed = findRawEmbedFallbackLinkMatch(fallbackMatch[0]);
      if (embed) {
        definitions.push({
          ...embed,
          order: order++,
          position: start,
        });
      }
    }
    fallbackMatch = fallbackRegex.exec(sourceMarkdown);
  }

  return definitions.sort((a, b) => a.position - b.position || a.order - b.order);
}

function buildSourceEmbedQueues(
  sourceMarkdown: string,
): Map<string, EmbedLinkMatch[]> {
  const queues = new Map<string, EmbedLinkMatch[]>();
  const definitions = extractSourceEmbedDefinitions(sourceMarkdown);
  definitions.forEach((definition) => {
    const key = normalizeEmbedHref(definition.href);
    if (!key) return;
    const queue = queues.get(key) || [];
    queue.push({
      href: key,
      title: definition.title,
      sourceMarkdown: definition.sourceMarkdown,
      type: definition.type,
      attributes: definition.attributes,
    });
    queues.set(key, queue);
  });
  return queues;
}

function consumeSourceEmbedMatch(
  sourceEmbedQueues: Map<string, EmbedLinkMatch[]>,
  match: EmbedLinkMatch,
): EmbedLinkMatch | null {
  const key = normalizeEmbedHref(match.href);
  if (!key) return null;
  const queue = sourceEmbedQueues.get(key);
  if (!queue?.length) return null;
  const sourceMatch = queue.shift() || null;
  if (!queue.length) {
    sourceEmbedQueues.delete(key);
  }
  if (!sourceMatch) return null;
  return {
    href: match.href,
    title: sourceMatch.title || match.title,
    sourceMarkdown: sourceMatch.sourceMarkdown || match.sourceMarkdown,
    type: sourceMatch.type || match.type,
    attributes: sourceMatch.attributes || match.attributes,
  };
}

// @spec EDITOR-GPDOC-DATA-003, EDITOR-GPDOC-DATA-004
function getVariableDataSource(previewContext: SpecialPreviewContext): unknown {
  if (Object.prototype.hasOwnProperty.call(previewContext, 'data')) {
    return previewContext.data ?? {};
  }
  const previewData = previewContext?.data;
  const hostData = window.gpdocData?.meta?.data ?? window.gpdocData?.data;
  if (previewData && typeof previewData === 'object') {
    if (Array.isArray(previewData)) {
      return previewData.length > 0 ? previewData : hostData ?? previewData;
    }
    if (Object.keys(previewData as Record<string, unknown>).length > 0) {
      return previewData;
    }
  }
  return hostData ?? previewData ?? {};
}

function rangesOverlap(
  a: { start: number; end: number },
  b: { start: number; end: number },
): boolean {
  return a.start < b.end && b.start < a.end;
}

// @spec AI-COPILOT-082
function dispatchSpecialEdit(detail: SpecialEditDetail, source: HTMLElement) {
  window.dispatchEvent(
    new CustomEvent('gpdoc-beta-edit-special', { detail: {...detail, sourceEditor: source.closest('.gpdoc-editor-root')?.querySelector('.ProseMirror')} }),
  );
}

function dispatchSpecialRemove(detail: SpecialEditDetail, source: HTMLElement) {
  window.dispatchEvent(
    new CustomEvent('gpdoc-beta-remove-special', { detail: {...detail, sourceEditor: source.closest('.gpdoc-editor-root')?.querySelector('.ProseMirror')} }),
  );
}

// @spec EDITOR-GPDOC-VARIABLE-009, EDITOR-GPDOC-VARIABLE-010, EDITOR-GPDOC-VARIABLE-011
function dispatchVariableEdit(detail: VariableEditDetail, previewContext: SpecialPreviewContext) {
  if (previewContext.onDataVariablesOpen) {
    previewContext.onDataVariablesOpen(Object.freeze({ ...detail }));
    return;
  }
  window.dispatchEvent(
    new CustomEvent<VariableEditDetail>('gpdoc-beta-open-data-variables', {
      detail,
    }),
  );
}

function createActionButton(
  label: string,
  detail: SpecialEditDetail,
  action: SpecialAction,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `gpdoc-preview-action-btn ${
    action === 'remove' ? 'gpdoc-preview-remove-btn' : 'gpdoc-preview-edit-btn'
  }`;
  button.textContent = label;
  button.setAttribute('contenteditable', 'false');
  button.title = label;
  let lastDispatchAt = 0;
  const tryDispatchFromEvent = () => {
    const now = Date.now();
    if (now - lastDispatchAt < 80) {
      return;
    }
    lastDispatchAt = now;
    if (action === 'remove') {
      dispatchSpecialRemove(detail, button);
      return;
    }
    dispatchSpecialEdit(detail, button);
  };
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('pointerup', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  return button;
}

function getMermaidDownloadFilename(
  detail: DiagramEditDetail,
  extension: 'svg' | 'png',
  variant?: string,
): string {
  const variantSuffix = variant ? `-${variant}` : '';
  return `gpdoc-mermaid-${detail.occurrence + 1}-${hashString(detail.code).slice(0, 8)}${variantSuffix}.${extension}`;
}

function getRenderedMermaidSvg(contentRoot: ParentNode): SVGSVGElement | null {
  const svg = contentRoot.querySelector('svg');
  return svg && svg.nodeName.toLowerCase() === 'svg'
    ? (svg as SVGSVGElement)
    : null;
}

function parseSvgLength(value: string | null): number | null {
  if (!value || value.includes('%')) {
    return null;
  }

  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

type MermaidSvgDimensions = {
  height: number;
  width: number;
};

type MermaidSvgDimensionMode = 'natural' | 'rendered';

type MermaidPngExportSize = 'original' | 'full' | 'large';

type MermaidPngExportSettings = {
  dimensionMode: MermaidSvgDimensionMode;
  filenameVariant?: string;
  scale: number | 'device';
};

type MermaidViewerState = {
  offsetX: number;
  offsetY: number;
  zoom: number;
};

const FALLBACK_MERMAID_SVG_DIMENSIONS: MermaidSvgDimensions = {
  height: 800,
  width: 1200,
};

const MERMAID_PNG_EXPORT_SETTINGS: Record<MermaidPngExportSize, MermaidPngExportSettings> = {
  original: {
    dimensionMode: 'rendered',
    scale: 'device',
  },
  full: {
    dimensionMode: 'natural',
    filenameVariant: 'full-size',
    scale: 1,
  },
  large: {
    dimensionMode: 'natural',
    filenameVariant: 'large',
    scale: 2,
  },
};

function normalizeSvgDimensions(width: number | null, height: number | null): MermaidSvgDimensions | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || !width || !height) {
    return null;
  }

  return {
    height: Math.max(1, Math.ceil(height)),
    width: Math.max(1, Math.ceil(width)),
  };
}

function getMermaidSvgViewBoxDimensions(svg: SVGSVGElement): MermaidSvgDimensions | null {
  const viewBoxParts = svg
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);

  if (!viewBoxParts || viewBoxParts.length < 4) {
    return null;
  }

  const viewBoxWidth = Number.isFinite(viewBoxParts[2]) ? Math.abs(viewBoxParts[2]) : null;
  const viewBoxHeight = Number.isFinite(viewBoxParts[3]) ? Math.abs(viewBoxParts[3]) : null;
  return normalizeSvgDimensions(viewBoxWidth, viewBoxHeight);
}

function getMermaidSvgAttributeDimensions(svg: SVGSVGElement): MermaidSvgDimensions | null {
  return normalizeSvgDimensions(
    parseSvgLength(svg.getAttribute('width')),
    parseSvgLength(svg.getAttribute('height')),
  );
}

function getMermaidSvgRenderedDimensions(svg: SVGSVGElement): MermaidSvgDimensions | null {
  const rect = svg.getBoundingClientRect();
  return normalizeSvgDimensions(rect.width, rect.height);
}

function getMermaidSvgDimensions(
  svg: SVGSVGElement,
  mode: MermaidSvgDimensionMode = 'rendered',
): MermaidSvgDimensions {
  const renderedDimensions = getMermaidSvgRenderedDimensions(svg);
  const attributeDimensions = getMermaidSvgAttributeDimensions(svg);
  const viewBoxDimensions = getMermaidSvgViewBoxDimensions(svg);

  if (mode === 'natural') {
    return viewBoxDimensions
      ?? attributeDimensions
      ?? renderedDimensions
      ?? FALLBACK_MERMAID_SVG_DIMENSIONS;
  }

  return renderedDimensions
    ?? attributeDimensions
    ?? viewBoxDimensions
    ?? FALLBACK_MERMAID_SVG_DIMENSIONS;
}

function serializeMermaidSvg(
  contentRoot: ParentNode,
  dimensionMode: MermaidSvgDimensionMode = 'rendered',
): { height: number; svgText: string; width: number } | null {
  const svg = getRenderedMermaidSvg(contentRoot);
  if (!svg) {
    return null;
  }

  const clone = svg.cloneNode(true) as SVGSVGElement;
  const dimensions = getMermaidSvgDimensions(svg, dimensionMode);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(dimensions.width));
  clone.setAttribute('height', String(dimensions.height));

  return {
    ...dimensions,
    svgText: new XMLSerializer().serializeToString(clone),
  };
}

function triggerDownloadUrl(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function triggerDownloadBlob(blob: Blob, filename: string): void {
  const urlApi = typeof URL !== 'undefined' ? URL : null;
  if (!urlApi?.createObjectURL) {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        triggerDownloadUrl(reader.result, filename);
      }
    };
    reader.readAsDataURL(blob);
    return;
  }

  const url = urlApi.createObjectURL(blob);
  triggerDownloadUrl(url, filename);
  window.setTimeout(() => {
    urlApi.revokeObjectURL(url);
  }, 1000);
}

function postMermaidDownloadToVsCode(
  format: 'svg' | 'png',
  filename: string,
  mimeType: string,
  encoding: 'base64' | 'utf8',
  content: string,
): boolean {
  const vscodeApi = window.vscode;
  if (!vscodeApi?.postMessage) {
    return false;
  }

  try {
    vscodeApi.postMessage({
      type: 'saveMermaidDiagram',
      format,
      filename,
      mimeType,
      encoding,
      content,
    });
    return true;
  } catch {
    return false;
  }
}

function getBlobBase64Content(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Could not read Mermaid export data'));
        return;
      }
      const commaIndex = reader.result.indexOf(',');
      resolve(commaIndex >= 0 ? reader.result.slice(commaIndex + 1) : reader.result);
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Could not read Mermaid export data'));
    };
    reader.readAsDataURL(blob);
  });
}

function triggerMermaidDownloadBlob(
  blob: Blob,
  filename: string,
  format: 'svg' | 'png',
  mimeType: string,
): void {
  if (!window.vscode?.postMessage) {
    triggerDownloadBlob(blob, filename);
    return;
  }

  void getBlobBase64Content(blob)
    .then((content) => {
      if (!postMermaidDownloadToVsCode(format, filename, mimeType, 'base64', content)) {
        triggerDownloadBlob(blob, filename);
      }
    })
    .catch(() => {
      triggerDownloadBlob(blob, filename);
    });
}

function showMermaidDownloadError(message: string): void {
  const vscodeApi = window.vscode;
  if (vscodeApi?.postMessage) {
    vscodeApi.postMessage({
      type: 'showError',
      message,
    });
    return;
  }
  console.error(message);
}

function getSvgDataUrl(svgText: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
}

function getMermaidPngExportScale(settings: MermaidPngExportSettings): number {
  if (settings.scale === 'device') {
    return Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  }
  return Math.max(1, settings.scale);
}

function downloadMermaidSvg(contentRoot: ParentNode, detail: DiagramEditDetail): void {
  const serialized = serializeMermaidSvg(contentRoot);
  if (!serialized) {
    showMermaidDownloadError('Could not find a rendered Mermaid diagram to export.');
    return;
  }

  const filename = getMermaidDownloadFilename(detail, 'svg');
  if (postMermaidDownloadToVsCode('svg', filename, 'image/svg+xml', 'utf8', serialized.svgText)) {
    return;
  }

  triggerDownloadBlob(new Blob([serialized.svgText], { type: 'image/svg+xml;charset=utf-8' }), filename);
}

function downloadMermaidPng(
  contentRoot: ParentNode,
  detail: DiagramEditDetail,
  size: MermaidPngExportSize = 'original',
): void {
  const settings = MERMAID_PNG_EXPORT_SETTINGS[size];
  const serialized = serializeMermaidSvg(contentRoot, settings.dimensionMode);
  if (!serialized) {
    showMermaidDownloadError('Could not find a rendered Mermaid diagram to export.');
    return;
  }
  if (typeof Image === 'undefined') {
    showMermaidDownloadError('PNG export is not available in this editor environment.');
    return;
  }

  const image = new Image();

  image.onload = () => {
    try {
      const scale = getMermaidPngExportScale(settings);
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(serialized.width * scale);
      canvas.height = Math.ceil(serialized.height * scale);

      const context = canvas.getContext('2d');
      if (!context) {
        showMermaidDownloadError('Could not create a PNG renderer for the Mermaid diagram.');
        return;
      }

      context.scale(scale, scale);
      context.clearRect(0, 0, serialized.width, serialized.height);
      context.drawImage(image, 0, 0, serialized.width, serialized.height);

      canvas.toBlob((pngBlob) => {
        if (!pngBlob) {
          showMermaidDownloadError('Could not create a PNG file from the Mermaid diagram.');
          return;
        }
        triggerMermaidDownloadBlob(
          pngBlob,
          getMermaidDownloadFilename(detail, 'png', settings.filenameVariant),
          'png',
          'image/png',
        );
      }, 'image/png');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showMermaidDownloadError(`Could not create a PNG file from the Mermaid diagram: ${message}`);
    }
  };
  image.onerror = () => {
    showMermaidDownloadError('Could not load the Mermaid SVG for PNG export.');
  };
  image.src = getSvgDataUrl(serialized.svgText);
}

function getContentRootDocument(contentRoot: ParentNode): Document {
  const rootLike = contentRoot as ParentNode & {
    host?: { ownerDocument?: Document };
    ownerDocument?: Document;
  };

  return rootLike.ownerDocument ?? rootLike.host?.ownerDocument ?? document;
}

function createMermaidViewerControlButton(
  ownerDocument: Document,
  label: string,
  title: string,
  onClick: () => void,
): HTMLButtonElement {
  const button = ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'gpdoc-mermaid-viewer-control-btn';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
}

function openMermaidDiagramModal(contentRoot: ParentNode): void {
  const serialized = serializeMermaidSvg(contentRoot, 'natural');
  if (!serialized) {
    showMermaidDownloadError('Could not find a rendered Mermaid diagram to view.');
    return;
  }

  const ownerDocument = getContentRootDocument(contentRoot);
  const ownerWindow = ownerDocument.defaultView ?? window;
  ownerDocument.querySelector('.gpdoc-mermaid-modal-backdrop')?.remove();

  const backdrop = ownerDocument.createElement('div');
  backdrop.className = 'gpdoc-mermaid-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'Mermaid diagram viewer');

  const modal = ownerDocument.createElement('div');
  modal.className = 'gpdoc-mermaid-modal';

  const closeButton = ownerDocument.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'gpdoc-mermaid-modal-close';
  closeButton.textContent = 'x';
  closeButton.title = 'Close diagram viewer';
  closeButton.setAttribute('aria-label', 'Close diagram viewer');

  const viewport = ownerDocument.createElement('div');
  viewport.className = 'gpdoc-mermaid-modal-viewport';
  viewport.tabIndex = 0;

  const canvas = ownerDocument.createElement('div');
  canvas.className = 'gpdoc-mermaid-modal-canvas';
  canvas.innerHTML = serialized.svgText;
  viewport.append(canvas);

  const state: MermaidViewerState = {
    offsetX: 0,
    offsetY: 0,
    zoom: 1,
  };

  const applyTransform = () => {
    canvas.style.transform = `translate(${state.offsetX}px, ${state.offsetY}px) scale(${state.zoom})`;
  };

  const fitToViewport = () => {
    const viewportRect = viewport.getBoundingClientRect();
    const availableWidth = Math.max(160, viewportRect.width - 96);
    const availableHeight = Math.max(160, viewportRect.height - 96);
    const fitScale = Math.min(
      1,
      availableWidth / serialized.width,
      availableHeight / serialized.height,
    );
    state.zoom = Math.max(0.1, fitScale);
    state.offsetX = 0;
    state.offsetY = 0;
    applyTransform();
  };

  const zoomBy = (factor: number) => {
    state.zoom = Math.max(0.1, Math.min(8, state.zoom * factor));
    applyTransform();
  };

  const panBy = (deltaX: number, deltaY: number) => {
    state.offsetX += deltaX;
    state.offsetY += deltaY;
    applyTransform();
  };

  const controls = ownerDocument.createElement('div');
  controls.className = 'gpdoc-mermaid-viewer-controls';
  controls.append(
    ownerDocument.createElement('span'),
    createMermaidViewerControlButton(ownerDocument, '^', 'Pan up', () => panBy(0, -80)),
    createMermaidViewerControlButton(ownerDocument, '+', 'Zoom in', () => zoomBy(1.2)),
    createMermaidViewerControlButton(ownerDocument, '<', 'Pan left', () => panBy(-80, 0)),
    createMermaidViewerControlButton(ownerDocument, '0', 'Reset view', fitToViewport),
    createMermaidViewerControlButton(ownerDocument, '>', 'Pan right', () => panBy(80, 0)),
    ownerDocument.createElement('span'),
    createMermaidViewerControlButton(ownerDocument, 'v', 'Pan down', () => panBy(0, 80)),
    createMermaidViewerControlButton(ownerDocument, '-', 'Zoom out', () => zoomBy(1 / 1.2)),
  );

  const closeModal = () => {
    ownerWindow.removeEventListener('keydown', handleKeyDown);
    ownerWindow.removeEventListener('resize', fitToViewport);
    backdrop.remove();
  };

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
    }
  }

  let dragStart: { offsetX: number; offsetY: number; pointerX: number; pointerY: number } | null = null;
  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    viewport.classList.add('is-dragging');
    viewport.setPointerCapture(event.pointerId);
    dragStart = {
      offsetX: state.offsetX,
      offsetY: state.offsetY,
      pointerX: event.clientX,
      pointerY: event.clientY,
    };
  });
  viewport.addEventListener('pointermove', (event) => {
    if (!dragStart) return;
    state.offsetX = dragStart.offsetX + event.clientX - dragStart.pointerX;
    state.offsetY = dragStart.offsetY + event.clientY - dragStart.pointerY;
    applyTransform();
  });
  const endDrag = (event: PointerEvent) => {
    if (!dragStart) return;
    dragStart = null;
    viewport.classList.remove('is-dragging');
    if (viewport.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
  };
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);
  viewport.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1);
  }, { passive: false });

  closeButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeModal();
  });
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) {
      event.preventDefault();
      closeModal();
    }
  });
  ownerWindow.addEventListener('keydown', handleKeyDown);
  ownerWindow.addEventListener('resize', fitToViewport);

  modal.append(closeButton, viewport, controls);
  backdrop.append(modal);
  ownerDocument.body.append(backdrop);
  const schedule =
    ownerWindow.requestAnimationFrame ??
    ((callback: FrameRequestCallback) => ownerWindow.setTimeout(() => callback(Date.now()), 16));
  schedule(() => {
    fitToViewport();
    viewport.focus({ preventScroll: true });
  });
}

function createMermaidViewButton(
  contentRoot: ParentNode,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gpdoc-preview-action-btn gpdoc-preview-view-btn';
  button.textContent = 'View Diagram';
  button.title = 'View diagram';
  button.setAttribute('contenteditable', 'false');
  const openViewer = () => {
    openMermaidDiagramModal(contentRoot);
  };
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('pointerup', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openViewer();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    openViewer();
  });
  return button;
}

function closeMermaidDownloadMenus(currentGroup: HTMLElement): void {
  currentGroup.ownerDocument
    .querySelectorAll('.gpdoc-preview-download-group.is-open')
    .forEach((group) => {
      if (group === currentGroup) {
        return;
      }
      group.classList.remove('is-open');
      group
        .querySelector('.gpdoc-preview-download-btn')
        ?.setAttribute('aria-expanded', 'false');
    });
}

function createMermaidDownloadOption(
  label: string,
  contentRoot: ParentNode,
  detail: DiagramEditDetail,
  format: 'svg' | 'png',
  group: HTMLElement,
  pngSize: MermaidPngExportSize = 'original',
  title?: string,
): HTMLButtonElement {
  const option = document.createElement('button');
  option.type = 'button';
  option.className = 'gpdoc-preview-download-option';
  option.textContent = label;
  if (title) {
    option.title = title;
  }
  option.setAttribute('contenteditable', 'false');
  option.setAttribute('role', 'menuitem');
  const runDownload = () => {
    if (format === 'svg') {
      downloadMermaidSvg(contentRoot, detail);
    } else {
      downloadMermaidPng(contentRoot, detail, pngSize);
    }
    group.classList.remove('is-open');
    group
      .querySelector('.gpdoc-preview-download-btn')
      ?.setAttribute('aria-expanded', 'false');
  };

  option.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  option.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    runDownload();
  });
  option.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    runDownload();
  });

  return option;
}

function createMermaidDownloadGroup(
  detail: DiagramEditDetail,
  contentRoot: ParentNode,
): HTMLElement {
  const group = document.createElement('span');
  group.className = 'gpdoc-preview-download-group';
  group.setAttribute('contenteditable', 'false');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gpdoc-preview-action-btn gpdoc-preview-download-btn';
  button.textContent = 'Download';
  button.title = 'Download diagram';
  button.setAttribute('contenteditable', 'false');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.className = 'gpdoc-preview-download-menu';
  menu.setAttribute('role', 'menu');
  menu.append(
    createMermaidDownloadOption('SVG', contentRoot, detail, 'svg', group),
    createMermaidDownloadOption(
      'PNG Original',
      contentRoot,
      detail,
      'png',
      group,
      'original',
      'Export the diagram at the preview size.',
    ),
    createMermaidDownloadOption(
      'PNG Full Size',
      contentRoot,
      detail,
      'png',
      group,
      'full',
      'Export the diagram at its natural SVG size.',
    ),
    createMermaidDownloadOption(
      'PNG Large',
      contentRoot,
      detail,
      'png',
      group,
      'large',
      'Export the diagram at 2x its natural SVG size.',
    ),
  );

  const toggleMenu = () => {
    closeMermaidDownloadMenus(group);
    const isOpen = group.classList.toggle('is-open');
    button.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  };

  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('pointerup', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleMenu();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    toggleMenu();
  });

  group.append(button, menu);
  return group;
}

function setPreviewControlsVisible(
  container: HTMLElement,
  visible: boolean,
  toggleButton?: HTMLButtonElement | null,
): void {
  container.classList.toggle('gpdoc-controls-visible', visible);
  const button =
    toggleButton ?? container.querySelector<HTMLButtonElement>('.gpdoc-preview-controls-toggle');
  if (button) {
    renderPreviewControlsToggleContent(button, visible);
    button.title = visible ? 'Hide preview controls' : 'Show preview edit controls';
    button.setAttribute(
      'aria-label',
      visible ? 'Hide preview controls' : 'Show preview edit controls',
    );
    button.setAttribute('aria-expanded', visible ? 'true' : 'false');
  }
  container
    .querySelector('.gpdoc-preview-actions')
    ?.setAttribute('aria-hidden', visible ? 'false' : 'true');
  if (!visible) {
    container
      .querySelectorAll('.gpdoc-preview-download-group.is-open')
      .forEach((group) => {
        group.classList.remove('is-open');
        group
          .querySelector('.gpdoc-preview-download-btn')
          ?.setAttribute('aria-expanded', 'false');
      });
  }
}

function appendPencilIcon(button: HTMLButtonElement, className: string): void {
  const svg = button.ownerDocument.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const body = button.ownerDocument.createElementNS(SVG_NS, 'path');
  body.setAttribute('d', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z');

  const baseline = button.ownerDocument.createElementNS(SVG_NS, 'path');
  baseline.setAttribute('d', 'M12 20h9');

  svg.append(body, baseline);
  button.append(svg);
}

function renderPreviewControlsToggleContent(
  button: HTMLButtonElement,
  visible: boolean,
): void {
  button.replaceChildren();
  button.dataset.controlState = visible ? 'open' : 'closed';

  if (visible) {
    button.textContent = 'Hide';
    return;
  }

  appendPencilIcon(button, 'gpdoc-preview-controls-icon');
}

function createPreviewControlsToggle(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gpdoc-preview-controls-toggle';
  renderPreviewControlsToggleContent(button, false);
  button.title = 'Show preview edit controls';
  button.setAttribute('contenteditable', 'false');
  button.setAttribute('aria-label', 'Show preview edit controls');
  button.setAttribute('aria-expanded', 'false');
  const toggleControls = () => {
    const container = button.closest('.gpdoc-render-preview') as HTMLElement | null;
    if (!container) return;
    setPreviewControlsVisible(
      container,
      !container.classList.contains('gpdoc-controls-visible'),
      button,
    );
  };
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('pointerup', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleControls();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    toggleControls();
  });
  return button;
}

function createPreviewActions(
  detail: SpecialEditDetail,
  editLabel: string,
  extraActions: HTMLElement[] = [],
): HTMLDivElement {
  const actions = document.createElement('div');
  actions.className = 'gpdoc-preview-actions';
  actions.setAttribute('aria-hidden', 'true');
  actions.append(
    createActionButton(editLabel, detail, 'edit'),
    ...extraActions,
    createActionButton('Remove', detail, 'remove'),
  );
  return actions;
}

function createPreviewContainer(
  className: string,
  detail: SpecialEditDetail,
): HTMLDivElement {
  const container = document.createElement('div');
  container.className = className;
  container.setAttribute('contenteditable', 'false');
  container.setAttribute('data-gpdoc-special-preview', 'true');
  container.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  container.addEventListener('dblclick', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dispatchSpecialEdit(detail, container);
  });
  return container;
}

// @spec EDITOR-GPDOC-PREVIEW-002, EDITOR-GPDOC-PREVIEW-004, EDITOR-GPDOC-PREVIEW-006
function createMermaidWidget(detail: DiagramEditDetail): HTMLElement {
  const container = createPreviewContainer(
    'gpdoc-render-preview gpdoc-mermaid-preview',
    detail,
  );
  const content = document.createElement('div');
  content.className = 'gpdoc-preview-content';
  const contentRoot = content.attachShadow
    ? content.attachShadow({ mode: 'open' })
    : content;
  const setMermaidContent = (html: string) => {
    contentRoot.innerHTML = `${MERMAID_SHADOW_BASE_CSS}${html}`;
  };
  const creationConfigSignature = getMermaidPreviewConfigSignature(
    createMermaidPreviewConfig(container),
  );
  const creationCacheKey = creationConfigSignature
    ? getMermaidRenderCacheKey(detail, creationConfigSignature)
    : '';
  const cachedSvgAtCreation = creationCacheKey
    ? mermaidRenderCache.get(creationCacheKey)?.svg
    : undefined;
  let renderedFromCacheAtCreation = false;

  if (cachedSvgAtCreation) {
    renderedFromCacheAtCreation = true;
    setMermaidContent(cachedSvgAtCreation);
    applyMermaidSvgTheme(container, contentRoot);
  } else {
    setMermaidContent('<span class="gpdoc-preview-placeholder">Rendering diagram...</span>');
  }
  container.append(
    content,
    createPreviewControlsToggle(),
    createPreviewActions(detail, 'Edit diagram', [
      createMermaidViewButton(contentRoot),
      createMermaidDownloadGroup(detail, contentRoot),
    ]),
  );
  const mermaidApi = window.mermaid;
  const renderSourceFallback = (error?: unknown) => {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : '';
    setMermaidContent(message
      ? `<div class="gpdoc-preview-error">Mermaid render error: ${escapeHtml(message)}</div><pre><code>${escapeHtml(detail.code)}</code></pre>`
      : `<div class="gpdoc-preview-error">Mermaid preview is unavailable in this editor.</div><pre><code>${escapeHtml(detail.code)}</code></pre>`);
  };

  const renderPreview = () => {
    if (!container.isConnected) {
      return;
    }

    if (!mermaidApi?.initialize || !mermaidApi.render) {
      renderSourceFallback();
      return;
    }

    let configSignature = '';
    try {
      configSignature = initializeMermaidPreview(mermaidApi, container);
    } catch (error) {
      renderSourceFallback(error);
      return;
    }

    const applyRenderedSvg = (svg: string) => {
      if (!container.isConnected) {
        return;
      }
      setMermaidContent(svg);
      applyMermaidSvgTheme(container, contentRoot);
      const schedule =
        container.ownerDocument?.defaultView?.requestAnimationFrame ??
        ((callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 16));
      schedule(() => {
        if (!container.isConnected) return;
        applyMermaidSvgTheme(container, contentRoot);
      });
    };

    const cacheKey = getMermaidRenderCacheKey(detail, configSignature);
    const cachedRender = mermaidRenderCache.get(cacheKey);
    if (cachedRender?.svg) {
      applyRenderedSvg(cachedRender.svg);
      return;
    }
    if (cachedRender?.promise) {
      cachedRender.promise
        .then(applyRenderedSvg)
        .catch((error) => {
          if (!container.isConnected) return;
          renderSourceFallback(error);
        });
      return;
    }

    const renderId = `gpdoc-mermaid-preview-${mermaidRenderCounter++}`;
    const renderPromise = Promise.resolve()
      .then(() => mermaidApi.render?.(renderId, detail.code))
      .then((rendered) => {
        if (!rendered?.svg) {
          throw new Error('Mermaid render returned no SVG');
        }
        const cacheEntry = mermaidRenderCache.get(cacheKey);
        if (cacheEntry) {
          cacheEntry.svg = rendered.svg;
        }
        return rendered.svg;
      })
      .catch((error) => {
        mermaidRenderCache.delete(cacheKey);
        throw error;
      });

    rememberMermaidRender(cacheKey, { promise: renderPromise });
    renderPromise
      .then(applyRenderedSvg)
      .catch((error) => {
        if (!container.isConnected) return;
        renderSourceFallback(error);
      });
  };

  const scheduleRenderWhenConnected = (attempt = 0) => {
    const schedule =
      container.ownerDocument?.defaultView?.requestAnimationFrame ??
      ((callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 16));

    schedule(() => {
      if (!container.isConnected) {
        if (attempt < MAX_MERMAID_CONNECT_ATTEMPTS) {
          scheduleRenderWhenConnected(attempt + 1);
        }
        return;
      }

      renderPreview();
    });
  };

  if (
    !renderedFromCacheAtCreation &&
    mermaidApi?.initialize &&
    mermaidApi.render &&
    typeof mermaidApi.render === 'function'
  ) {
    scheduleRenderWhenConnected();
  } else if (!renderedFromCacheAtCreation) {
    renderSourceFallback();
  }

  return container;
}

export function __createMermaidWidgetForTest(detail: DiagramEditDetail): HTMLElement {
  return createMermaidWidget(detail);
}

export function __clearMermaidPreviewCacheForTest(): void {
  mermaidRenderCache.clear();
  mermaidPreviewConfigSignature = '';
}

export function __createKatexWidgetForTest(detail: FormulaEditDetail): HTMLElement {
  return createKatexWidget(detail);
}

export function __createInlineVariableWidgetForTest(
  detail: VariableEditDetail,
  previewContext: SpecialPreviewContext,
): HTMLElement {
  return createInlineVariableWidget(detail, previewContext);
}

function hasFormulaPreview(target: HTMLElement): boolean {
  return !!target.querySelector('.katex') && !target.querySelector('.katex-error, .gpdoc-preview-error');
}

// @spec EDITOR-GPDOC-PREVIEW-001, EDITOR-GPDOC-PREVIEW-004, EDITOR-GPDOC-PREVIEW-006
// @spec EDITOR-GPDOC-FORMULA-EXPORT-001, EDITOR-GPDOC-FORMULA-EXPORT-004
function createKatexWidget(detail: FormulaEditDetail): HTMLElement {
  const isBlock = detail.displayMode === 'block';
  const container = createPreviewContainer(
    `gpdoc-render-preview gpdoc-katex-preview ${isBlock ? 'block' : 'inline'}`,
    detail,
  );
  const content = document.createElement('div');
  content.className = 'gpdoc-preview-content';
  container.append(content, createPreviewControlsToggle(), createPreviewActions(detail, 'Edit formula', [
    createFormulaDownloadGroup(detail, () => hasFormulaPreview(content)),
  ]));

  try {
    if (window.katex?.renderToString) {
      content.innerHTML = window.katex.renderToString(detail.latex, {
        throwOnError: false,
        displayMode: isBlock,
      });
    } else {
      content.innerHTML = `<div class="gpdoc-preview-error">Formula preview is unavailable in this editor.</div><code>${escapeHtml(detail.latex)}</code>`;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    content.innerHTML = `<div class="gpdoc-preview-error">KaTeX render error: ${escapeHtml(message)}</div>`;
  }

  return container;
}

// @spec EDITOR-GPDOC-FORMULA-EXPORT-001, EDITOR-GPDOC-FORMULA-EXPORT-004
function createInlineKatexWidget(detail: FormulaEditDetail): HTMLElement {
  const container = document.createElement('span');
  container.className = 'gpdoc-inline-katex-preview';
  container.setAttribute('contenteditable', 'false');
  container.setAttribute('data-gpdoc-special-preview', 'true');
  container.setAttribute('data-gpdoc-inline-editable', 'true');
  container.setAttribute('role', 'button');
  container.setAttribute('tabindex', '0');
  container.title = 'Click to edit formula';
  let lastDispatchAt = 0;
  const tryDispatchFromEvent = () => {
    const now = Date.now();
    if (now - lastDispatchAt < 80) {
      return;
    }
    lastDispatchAt = now;
    dispatchSpecialEdit(detail, container);
  };
  container.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  container.addEventListener('pointerup', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  container.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  container.addEventListener('dblclick', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });

  try {
    if (window.katex?.renderToString) {
      container.innerHTML = window.katex.renderToString(detail.latex, {
        throwOnError: false,
        displayMode: false,
      });
    } else {
      container.innerHTML = `<span class="gpdoc-preview-error">Formula preview is unavailable in this editor.</span><code>${escapeHtml(detail.latex)}</code>`;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    container.innerHTML = `<span class="gpdoc-preview-error">KaTeX render error: ${escapeHtml(message)}</span>`;
  }

  const wrapper = document.createElement('span');
  wrapper.className = 'gpdoc-inline-formula';
  wrapper.contentEditable = 'false';
  wrapper.setAttribute('data-gpdoc-special-preview', 'true');
  wrapper.append(container, createFormulaDownloadGroup(detail, () => hasFormulaPreview(container)));
  return wrapper;
}

// @spec EDITOR-GPDOC-VARIABLE-004, EDITOR-GPDOC-VARIABLE-005, EDITOR-GPDOC-VARIABLE-006, EDITOR-GPDOC-VARIABLE-007, EDITOR-GPDOC-VARIABLE-018, EDITOR-GPDOC-VARIABLE-019
function createInlineVariableWidget(
  detail: VariableEditDetail,
  previewContext: SpecialPreviewContext,
): HTMLElement {
  const container = document.createElement('span');
  container.className = 'gpdoc-inline-variable-preview';
  if (!detail.resolved) {
    container.classList.add('gpdoc-inline-variable-preview-unresolved');
  }
  container.setAttribute('contenteditable', 'false');
  container.setAttribute('data-gpdoc-special-preview', 'true');
  container.setAttribute('data-gpdoc-variable-path', detail.path);
  container.setAttribute('role', 'button');
  container.setAttribute('tabindex', '0');
  container.setAttribute(
    'aria-label',
    `${detail.resolved ? 'Resolved' : 'Unresolved'} variable ${detail.path}. Open Data and Variables`,
  );
  container.title = 'Click to edit data & variables';
  container.textContent = detail.renderedValue;
  let lastDispatchAt = 0;
  const tryDispatchFromEvent = () => {
    const now = Date.now();
    if (now - lastDispatchAt < 80) {
      return;
    }
    lastDispatchAt = now;
    dispatchVariableEdit(detail, previewContext);
  };
  container.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  container.addEventListener('pointerup', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  container.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    tryDispatchFromEvent();
  });
  return container;
}

function findEmbedLinkMatch(node: ProseMirrorNode): EmbedLinkMatch | null {
  if (node.type.name === 'gpdocReference') {
    const type = node.attrs.type;
    const target = node.attrs.target;
    return {href:target,title:'Embedded GPDoc',type,attributes:{[type]:target},sourceMarkdown:`<gpdoc ${type}="${target}"></gpdoc>`};
  }
  if (node.type.name !== 'paragraph' || node.childCount === 0) return null;

  let href = '';
  let text = '';
  let sawLinkContent = false;
  let invalidContent = false;

  node.forEach((child) => {
    const childText = child.textContent || '';
    const trimmedText = childText.trim();
    const linkMark = child.marks.find(
      (mark) =>
        mark.type.name === 'link' && typeof mark.attrs?.href === 'string',
    );

    if (!trimmedText) {
      if (linkMark) {
        text += childText;
      }
      return;
    }

    if (!child.isText || !linkMark) {
      invalidContent = true;
      return;
    }

    const childHref = `${linkMark.attrs.href || ''}`.trim();
    if (!childHref) {
      invalidContent = true;
      return;
    }

    if (!href) {
      href = childHref;
    } else if (href !== childHref) {
      invalidContent = true;
      return;
    }

    text += childText;
    sawLinkContent = true;
  });

  if (invalidContent || !sawLinkContent || !href) {
    return findRawEmbedFallbackLinkMatch(node.textContent || '');
  }

  const normalizedText = text.replace(/\s+/g, ' ').trim();
  const titleMatch = normalizedText.match(/^Embedded GPDoc:\s*(.+)$/i);
  if (!titleMatch) {
    return findRawEmbedFallbackLinkMatch(node.textContent || '');
  }

  return {
    href,
    title: titleMatch[1]?.trim() || 'Embedded GPDoc',
    sourceMarkdown: `[${normalizedText}](${href})`,
    attributes: {},
  };
}

function findEmbedCommentBlockMatch(
  blocks: BlockEntry[],
  startIndex: number,
): {
  embed: EmbedLinkMatch;
  endIndex: number;
  anchorPos: number;
  hideRanges: Array<{ from: number; to: number }>;
} | null {
  const startBlock = blocks[startIndex];
  if (!startBlock || startBlock.node.type.name !== 'paragraph') return null;

  let combinedText = '';
  let commentMatch: EmbedLinkMatch | null = null;
  let commentEndIndex = startIndex;

  for (let offset = 0; startIndex + offset < blocks.length; offset += 1) {
    const candidate = blocks[startIndex + offset];
    if (!candidate || candidate.node.type.name !== 'paragraph') break;
    if (candidate.parent !== startBlock.parent) break;
    if (candidate.index !== startBlock.index + offset) break;

    combinedText += `${combinedText ? '\n' : ''}${candidate.node.textContent || ''}`;
    commentMatch = parseEmbedCommentMatch(combinedText);
    if (commentMatch) {
      commentEndIndex = startIndex + offset;
      break;
    }

    if (combinedText.includes('-->') || offset >= 5) {
      break;
    }
  }

  if (!commentMatch) return null;

  const hideRanges: Array<{ from: number; to: number }> = [];
  for (let index = startIndex; index <= commentEndIndex; index += 1) {
    const block = blocks[index];
    hideRanges.push({
      from: block.pos,
      to: block.pos + block.node.nodeSize,
    });
  }

  let endIndex = commentEndIndex;
  let anchorPos = blocks[commentEndIndex].pos + blocks[commentEndIndex].node.nodeSize;
  const fallbackBlock = blocks[commentEndIndex + 1];
  if (
    fallbackBlock &&
    fallbackBlock.node.type.name === 'paragraph' &&
    fallbackBlock.parent === startBlock.parent &&
    fallbackBlock.index === blocks[commentEndIndex].index + 1
  ) {
    const fallbackMatch = findEmbedLinkMatch(fallbackBlock.node);
    if (fallbackMatch && fallbackMatch.href === commentMatch.href) {
      hideRanges.push({
        from: fallbackBlock.pos,
        to: fallbackBlock.pos + fallbackBlock.node.nodeSize,
      });
      endIndex = commentEndIndex + 1;
      anchorPos = fallbackBlock.pos + fallbackBlock.node.nodeSize;
      if (
        (!commentMatch.title || commentMatch.title === 'Embedded GPDoc') &&
        fallbackMatch.title
      ) {
        commentMatch.title = fallbackMatch.title;
      }
      commentMatch.sourceMarkdown = `${commentMatch.sourceMarkdown}\n${fallbackMatch.sourceMarkdown}`;
    }
  }

  return {
    embed: commentMatch,
    endIndex,
    anchorPos,
    hideRanges,
  };
}

function createEmbedLinkWidget(
  match: EmbedLinkMatch,
  previewContext: SpecialPreviewContext,
): HTMLElement {
  const container = document.createElement('div');
  container.className = 'gpdoc-embed-preview-host';
  container.setAttribute('contenteditable', 'false');
  container.setAttribute('data-gpdoc-special-preview', 'true');
  container.setAttribute('data-gpdoc-embed-cue', 'EMB');
  container.setAttribute('title', 'Embedded file preview');

  const content = document.createElement('div');
  content.className = 'gpdoc-render-preview gpdoc-embed-preview-loading';
  content.innerHTML =
    '<span class="gpdoc-preview-placeholder">Loading embedded content...</span>';
  container.appendChild(content);

  const renderEmbedPreview = previewContext.renderEmbedPreview;
  if (typeof renderEmbedPreview !== 'function') {
    content.innerHTML =
      '<div class="gpdoc-preview-error">Embed preview unavailable</div>';
    return container;
  }

  Promise.resolve()
    .then(() =>
      renderEmbedPreview(content, {
        target: match.href,
        title: match.title,
        type: match.type,
        attributes: match.attributes,
        frame: match.attributes?.frame as boolean | number | string | undefined,
        sourceMarkdown: match.sourceMarkdown,
      }),
    )
    .catch((error) => {
      if (!container.isConnected) return;
      const message = error instanceof Error ? error.message : String(error);
      content.innerHTML = `<div class="gpdoc-preview-error">Embedded content unavailable: ${escapeHtml(message)}</div>`;
    });

  return container;
}

function createWidgetDecoration(
  position: number,
  elementFactory: () => HTMLElement,
  key: string,
): Decoration {
  const attrs: DecorationAttrs = { key };
  return Decoration.widget(position, elementFactory, {
    side: 1,
    ignoreSelection: true,
    stopEvent: () => true,
    ...attrs,
  });
}

function findVariableMatches(text: string): VariableMatch[] {
  const matches: VariableMatch[] = [];
  if (!text || !text.includes('{{')) return matches;

  const regex = /\{\{\s*([^}]+?)\s*\}\}/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match) {
    const sourceMarkdown = match[0];
    const path = (match[1] || '').trim();
    if (path) {
      matches.push({
        start: match.index,
        end: match.index + sourceMarkdown.length,
        path,
        sourceMarkdown,
      });
    }
    match = regex.exec(text);
  }

  return matches;
}

function buildTextSegments(node: ProseMirrorNode, pos: number): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;

  node.forEach((child, offset) => {
    const childText = child.textContent || '';
    const length = child.isText ? childText.length : child.nodeSize;
    if (length <= 0) return;

    const from = pos + 1 + offset;
    if (child.isText) {
      segments.push({
        start: cursor,
        end: cursor + length,
        from,
        to: from + length,
      });
    }
    cursor += length;
  });

  return segments;
}

function mapTextIndexToDocPos(segments: TextSegment[], index: number): number | null {
  if (!segments.length || index < 0) return null;

  for (const segment of segments) {
    if (index < segment.start) {
      break;
    }
    if (index >= segment.start && index <= segment.end) {
      const offset = Math.min(index - segment.start, segment.to - segment.from);
      return segment.from + offset;
    }
  }

  return null;
}

function buildSpecialPreviewDecorations(
  doc: ProseMirrorNode,
  previewContext: SpecialPreviewContext,
): DecorationSet {
  const decorations: Decoration[] = [];
  const blocks: BlockEntry[] = [];
  const diagramOccurrenceBySource = new Map<string, number>();
  const formulaOccurrenceBySource = new Map<string, number>();
  const variableOccurrenceBySource = new Map<string, number>();
  const embedOccurrenceBySource = new Map<string, number>();
  const sourceEmbedQueues = buildSourceEmbedQueues(previewContext.sourceMarkdown || '');

  doc.descendants((node, pos, parent, index) => {
    if (node.type.name === 'gpdocReference' || node.type.name === 'paragraph' || node.type.name === 'codeBlock' || node.isTextblock) {
      blocks.push({
        node,
        pos,
        parent: parent ?? null,
        index: typeof index === 'number' ? index : 0,
      });
    }
    return true;
  });

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const { node, pos } = block;

    if (node.type.name === 'codeBlock') {
      const language = String(node.attrs?.language || '').toLowerCase();
      if (language === 'mermaid') {
        const code = node.textContent.trim();
        if (code) {
          decorations.push(
            Decoration.node(
              pos,
              pos + node.nodeSize,
              {
                class: 'gpdoc-mermaid-source-hidden',
              },
              { key: `mermaid-source-${pos}` },
            ),
          );
          const sourceMarkdown = `\`\`\`mermaid\n${code}\n\`\`\``;
          const occurrence = diagramOccurrenceBySource.get(sourceMarkdown) ?? 0;
          diagramOccurrenceBySource.set(sourceMarkdown, occurrence + 1);
          const sourceHash = hashString(sourceMarkdown);
          const detail: DiagramEditDetail = {
            kind: 'diagram',
            code,
            sourceMarkdown,
            occurrence,
            sourceFrom: pos,
            sourceTo: pos + node.nodeSize,
          };
          decorations.push(
            createWidgetDecoration(
              pos + node.nodeSize,
              () => createMermaidWidget(detail),
              `mermaid-${pos}-${occurrence}-${sourceHash}`,
            ),
          );
        }
      }
      continue;
    }

    if (node.type.name === 'paragraph' || node.type.name === 'gpdocReference') {
      const text = formulaText(node).trim();
      if (text) {
        let latex: string | null = null;
        let displayMode: 'inline' | 'block' = 'inline';
        let sourceMarkdown = '';
        let anchorPos = pos + node.nodeSize;
        const sourceHideRanges: Array<{ from: number; to: number }> = [];

        if (text === '$$' && i + 2 < blocks.length) {
          const mid = blocks[i + 1];
          const end = blocks[i + 2];
          if (
            mid?.parent === block.parent &&
            end?.parent === block.parent &&
            mid?.index === block.index + 1 &&
            end?.index === block.index + 2 &&
            mid?.node.type.name === 'paragraph' &&
            end?.node.type.name === 'paragraph' &&
            formulaText(end.node).trim() === '$$'
          ) {
            const inner = formulaText(mid.node).trim();
            if (inner && !inner.includes('\0')) {
              latex = normalizeLatexForPreview(inner, 'block');
              displayMode = 'block';
              sourceMarkdown = `$$\n${latex}\n$$`;
              anchorPos = end.pos + end.node.nodeSize;
              sourceHideRanges.push(
                { from: pos, to: pos + node.nodeSize },
                { from: mid.pos, to: mid.pos + mid.node.nodeSize },
                { from: end.pos, to: end.pos + end.node.nodeSize },
              );
              i += 2;
            }
          }
        }

        if (!latex) {
          const singleBlock = text.match(/^\$\$([^\0]+)\$\$$/);
          if (singleBlock?.[1]) {
            latex = normalizeLatexForPreview(singleBlock[1], 'block');
            displayMode = 'block';
            sourceMarkdown = restoreLiteralDollars(text);
            sourceHideRanges.push({ from: pos, to: pos + node.nodeSize });
          }
        }

        if (!latex) {
          const inlineFormula = findInlineDollarMath(text).find(
            (match) => match.start === 0 && match.end === text.length,
          );
          if (inlineFormula) {
            latex = normalizeLatexForPreview(inlineFormula.latex, 'inline');
            displayMode = 'inline';
            sourceMarkdown = restoreLiteralDollars(text);
            sourceHideRanges.push({ from: pos, to: pos + node.nodeSize });
          }
        }

        if (latex) {
          sourceHideRanges.forEach((range) => {
            decorations.push(
              Decoration.node(
                range.from,
                range.to,
                {
                  class: 'gpdoc-formula-source-hidden',
                },
                { key: `formula-source-${range.from}-${range.to}` },
              ),
            );
          });
          if (!sourceMarkdown) {
            sourceMarkdown = displayMode === 'block' ? `$$${latex}$$` : `$${latex}$`;
          }
          const sourceHash = hashString(sourceMarkdown);

          const occurrence = formulaOccurrenceBySource.get(sourceMarkdown) ?? 0;
          formulaOccurrenceBySource.set(sourceMarkdown, occurrence + 1);
          const detail: FormulaEditDetail = {
            kind: 'formula',
            latex,
            displayMode,
            sourceMarkdown,
            occurrence,
            sourceFrom: sourceHideRanges.length
              ? Math.min(...sourceHideRanges.map((range) => range.from))
              : undefined,
            sourceTo: sourceHideRanges.length
              ? Math.max(...sourceHideRanges.map((range) => range.to))
              : undefined,
          };
          decorations.push(
            createWidgetDecoration(
              anchorPos,
              () => createKatexWidget(detail),
              `formula-${anchorPos}-${occurrence}-${sourceHash}`,
            ),
          );
          continue;
        }
      }

      if (typeof previewContext.renderEmbedPreview === 'function') {
        const embedCommentMatch = findEmbedCommentBlockMatch(blocks, i);
        if (embedCommentMatch) {
          const { embed, endIndex, anchorPos, hideRanges } = embedCommentMatch;
          const occurrence = embedOccurrenceBySource.get(embed.sourceMarkdown) ?? 0;
          embedOccurrenceBySource.set(embed.sourceMarkdown, occurrence + 1);
          const sourceHash = hashString(embed.sourceMarkdown);

          hideRanges.forEach((range) => {
            decorations.push(
              Decoration.node(
                range.from,
                range.to,
                {
                  class: 'gpdoc-embed-source-hidden',
                },
                { key: `embed-source-${range.from}-${range.to}-${occurrence}` },
              ),
            );
          });
          decorations.push(
            createWidgetDecoration(
              anchorPos,
              () => createEmbedLinkWidget(embed, previewContext),
              `embed-comment-${anchorPos}-${occurrence}-${sourceHash}`,
            ),
          );
          i = endIndex;
          continue;
        }

        const embedLinkMatch = findEmbedLinkMatch(node);
        if (embedLinkMatch) {
          const resolvedEmbedMatch =
            consumeSourceEmbedMatch(sourceEmbedQueues, embedLinkMatch) || embedLinkMatch;
          const occurrence =
            embedOccurrenceBySource.get(resolvedEmbedMatch.sourceMarkdown) ?? 0;
          embedOccurrenceBySource.set(
            resolvedEmbedMatch.sourceMarkdown,
            occurrence + 1,
          );
          const sourceHash = hashString(resolvedEmbedMatch.sourceMarkdown);

          decorations.push(
            Decoration.node(
              pos,
              pos + node.nodeSize,
              {
                class: 'gpdoc-embed-source-hidden',
              },
              { key: `embed-source-${pos}-${occurrence}` },
            ),
          );
          decorations.push(
            createWidgetDecoration(
              pos + node.nodeSize,
              () => createEmbedLinkWidget(resolvedEmbedMatch, previewContext),
              `embed-${pos}-${occurrence}-${sourceHash}`,
            ),
          );
          continue;
        }
      }
    }

    if (!node.isTextblock) continue;

    const segments = buildTextSegments(node, pos);
    if (!segments.length) continue;

    const inlineFormulaMatches = findInlineDollarMath(formulaText(node));
    for (const match of inlineFormulaMatches) {
      const fromPos = mapTextIndexToDocPos(segments, match.start);
      const toPos = mapTextIndexToDocPos(segments, match.end);
      if (fromPos === null || toPos === null) continue;
      if (toPos <= fromPos) continue;

      const occurrence = formulaOccurrenceBySource.get(match.sourceMarkdown) ?? 0;
      formulaOccurrenceBySource.set(match.sourceMarkdown, occurrence + 1);
      const sourceHash = hashString(match.sourceMarkdown);
      const detail: FormulaEditDetail = {
        kind: 'formula',
        latex: normalizeLatexForPreview(match.latex, 'inline'),
        displayMode: 'inline',
        sourceMarkdown: match.sourceMarkdown,
        occurrence,
        sourceFrom: fromPos,
        sourceTo: toPos,
      };

      decorations.push(
        Decoration.inline(
          fromPos,
          toPos,
          { class: 'gpdoc-formula-inline-source-hidden' },
          { key: `formula-inline-source-${fromPos}-${toPos}-${occurrence}` },
        ),
      );
      decorations.push(
        createWidgetDecoration(
          fromPos,
          () => createInlineKatexWidget(detail),
          `formula-inline-${fromPos}-${occurrence}-${sourceHash}`,
        ),
      );
    }

    const variableMatches = findVariableMatches(node.textContent).filter(
      (match) =>
        !inlineFormulaMatches.some((formulaMatch) => rangesOverlap(match, formulaMatch)),
    );
    for (const match of variableMatches) {
      const fromPos = mapTextIndexToDocPos(segments, match.start);
      const toPos = mapTextIndexToDocPos(segments, match.end);
      if (fromPos === null || toPos === null) continue;
      if (toPos <= fromPos) continue;

      const resolvedValue = resolveVariablePath(
        getVariableDataSource(previewContext),
        match.path,
      );
      const resolved = resolvedValue !== undefined;
      const renderedValue = resolved
        ? formatVariableValue(resolvedValue)
        : match.sourceMarkdown;
      const occurrence = variableOccurrenceBySource.get(match.sourceMarkdown) ?? 0;
      variableOccurrenceBySource.set(match.sourceMarkdown, occurrence + 1);
      const sourceHash = hashString(match.sourceMarkdown);
      const detail: VariableEditDetail = {
        kind: 'variable',
        path: match.path,
        sourceMarkdown: match.sourceMarkdown,
        resolved,
        renderedValue,
      };

      decorations.push(
        Decoration.inline(
          fromPos,
          toPos,
          { class: 'gpdoc-variable-inline-source-hidden' },
          { key: `variable-inline-source-${fromPos}-${toPos}-${occurrence}` },
        ),
      );
      decorations.push(
        createWidgetDecoration(
          fromPos,
          () => createInlineVariableWidget(detail, previewContext),
          `variable-inline-${fromPos}-${occurrence}-${sourceHash}`,
        ),
      );
    }
  }

  return DecorationSet.create(doc, decorations);
}

export function setSpecialPreviewContext(
  editor: Editor | null,
  previewContext: SpecialPreviewContext,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  editor.view.dispatch(
    editor.state.tr.setMeta(specialPreviewPluginKey, {
      previewContext,
    }),
  );
  return true;
}

export const SpecialPreviews = Extension.create({
  name: 'specialPreviews',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: specialPreviewPluginKey,
        state: {
          init(_, { doc }) {
            const previewContext = normalizePreviewContext();
            return {
              previewContext,
              decorations: buildSpecialPreviewDecorations(doc, previewContext),
            };
          },
          apply(tr, pluginState) {
            let previewContext = pluginState?.previewContext || normalizePreviewContext();
            const meta = tr.getMeta(specialPreviewPluginKey) as
              | { previewContext?: SpecialPreviewContext }
              | undefined;
            const hasPreviewContextMeta =
              !!meta && Object.prototype.hasOwnProperty.call(meta, 'previewContext');

            if (hasPreviewContextMeta) {
              previewContext = normalizePreviewContext(meta.previewContext);
            }

            if (tr.docChanged || hasPreviewContextMeta) {
              return {
                previewContext,
                decorations: buildSpecialPreviewDecorations(tr.doc, previewContext),
              };
            }

            return pluginState;
          },
        },
        props: {
          decorations(state) {
            return this.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
