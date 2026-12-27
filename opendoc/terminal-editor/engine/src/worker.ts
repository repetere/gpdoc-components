import { parentPort } from 'node:worker_threads';
import { parseMarkdown } from './markdown.js';
import { fail, type Result } from './errors.js';
// @spec CLI-TERMINAL-044, CLI-TERMINAL-051, CLI-TERMINAL-056, CLI-TERMINAL-058, CLI-TERMINAL-081, CLI-TERMINAL-086, CLI-TERMINAL-089
parentPort?.on('message', async (request: any) => {
  let result: Result<any> = fail('RENDER_UNAVAILABLE');
  try {
    if (request.kind === 'parse') result = parseMarkdown(request.text, request.version);
    else if (request.kind === 'media') {
      // Fixed packaged code only. Loading remains inside the scheduler's
      // dispatch-inclusive media deadline and owned worker lifecycle.
      const { renderMedia } = await import('./worker-media.js');
      result = renderMedia(request.media);
    }
  } catch { result = fail('RENDER_UNAVAILABLE'); }
  parentPort?.postMessage({ id: request.id, generation: request.generation, version: request.version, result });
});
