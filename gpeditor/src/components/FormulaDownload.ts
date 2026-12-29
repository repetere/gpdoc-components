type Formula = { latex: string; displayMode: string; occurrence?: number };
const base64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Unable to encode formula image.'));
    reader.readAsDataURL(blob);
  });

// @spec EDITOR-GPDOC-FORMULA-EXPORT-001, EDITOR-GPDOC-FORMULA-EXPORT-003, EDITOR-GPDOC-FORMULA-EXPORT-004
export function createFormulaDownloadGroup(detail: Formula, hasValidPreview: () => boolean): HTMLElement {
  const group = document.createElement('span');
  group.className = 'gpdoc-preview-download-group';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = 'Download';
  toggle.title = 'Download formula';
  toggle.setAttribute('aria-label', 'Download formula');
  if (detail.displayMode === 'inline') {
    toggle.innerHTML =
      '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>';
  }
  toggle.className = 'gpdoc-preview-action-btn gpdoc-preview-download-btn';
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('span');
  menu.className = 'gpdoc-preview-download-menu';
  menu.setAttribute('role', 'menu');
  const status = document.createElement('span');
  status.className = 'gpdoc-formula-download-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  let busy = false;
  menu.setAttribute('aria-label', 'Formula image format');
  const close = () => {
    group.classList.remove('is-open');
    toggle.setAttribute('aria-expanded', 'false');
  };
  const open = () => {
    group.classList.add('is-open');
    toggle.setAttribute('aria-expanded', 'true');
    status.textContent = '';
    menu.style.transform = '';
    const rect = menu.getBoundingClientRect();
    const dx = Math.max(8 - rect.left, Math.min(0, window.innerWidth - rect.right - 8));
    const dy =
      rect.bottom > window.innerHeight && rect.top > rect.height + group.offsetHeight
        ? -(rect.height + group.offsetHeight + 10)
        : 0;
    menu.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
  };
  toggle.addEventListener('click', () => {
    if (group.classList.contains('is-open')) close();
    else {
      toggle.focus({ preventScroll: true });
      open();
    }
  });
  for (const eventName of ['click', 'pointerup', 'dblclick', 'mousedown'])
    group.addEventListener(eventName, (event) => {
      event.stopPropagation();
      if (eventName === 'mousedown') event.preventDefault();
    });
  group.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      toggle.focus();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
      const options = Array.from(menu.querySelectorAll('button'));
      const index = options.indexOf(document.activeElement as HTMLButtonElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next =
        index < 0 ? (step === 1 ? 0 : options.length - 1) : (index + step + options.length) % options.length;
      options[next]?.focus();
    }
  });
  group.addEventListener('focusout', (event) => {
    if (!group.contains(event.relatedTarget as Node)) close();
  });
  for (const [label, format, scale] of [
    ['SVG', 'svg', 1],
    ['PNG', 'png', 1],
    ['PNG Large (2x)', 'png', 2],
  ] as const) {
    const option = document.createElement('button');
    option.type = 'button';
    option.textContent = label;
    option.className = 'gpdoc-preview-download-option';
    option.setAttribute('role', 'menuitem');
    option.addEventListener('click', async () => {
      if (busy) return;
      const restoreFocus = group.contains(document.activeElement);
      busy = true;
      toggle.disabled = true;
      group.setAttribute('aria-busy', 'true');
      status.textContent = '';
      close();
      try {
        if (!hasValidPreview()) throw new Error('Render a valid formula before downloading.');
        const { renderFormulaSvg, formulaSvgToPng } = await import('../utils/formulaImage');
        const svg = renderFormulaSvg(detail.latex, detail.displayMode === 'block');
        const blob =
          format === 'png' ? await formulaSvgToPng(svg, scale) : new Blob([svg], { type: 'image/svg+xml' });
        const filename = `gpdoc-formula-${(detail.occurrence ?? 0) + 1}${scale === 2 ? '-2x' : ''}.${format}`;
        const host = (window as Window & { vscode?: { postMessage: (message: unknown) => void } }).vscode;
        if (host?.postMessage) {
          host.postMessage({
            type: 'saveFormulaImage',
            filename,
            format,
            mimeType: blob.type,
            encoding: format === 'png' ? 'base64' : 'utf8',
            content: format === 'png' ? await base64(blob) : svg,
          });
        } else {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          try {
            link.href = url;
            link.download = filename;
            document.body.append(link);
            link.click();
          } finally {
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
        }
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : 'Formula download failed.';
      } finally {
        busy = false;
        toggle.disabled = false;
        group.removeAttribute('aria-busy');
        if (restoreFocus && (document.activeElement === document.body || group.contains(document.activeElement))) {
          toggle.focus({ preventScroll: true });
        }
      }
    });
    menu.append(option);
  }
  group.append(toggle, menu, status);
  return group;
}
