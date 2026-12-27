import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { fail, ok, validUnicode, type Result } from './errors.js';
import { sanitize } from './unicode.js';

export type Pixels = { width: number; height: number; data: Uint8Array };
export type PixelCell = { text: '▀'; foreground: string; background: string };
const maxCompressed = 1048576, maxPixels = 1048576;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pixelStorage = new WeakMap<Pixels, Uint8Array>();
function issuePixels(width: number, height: number, input: Uint8Array): Pixels {
  const storage = new Uint8Array(input);
  const handle = Object.freeze({ width, height, get data() { return new Uint8Array(storage); } });
  pixelStorage.set(handle, storage); return handle;
}
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => { for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); return value >>> 0; });
function crc(bytes: Uint8Array): number { let value = 0xffffffff; for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255]; return (value ^ 0xffffffff) >>> 0; }

// @spec CLI-TERMINAL-051, CLI-TERMINAL-087, CLI-TERMINAL-088
// Run only in the media worker. Validate every allocation-driving field and CRC
// before pngjs sees the bytes; worker heap limits do not bound native inflation.
export function decodePng(input: unknown): Result<Pixels> {
  if (!(input instanceof Uint8Array) || input.byteLength > maxCompressed || input.byteLength < 45) return fail('MEDIA_DENIED');
  try {
    const bytes = Buffer.from(input), compressed: Buffer[] = [];
    if (!bytes.subarray(0, 8).equals(signature)) return fail('MEDIA_DENIED');
    let offset = 8, width = 0, height = 0, color = -1, palette = 0, seenHeader = false, seenData = false, dataClosed = false, ended = false, transparency = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
      if (end > bytes.length) return fail('MEDIA_DENIED');
      const type = bytes.toString('latin1', offset + 4, offset + 8), data = bytes.subarray(offset + 8, end - 4);
      if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) || crc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return fail('MEDIA_DENIED');
      if (!seenHeader && type !== 'IHDR') return fail('MEDIA_DENIED');
      if (type === 'IHDR') {
        if (seenHeader || length !== 13) return fail('MEDIA_DENIED');
        width = data.readUInt32BE(0); height = data.readUInt32BE(4); color = data[9]; seenHeader = true;
        if (!width || !height || width > 2048 || height > 2048 || width * height > maxPixels || data[8] !== 8
          || ![0, 2, 3, 4, 6].includes(color) || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) return fail('MEDIA_DENIED');
      } else if (type === 'PLTE') {
        if (seenData || palette || !length || length % 3 || length > 768 || color === 0 || color === 4) return fail('MEDIA_DENIED');
        palette = length / 3;
      } else if (type === 'IDAT') {
        if (dataClosed || (color === 3 && !palette)) return fail('MEDIA_DENIED');
        compressed.push(data); seenData = true;
      } else if (type === 'IEND') {
        if (length || !seenData || end !== bytes.length) return fail('MEDIA_DENIED');
        ended = true; offset = end; break;
      } else {
        if (['acTL', 'fcTL', 'fdAT'].includes(type) || /^[A-Z]/.test(type)) return fail('MEDIA_DENIED');
        if (type === 'tRNS') {
          if (transparency || seenData || (color === 0 ? length !== 2 : color === 2 ? length !== 6 : color === 3 ? !length || length > palette : true)) return fail('MEDIA_DENIED');
          transparency = true;
        }
        if (seenData) dataClosed = true;
      }
      offset = end;
    }
    if (!ended || offset !== bytes.length) return fail('MEDIA_DENIED');
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
    const scanlineBudget = (width * channels + 1) * height;
    const inflated = inflateSync(Buffer.concat(compressed), { maxOutputLength: scanlineBudget });
    if (inflated.length !== scanlineBudget) return fail('MEDIA_DENIED');
    const decoded = PNG.sync.read(bytes, { checkCRC: true, skipRescale: true });
    if (decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 4) return fail('MEDIA_DENIED');
    return ok(issuePixels(width, height, decoded.data));
  } catch { return fail('MEDIA_DENIED'); }
}

// @spec CLI-TERMINAL-051, CLI-TERMINAL-052, CLI-TERMINAL-053
export function embeddedPng(reference: unknown): Result<Uint8Array> {
  if (typeof reference !== 'string' || reference.length > 1398126 || !reference.startsWith('data:image/png;base64,')) return fail('MEDIA_DENIED');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(reference.slice(22)) || (reference.length - 22) % 4) return fail('MEDIA_DENIED');
  const base64 = reference.slice(22), bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > maxCompressed || bytes.toString('base64') !== base64) return fail('MEDIA_DENIED');
  return ok(bytes);
}
export function imagePlaceholder(alt: unknown, reason: 'unsupported' | 'permission' | 'limits' | 'updating' = 'unsupported'): string {
  const labels = { unsupported: 'unsupported image or terminal', permission: 'local image needs permission', limits: 'image validation or renderer limit', updating: 'Updating' };
  return `Image: preview unavailable (${typeof reason === 'string' && Object.hasOwn(labels, reason) ? labels[reason] : labels.unsupported}); ${sanitize(typeof alt === 'string' && alt ? alt : '(no alt text)')}`;
}
export function samplePng(image: Pixels, options: { width: number; height: number; color: boolean; unicode: boolean; background?: string }): Result<PixelCell[][]> {
  const data = pixelStorage.get(image);
  if (!data || options?.color !== true || options.unicode !== true || !Number.isInteger(options.width) || options.width < 1 || options.width > 240
    || !Number.isInteger(options.height) || options.height < 1 || options.height > 117) return fail('MEDIA_DENIED');
  if (options.background !== undefined && (typeof options.background !== 'string' || !/^#[\da-f]{6}$/i.test(options.background))) return fail('MEDIA_DENIED');
  const ratio = Math.min(1, options.width / image.width, options.height * 2 / image.height), width = Math.max(1, Math.floor(image.width * ratio)), height = Math.max(1, Math.ceil(image.height * ratio / 2));
  const bg = /^#[\da-f]{6}$/i.test(options.background ?? '') ? options.background! : '#000000';
  const rgb = [1, 3, 5].map((index) => parseInt(bg.slice(index, index + 2), 16));
  const pixel = (x: number, y: number) => {
    const sourceX = Math.min(image.width - 1, Math.floor(x / ratio)), sourceY = Math.floor(y / ratio);
    if (sourceY >= image.height) return bg;
    const offset = (sourceY * image.width + sourceX) * 4, alpha = data[offset + 3] / 255;
    return '#' + rgb.map((background, channel) => Math.round(data[offset + channel] * alpha + background * (1 - alpha)).toString(16).padStart(2, '0')).join('');
  };
  return ok(Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => ({ text: '▀', foreground: pixel(x, y * 2), background: pixel(x, y * 2 + 1) }))));
}

// @spec CLI-TERMINAL-089
export function mediaKey(bytes: unknown, width: number, height: number): Result<string> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxCompressed || !Number.isInteger(width) || width < 1 || width > 240
    || !Number.isInteger(height) || height < 1 || height > 117) return fail('USAGE');
  try { return ok(createHash('sha256').update(bytes).update(`:${width}:${height}`).digest('hex')); } catch { return fail('USAGE'); }
}
export class MediaCache {
  #entries = new Map<string, { image: Pixels; size: number }>();
  #bytes = 0;
  get bytes() { return this.#bytes; }
  get(key: string): Pixels | undefined {
    const result = this.#entries.get(key);
    if (result) { this.#entries.delete(key); this.#entries.set(key, result); }
    return result?.image;
  }
  set(key: string, value: Pixels): boolean {
    const data = pixelStorage.get(value) ?? value?.data;
    if (typeof key !== 'string' || !/^[\da-f]{64}$/.test(key) || !(data instanceof Uint8Array) || !Number.isInteger(value.width) || !Number.isInteger(value.height)
      || value.width < 1 || value.height < 1 || value.width > 2048 || value.height > 2048 || value.width * value.height > maxPixels || data.byteLength !== value.width * value.height * 4) return false;
    const size = data.byteLength, prior = this.#entries.get(key);
    if (prior) { this.#bytes -= prior.size; this.#entries.delete(key); }
    while (this.#bytes + size > 16 * 1048576 || this.#entries.size >= 4096) {
      const oldest = this.#entries.keys().next().value!; this.#bytes -= this.#entries.get(oldest)!.size; this.#entries.delete(oldest);
    }
    // Own only the accounted storage, never a tiny view retaining an oversized
    // backing buffer or an arbitrary property on a caller-provided object.
    const image = issuePixels(value.width, value.height, data);
    this.#entries.set(key, { image, size }); this.#bytes += size; return true;
  }
  clear() { this.#entries.clear(); this.#bytes = 0; }
}

export { renderDiagram } from './diagram.js';
export { renderFormula } from './formula.js';
