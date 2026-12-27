import { decodePng, samplePng, mediaKey, MediaCache, renderDiagram, renderFormula } from './renderers.js';
import { fail, type Result } from './errors.js';
const cache = new MediaCache();
// Fixed sibling bundle loaded only inside the existing isolated worker.
// @spec CLI-TERMINAL-051, CLI-TERMINAL-056, CLI-TERMINAL-058, CLI-TERMINAL-089
export function renderMedia(media: any): Result<any> {
  if (media.kind === 'formula') return renderFormula(media.source);
  if (media.kind === 'diagram') return renderDiagram(media.source, media);
  if (media.kind === 'png') {
    const key = mediaKey(media.bytes, media.width, media.height);
    if (key.ok) {
      let pixels = cache.get(key.value);
      if (!pixels) { const decoded = decodePng(media.bytes); if (decoded.ok) { cache.set(key.value, decoded.value); pixels = cache.get(key.value); } }
      return pixels ? samplePng(pixels, media) : fail('MEDIA_DENIED');
    }
  }
  return fail('RENDER_UNAVAILABLE');
}
