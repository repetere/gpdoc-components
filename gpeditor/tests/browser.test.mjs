import { checkFormulaDownloads } from './formula-downloads.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
const base='http://127.0.0.1:4173';
test('built MIT package mounts and edits real rich Markdown in Chromium without a backend', async t=>{
  const proc=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','4173','--strictPort'],{stdio:'ignore'}); t.after(()=>proc.kill());
  for(let i=0;i<100;i++){try{if((await fetch(base+'/demo/')).ok)break}catch{}await new Promise(r=>setTimeout(r,100));}
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800}});let external=[];let errors=[];
  await page.route('**/*',r=>{if(!r.request().url().startsWith(base)){external.push(r.request().url());return r.abort()}return r.continue()});page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/demo/');const editor=page.locator('.tiptap.ProseMirror');await editor.waitFor();
  assert.equal(await editor.locator('h1').textContent(),'A technical workspace');assert.equal(await editor.locator('table').count(),1);assert.equal(await editor.locator('pre').count(),1);assert.equal(await editor.locator('img[src="/demo/illustration.svg"]').count(),1);
  assert.equal(await editor.locator('img[src="/demo/illustration.svg"]').evaluate(e=>e.complete&&e.naturalWidth>0),true);
  await mkdir('screenshots',{recursive:true});await page.screenshot({path:'screenshots/rich-editor.png',fullPage:true});
  await editor.locator('h1').click();await page.keyboard.press('End');await page.keyboard.type(' updated');
  await page.getByRole('button',{name:'Source',exact:true}).click();const source=page.getByRole('textbox',{name:'Markdown source'});const md=await source.inputValue();assert.match(md,/# A technical workspace updated/);assert.match(md,/\*\*Bold\*\*/);assert.match(md,/\[x\]/);assert.match(md,/\| Component \| Status \|/);assert.match(md,/!\[Synthetic geometric illustration\]\(\/demo\/illustration\.svg\)/);
  await source.fill(md+'\n\n## Source-added heading\n');await page.getByRole('button',{name:'Preview',exact:true}).click();await editor.locator('h2',{hasText:'Source-added heading'}).waitFor();assert.equal(await editor.getAttribute('contenteditable'),'false');
  await page.getByRole('button',{name:'Editor',exact:true}).click();await page.getByRole('button',{name:'Dark',exact:true}).click();assert.equal(await editor.getAttribute('contenteditable'),'true');assert.equal(await page.locator('.gpdoc-editor-root.gpdoc-dark').count(),1);await page.screenshot({path:'screenshots/dark-editor.png',fullPage:true});
  await checkFormulaDownloads(page);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
});
