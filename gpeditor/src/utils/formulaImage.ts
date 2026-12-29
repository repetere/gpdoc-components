import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const NS = 'http://www.w3.org/2000/svg';
const MAX_PIXELS = 16_000_000;

// @spec EDITOR-GPDOC-FORMULA-EXPORT-001, EDITOR-GPDOC-FORMULA-EXPORT-002, EDITOR-GPDOC-FORMULA-EXPORT-003
export function renderFormulaSvg(latex: string, display: boolean): string {
  if (!latex.trim() || latex.length > 20000) throw new Error('Formula is empty or too large.');
  const document = mathjax.document('', {
    InputJax: new TeX({ packages: ['base', 'ams', 'newcommand'], maxBuffer: 20000, maxMacros: 1000 }),
    OutputJax: new SVG({ fontCache: 'none' }),
  });
  const output = document.convert(latex, { display, em: 20, ex: 10, containerWidth: 1600 });
  const parsed = new DOMParser().parseFromString(adaptor.outerHTML(output), 'text/html');
  const svg = parsed.querySelector('svg');
  if (
    !svg ||
    svg.querySelector(
      '[data-mjx-error], [data-mml-node="merror"], text, foreignObject, image, script, a, use, style',
    )
  ) {
    throw new Error('This formula cannot be exported faithfully. Check its syntax and supported symbols.');
  }
  for (const element of [svg, ...Array.from(svg.querySelectorAll('*'))]) {
    for (const attr of Array.from(element.attributes)) {
      if (/^on/i.test(attr.name) || /(?:href|src)$/i.test(attr.name))
        throw new Error('Unsupported formula image content.');
    }
  }
  const box = (svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
  const ex = Number.parseFloat(svg.getAttribute('height') || '');
  if (
    box.length !== 4 ||
    !box.every(Number.isFinite) ||
    box[2] <= 0 ||
    box[3] <= 0 ||
    !Number.isFinite(ex) ||
    ex <= 0
  )
    throw new Error('Invalid formula dimensions.');
  const height = Math.ceil(ex * 10);
  const width = Math.ceil((height * box[2]) / box[3]);
  if (width + 16 > 8192 || height + 16 > 8192 || (width + 16) * (height + 16) * 4 > MAX_PIXELS)
    throw new Error('Formula image is too large.');
  const result = parsed.implementation.createDocument(NS, 'svg', null);
  const root = result.documentElement;
  root.setAttribute('width', String(width + 16));
  root.setAttribute('height', String(height + 16));
  root.setAttribute('viewBox', `0 0 ${width + 16} ${height + 16}`);
  root.setAttribute('role', 'img');
  const title = result.createElementNS(NS, 'title');
  title.textContent = latex;
  root.append(title);
  const background = result.createElementNS(NS, 'rect');
  background.setAttribute('width', '100%');
  background.setAttribute('height', '100%');
  background.setAttribute('fill', 'white');
  root.append(background);
  const drawing = result.importNode(svg, true);
  drawing.setAttribute('x', '8');
  drawing.setAttribute('y', '8');
  drawing.setAttribute('width', String(width));
  drawing.setAttribute('height', String(height));
  drawing.setAttribute('color', 'black');
  drawing.removeAttribute('style');
  root.append(drawing);
  return new XMLSerializer().serializeToString(result);
}

// @spec EDITOR-GPDOC-FORMULA-EXPORT-003
export async function formulaSvgToPng(svg: string, scale: 1 | 2): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const clean = () => {
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
    };
    const fail = (message: string) => {
      clean();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('Formula image decoding timed out.'), 15000);
    image.onerror = () => fail('Formula image could not be decoded.');
    image.onload = () => {
      clean();
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(image.naturalWidth * scale);
        canvas.height = Math.ceil(image.naturalHeight * scale);
        if (!canvas.width || !canvas.height || canvas.width * canvas.height > MAX_PIXELS)
          throw new Error('Formula image is too large.');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('PNG export is unavailable in this browser.');
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('Formula PNG encoding failed.'))),
          'image/png',
        );
      } catch (error) {
        reject(error);
      }
    };
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}
