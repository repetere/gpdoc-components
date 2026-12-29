import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// @spec EDITOR-GPDOC-FORMULA-EXPORT-001, EDITOR-GPDOC-FORMULA-EXPORT-002, EDITOR-GPDOC-FORMULA-EXPORT-004
export async function checkFormulaDownloads(page) {
  const markdown = 'Inline $x^2$ text.\n\n$$\n\\frac{a}{b}\n$$\n';
  const source = page.getByRole('textbox', { name: 'Markdown source' });
  const showSource = page.getByRole('button', { name: 'Source', exact: true });
  await showSource.click();
  await source.fill(markdown);
  await page.getByRole('button', { name: 'Editor', exact: true }).click();
  for (const kind of ['inline', 'block']) {
    const widget = page.locator(kind === 'inline' ? '.gpdoc-inline-formula' : '.gpdoc-katex-preview.block');
    await widget.locator('.katex').first().waitFor({timeout: 5000});
    if (kind === 'block') await widget.locator('.gpdoc-preview-controls-toggle').click();
    const button = widget.getByRole('button', {name: 'Download formula'});
    await button.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    let size;
    for (const label of ['SVG', 'PNG', 'PNG Large (2x)']) {
      await button.click();
      const item = widget.getByRole('menuitem', {name: label, exact: true});
      const [download] = await Promise.all([page.waitForEvent('download', {timeout: 8000}), item.click({timeout: 5000})]);
      const bytes = await readFile(await download.path());
      assert.equal(download.suggestedFilename(), 'gpdoc-formula-1' + (label === 'SVG' ? '.svg' : label === 'PNG' ? '.png' : '-2x.png'));
      if (label === 'SVG') {
        assert.match(bytes.toString(), /<path/);
        assert.doesNotMatch(bytes.toString(), /foreignObject|<text|href=/);
      } else {
        assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
        const dims = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
        if (size) assert.deepEqual(dims, size.map(n => n * 2));
        else size = dims;
      }
    }
  }
  await showSource.click();
  assert.equal(await source.inputValue(), markdown);
}
