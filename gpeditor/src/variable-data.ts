const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

function parseVariablePath(path: string): string[] | null {
  const normalized = path.trim().replace(/^data(?:\.|$)/, '');
  if (!normalized) return null;
  const segments: string[] = [];
  let cursor = 0;
  const token = /(?:^|\.)([^.\[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = token.exec(normalized))) {
    if (match.index !== cursor) return null;
    const segment = (match[1] ?? match[2] ?? '').trim();
    if (!segment || UNSAFE_PATH_SEGMENTS.has(segment)) return null;
    segments.push(segment);
    cursor = token.lastIndex;
  }
  return cursor === normalized.length && segments.length > 0 ? segments : null;
}

// @spec EDITOR-GPDOC-VARIABLE-001, EDITOR-GPDOC-VARIABLE-002, EDITOR-GPDOC-VARIABLE-003
export function resolveVariablePath(value: unknown, path: string): unknown {
  const segments = typeof path === 'string' ? parseVariablePath(path) : null;
  if (!segments) return undefined;
  let current = value;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

// @spec EDITOR-GPDOC-VARIABLE-006, EDITOR-GPDOC-VARIABLE-007
export function formatVariableValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}
