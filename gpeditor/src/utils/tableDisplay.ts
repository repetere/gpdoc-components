type TableAlignment = 'left' | 'center' | 'right';

export const DEFAULT_TABLE_OPTIONS = Object.freeze({
  rowStriping: false,
  alignment: 'left' as TableAlignment,
  tableBorder: false,
  cellBorders: false,
  boldHeadings: true,
  customCss: '',
  footer: false,
});

const VALID_ALIGNMENT_OPTIONS = new Set(['left', 'center', 'right']);
const TABLE_METADATA_PREFIX = 'gpdoc-table:';
const HIDDEN_TABLE_METADATA_START = '\u2063\u2063\u2063';
const HIDDEN_TABLE_METADATA_END = '\u2064\u2064\u2064';
const HIDDEN_TABLE_METADATA_ZERO = '\u200b';
const HIDDEN_TABLE_METADATA_ONE = '\u200c';

export interface TableDisplayOptions {
  rowStriping: boolean;
  alignment: TableAlignment;
  tableBorder: boolean;
  cellBorders: boolean;
  boldHeadings: boolean;
  customCss: string;
  footer: boolean;
}

export interface ExtractedTableBlock {
  options: TableDisplayOptions;
}

export interface TableDisplaySyncResult {
  expectedTableCount: number;
  renderedTableCount: number;
}

interface DetailedTableBlock extends ExtractedTableBlock {
  end: number;
  hasHeaders: boolean;
  rows: string[][];
  sourceMarkdown: string;
  start: number;
}

function escapeRegex(value = ''): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getHiddenTableMetadataPattern(flags = ''): RegExp {
  return new RegExp(
    `${escapeRegex(HIDDEN_TABLE_METADATA_START)}([${HIDDEN_TABLE_METADATA_ZERO}${HIDDEN_TABLE_METADATA_ONE}]+)${escapeRegex(HIDDEN_TABLE_METADATA_END)}`,
    flags,
  );
}

function getHiddenTableMetadataCharacterPattern(flags = ''): RegExp {
  return new RegExp(
    `[${HIDDEN_TABLE_METADATA_START}${HIDDEN_TABLE_METADATA_END}${HIDDEN_TABLE_METADATA_ZERO}${HIDDEN_TABLE_METADATA_ONE}]`,
    flags,
  );
}

function decodeTableMetadataUtf8(bytes: number[]): string {
  const byteArray = Uint8Array.from(bytes);

  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(byteArray);
  }

  return decodeURIComponent(escape(String.fromCharCode(...byteArray)));
}

function decodeHiddenTableMetadataBits(binaryCharacters = ''): Record<string, unknown> | null {
  const binaryText = String(binaryCharacters)
    .replace(new RegExp(escapeRegex(HIDDEN_TABLE_METADATA_ZERO), 'g'), '0')
    .replace(new RegExp(escapeRegex(HIDDEN_TABLE_METADATA_ONE), 'g'), '1');
  const bytes: number[] = [];

  for (let index = 0; index < binaryText.length; index += 8) {
    const byteChunk = binaryText.slice(index, index + 8);
    if (byteChunk.length === 8) {
      bytes.push(parseInt(byteChunk, 2));
    }
  }

  try {
    return JSON.parse(decodeTableMetadataUtf8(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function extractHiddenTableMetadataFromCellValue(value = ''): {
  cleanValue: string;
  metadata: Record<string, unknown> | null;
} {
  const sourceValue = String(value);
  const hiddenPattern = getHiddenTableMetadataPattern('g');
  const hiddenCharacterPattern = getHiddenTableMetadataCharacterPattern('g');
  let match: RegExpExecArray | null;
  let metadata: Record<string, unknown> | null = null;

  while ((match = hiddenPattern.exec(sourceValue)) !== null) {
    if (!match[1]) {
      continue;
    }

    const decodedMetadata = decodeHiddenTableMetadataBits(match[1]);
    if (decodedMetadata) {
      metadata = decodedMetadata;
    }
  }

  if (
    metadata === null &&
    !getHiddenTableMetadataPattern().test(sourceValue) &&
    !getHiddenTableMetadataCharacterPattern().test(sourceValue)
  ) {
    return {
      cleanValue: sourceValue,
      metadata: null,
    };
  }

  return {
    cleanValue: sourceValue.replace(hiddenPattern, '').replace(hiddenCharacterPattern, ''),
    metadata,
  };
}

function parseTableMetadataComment(text = ''): Record<string, unknown> | null {
  const match = String(text)
    .trim()
    .match(
      new RegExp(
        `^<!--\\s*${escapeRegex(TABLE_METADATA_PREFIX)}(?<payload>[\\s\\S]+?)\\s*-->$`,
        'i',
      ),
    );

  if (!match?.groups?.payload) {
    return null;
  }

  try {
    return JSON.parse(match.groups.payload) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function splitMarkdownLines(markdown = ''): Array<{ end: number; start: number; text: string }> {
  if (!markdown) {
    return [];
  }

  const lines: Array<{ end: number; start: number; text: string }> = [];
  let lineStart = 0;

  for (let index = 0; index < markdown.length; index += 1) {
    if (markdown[index] !== '\n') {
      continue;
    }

    const contentEnd = index > lineStart && markdown[index - 1] === '\r' ? index - 1 : index;
    lines.push({
      end: index + 1,
      start: lineStart,
      text: markdown.slice(lineStart, contentEnd),
    });
    lineStart = index + 1;
  }

  if (lineStart < markdown.length) {
    lines.push({
      end: markdown.length,
      start: lineStart,
      text: markdown.slice(lineStart),
    });
  }

  return lines;
}

function countUnescapedPipes(value = ''): number {
  let count = 0;
  let backslashCount = 0;

  for (const character of String(value)) {
    if (character === '|') {
      if (backslashCount % 2 === 0) {
        count += 1;
      }
      backslashCount = 0;
      continue;
    }

    if (character === '\\') {
      backslashCount += 1;
    } else {
      backslashCount = 0;
    }
  }

  return count;
}

function isPotentialTableLine(line = ''): boolean {
  const trimmedLine = String(line).trim();
  return trimmedLine.length > 0 && countUnescapedPipes(trimmedLine) >= 1;
}

function splitTableRow(line = ''): string[] {
  const trimmedLine = String(line).trim();
  if (!trimmedLine) {
    return [];
  }

  let content = trimmedLine;
  if (content.startsWith('|')) {
    content = content.slice(1);
  }
  if (content.endsWith('|')) {
    content = content.slice(0, -1);
  }

  const cells: string[] = [];
  let currentCell = '';
  let backslashCount = 0;

  for (const character of content) {
    if (character === '|') {
      if (backslashCount % 2 === 1) {
        currentCell = `${currentCell.slice(0, -1)}|`;
      } else {
        cells.push(currentCell.trim().replace(/\\\|/g, '|'));
        currentCell = '';
      }
      backslashCount = 0;
      continue;
    }

    currentCell += character;
    if (character === '\\') {
      backslashCount += 1;
    } else {
      backslashCount = 0;
    }
  }

  cells.push(currentCell.trim().replace(/\\\|/g, '|'));
  return cells;
}

function normalizeTableCell(value = ''): string {
  return String(value ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function buildTableMetadataPayload(
  hasHeaders = true,
  options: TableDisplayOptions = DEFAULT_TABLE_OPTIONS,
): Record<string, unknown> {
  const normalizedOptions = normalizeTableDisplayOptions(options);
  const payload: Record<string, unknown> = {};

  if (hasHeaders === false) {
    payload.hasHeaders = false;
  }
  if (normalizedOptions.rowStriping) {
    payload.rowStriping = true;
  }
  if (normalizedOptions.alignment !== DEFAULT_TABLE_OPTIONS.alignment) {
    payload.alignment = normalizedOptions.alignment;
  }
  if (normalizedOptions.tableBorder) {
    payload.tableBorder = true;
  }
  if (normalizedOptions.cellBorders) {
    payload.cellBorders = true;
  }
  if (normalizedOptions.boldHeadings === false) {
    payload.boldHeadings = false;
  }
  if (normalizedOptions.footer) {
    payload.footer = true;
  }
  if (normalizedOptions.customCss) {
    payload.customCss = normalizedOptions.customCss;
  }

  return payload;
}

function serializeTableMetadataComment(payload: Record<string, unknown>): string {
  if (!payload || Object.keys(payload).length === 0) {
    return '';
  }

  return `<!-- ${TABLE_METADATA_PREFIX}${JSON.stringify(payload)} -->\n`;
}

function getAlignmentDivider(
  alignment: TableAlignment = DEFAULT_TABLE_OPTIONS.alignment,
): string {
  switch (alignment) {
    case 'left':
      return ':---';
    case 'center':
      return ':---:';
    case 'right':
    default:
      return '---:';
  }
}

function ensureTableRows(rows: string[][] = []): string[][] {
  if (!Array.isArray(rows) || rows.length === 0) {
    return [];
  }

  const columnCount = Math.max(
    1,
    rows.reduce((max, row) => (Array.isArray(row) ? Math.max(max, row.length) : max), 0),
  );

  return rows.map((row) => {
    const normalizedRow = Array.isArray(row) ? [...row] : [''];
    while (normalizedRow.length < columnCount) {
      normalizedRow.push('');
    }
    return normalizedRow.slice(0, columnCount).map((cell) => String(cell ?? ''));
  });
}

function serializeTableMarkdown(
  rows: string[][] = [],
  hasHeaders = true,
  options: TableDisplayOptions = DEFAULT_TABLE_OPTIONS,
): string {
  const normalizedRows = ensureTableRows(rows);
  if (!normalizedRows.length) {
    return '';
  }

  const normalizedOptions = normalizeTableDisplayOptions(options);
  const [sourceHeaderRow, ...bodyRows] = normalizedRows;
  const divider = getAlignmentDivider(normalizedOptions.alignment);
  const metadataPayload = buildTableMetadataPayload(hasHeaders, normalizedOptions);
  const metadataComment = serializeTableMetadataComment(metadataPayload);

  const markdownLines = [
    `| ${sourceHeaderRow.map(normalizeTableCell).join(' | ')} |`,
    `| ${sourceHeaderRow.map(() => divider).join(' | ')} |`,
    ...bodyRows.map((row) => `| ${row.map(normalizeTableCell).join(' | ')} |`),
  ];

  return `${metadataComment}${markdownLines.join('\n')}\n`;
}

function rowsMatch(left: string[][] = [], right: string[][] = []): boolean {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((leftRow, rowIndex) => {
    const rightRow = right[rowIndex];
    if (!rightRow || leftRow.length !== rightRow.length) {
      return false;
    }

    return leftRow.every((cell, cellIndex) => cell === rightRow[cellIndex]);
  });
}

function isDividerCell(cell = ''): boolean {
  return /^:?-{3,}:?$/.test(String(cell).trim());
}

function isDividerRow(line = '', columnCount = 0): boolean {
  const dividerCells = splitTableRow(line);
  if (dividerCells.length === 0) {
    return false;
  }

  if (columnCount > 0 && dividerCells.length !== columnCount) {
    return false;
  }

  return dividerCells.every(isDividerCell);
}

function inferAlignmentFromDividerCells(
  cells: string[],
): TableAlignment {
  for (const cell of cells) {
    const trimmedCell = String(cell).trim();
    if (!isDividerCell(trimmedCell)) {
      continue;
    }

    if (trimmedCell.startsWith(':') && trimmedCell.endsWith(':')) {
      return 'center';
    }
    if (trimmedCell.startsWith(':')) {
      return 'left';
    }
    if (trimmedCell.endsWith(':')) {
      return 'right';
    }
  }

  return DEFAULT_TABLE_OPTIONS.alignment;
}

function isBlankLine(line = ''): boolean {
  return String(line).trim().length === 0;
}

function findPrecedingTableMetadata(
  lines: Array<{ text: string }>,
  tableStartLineIndex: number,
): Record<string, unknown> | null {
  let candidateIndex = tableStartLineIndex - 1;

  while (
    candidateIndex >= 0 &&
    isBlankLine(lines[candidateIndex] ? lines[candidateIndex].text : '')
  ) {
    candidateIndex -= 1;
  }

  if (candidateIndex < 0) {
    return null;
  }

  return parseTableMetadataComment(lines[candidateIndex].text);
}

export function normalizeTableDisplayOptions(
  options: Partial<TableDisplayOptions> | Record<string, unknown> = {},
): TableDisplayOptions {
  const normalizedAlignment = VALID_ALIGNMENT_OPTIONS.has(
    String(options.alignment || '').toLowerCase(),
  )
    ? (String(options.alignment).toLowerCase() as TableDisplayOptions['alignment'])
    : (DEFAULT_TABLE_OPTIONS.alignment as TableDisplayOptions['alignment']);

  return {
    rowStriping: Boolean(options.rowStriping),
    alignment: normalizedAlignment,
    tableBorder: Boolean(options.tableBorder),
    cellBorders: Boolean(options.cellBorders),
    boldHeadings: options.boldHeadings !== false,
    customCss: typeof options.customCss === 'string' ? options.customCss : '',
    footer: Boolean(options.footer),
  };
}

function extractDetailedTableBlocks(markdown = ''): DetailedTableBlock[] {
  if (!markdown || typeof markdown !== 'string') {
    return [];
  }

  const lines = splitMarkdownLines(markdown);
  const blocks: DetailedTableBlock[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const currentLine = lines[lineIndex];

    if (!isPotentialTableLine(currentLine.text) || lineIndex + 1 >= lines.length) {
      continue;
    }

    const headerCells = splitTableRow(currentLine.text);
    if (headerCells.length === 0) {
      continue;
    }

    const dividerLine = lines[lineIndex + 1];
    if (!isDividerRow(dividerLine.text, headerCells.length)) {
      continue;
    }

    const dividerCells = splitTableRow(dividerLine.text);
    const hiddenMetadataResult = extractHiddenTableMetadataFromCellValue(
      headerCells[0] || '',
    );
    headerCells[0] = hiddenMetadataResult.cleanValue;

    const metadata =
      hiddenMetadataResult.metadata || findPrecedingTableMetadata(lines, lineIndex);
    const rows = [headerCells];
    let lastTableLineIndex = lineIndex + 1;

    for (let bodyLineIndex = lineIndex + 2; bodyLineIndex < lines.length; bodyLineIndex += 1) {
      const bodyLine = lines[bodyLineIndex];
      if (!isPotentialTableLine(bodyLine.text)) {
        break;
      }

      rows.push(splitTableRow(bodyLine.text));
      lastTableLineIndex = bodyLineIndex;
    }

    const precedingMetadataIndex =
      hiddenMetadataResult.metadata === null ? (() => {
        let candidateIndex = lineIndex - 1;

        while (
          candidateIndex >= 0 &&
          isBlankLine(lines[candidateIndex] ? lines[candidateIndex].text : '')
        ) {
          candidateIndex -= 1;
        }

        return candidateIndex >= 0 &&
          parseTableMetadataComment(lines[candidateIndex].text)
          ? candidateIndex
          : null;
      })() : null;
    const blockStart =
      precedingMetadataIndex !== null ? lines[precedingMetadataIndex].start : currentLine.start;
    const blockEnd = lines[lastTableLineIndex].end;

    blocks.push({
      end: blockEnd,
      hasHeaders: !metadata || metadata.hasHeaders !== false,
      options: normalizeTableDisplayOptions({
        alignment: inferAlignmentFromDividerCells(dividerCells),
        ...(metadata || {}),
      }),
      rows,
      sourceMarkdown: markdown.slice(blockStart, blockEnd),
      start: blockStart,
    });

    lineIndex = lastTableLineIndex;
  }

  return blocks;
}

export function extractTableBlocks(markdown = ''): ExtractedTableBlock[] {
  return extractDetailedTableBlocks(markdown).map(({ options }) => ({ options }));
}

export function preserveTableDisplayOptionsInMarkdown(
  serializedMarkdown = '',
  sourceMarkdown = '',
): string {
  if (
    !serializedMarkdown ||
    typeof serializedMarkdown !== 'string' ||
    !sourceMarkdown ||
    typeof sourceMarkdown !== 'string'
  ) {
    return serializedMarkdown;
  }

  const serializedBlocks = extractDetailedTableBlocks(serializedMarkdown);
  const sourceBlocks = extractDetailedTableBlocks(sourceMarkdown);

  if (!serializedBlocks.length || !sourceBlocks.length) {
    return serializedMarkdown;
  }

  let nextMarkdown = serializedMarkdown;

  for (let blockIndex = serializedBlocks.length - 1; blockIndex >= 0; blockIndex -= 1) {
    const serializedBlock = serializedBlocks[blockIndex];
    const sourceBlock = sourceBlocks[blockIndex];

    if (!serializedBlock || !sourceBlock) {
      continue;
    }

    const replacement =
      serializedBlock.hasHeaders === sourceBlock.hasHeaders &&
      rowsMatch(serializedBlock.rows, sourceBlock.rows)
        ? sourceBlock.sourceMarkdown
        : serializeTableMarkdown(
            serializedBlock.rows,
            sourceBlock.hasHeaders,
            sourceBlock.options,
          );

    nextMarkdown = `${nextMarkdown.slice(0, serializedBlock.start)}${replacement}${nextMarkdown.slice(serializedBlock.end)}`;
  }

  return nextMarkdown;
}

export function applyTableDisplayOptionsToElement(
  table: HTMLTableElement,
  options: Partial<TableDisplayOptions> | Record<string, unknown> = {},
): void {
  const normalizedOptions = normalizeTableDisplayOptions(options);
  const setDatasetValue = (key: string, value: string) => {
    if (table.dataset[key] !== value) {
      table.dataset[key] = value;
    }
  };
  const deleteDatasetValue = (key: string) => {
    if (typeof table.dataset[key] !== 'undefined') {
      delete table.dataset[key];
    }
  };

  setDatasetValue('gpdocTableAlign', normalizedOptions.alignment);

  if (normalizedOptions.rowStriping) {
    setDatasetValue('gpdocTableStriping', 'true');
  } else {
    deleteDatasetValue('gpdocTableStriping');
  }

  if (normalizedOptions.tableBorder) {
    setDatasetValue('gpdocTableBordered', 'true');
  } else {
    deleteDatasetValue('gpdocTableBordered');
  }

  if (normalizedOptions.cellBorders) {
    setDatasetValue('gpdocCellBorders', 'true');
  } else {
    deleteDatasetValue('gpdocCellBorders');
  }

  if (normalizedOptions.boldHeadings === false) {
    setDatasetValue('gpdocBoldHeadings', 'false');
  } else {
    deleteDatasetValue('gpdocBoldHeadings');
  }

  if (normalizedOptions.footer) {
    setDatasetValue('gpdocTableFooter', 'true');
  } else {
    deleteDatasetValue('gpdocTableFooter');
  }
}

export function syncRenderedTableDisplayOptions(
  rootElement: ParentNode,
  markdown: string,
): TableDisplaySyncResult {
  const tableBlocks = extractTableBlocks(markdown);
  const tables = Array.from(rootElement.querySelectorAll('table')).filter(
    (table) => !table.closest('.gpdoc-render-preview'),
  );

  tables.forEach((table, index) => {
    if (!(table instanceof HTMLTableElement)) {
      return;
    }

    applyTableDisplayOptionsToElement(table, tableBlocks[index]?.options);
  });

  return {
    expectedTableCount: tableBlocks.length,
    renderedTableCount: tables.length,
  };
}
