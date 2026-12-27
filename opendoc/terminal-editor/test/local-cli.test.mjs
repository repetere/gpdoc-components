import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createLocalHost} from '../src/local-host.mjs';
import {zipSync,strToU8} from 'fflate';
const exec=promisify(execFile),cli=process.env.OPENDOC_TEST_ENTRY||fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
const invoke=(args,opts={})=>exec(process.execPath,[cli,...args],{...opts,env:{...process.env,OPENDOC_URL:'',...opts.env}});
test('CLI local creation, inspection, validation, conversion and no-overwrite safeguards',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'opendoc-local-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'notes.md');
 assert.equal(JSON.parse((await invoke(['version','--json'])).stdout).version,'0.3.1');
 await invoke(['new',path,'--title','Architecture']);
 assert.equal(await readFile(path,'utf8'),'# Architecture\n');
 await assert.rejects(invoke(['new',path,'--title','Overwrite']));
 assert.equal(JSON.parse((await invoke(['inspect',path,'--json'])).stdout).headings,1);
 assert.equal(JSON.parse((await invoke(['validate',path,'--json'])).stdout).valid,true);
 await writeFile(path,'# Architecture\n\nA **test**.\n');
 assert.match((await invoke(['convert',path,'--to','html'])).stdout,/<strong>test<\/strong>/);
 assert.match((await invoke(['convert',path,'--to','text'])).stdout,/A test\./);
 assert.equal(JSON.parse((await invoke(['convert',path,'--to','json'])).stdout).markdown,'# Architecture\n\nA **test**.\n');
 let docx=join(dir,'notes.docx');await invoke(['convert',path,'--to','docx','--output',docx]);
 assert.match((await invoke(['convert',docx,'--to','markdown'])).stdout,/# Architecture/);
 await assert.rejects(invoke(['convert',path,'--to','docx','--output',docx]));
 let pdf=join(dir,'notes.pdf');await invoke(['convert',path,'--to','pdf','--output',pdf]);assert.equal((await readFile(pdf)).subarray(0,8).toString(),'%PDF-1.4');
 let pptx=join(dir,'demo.pptx');await writeFile(pptx,zipSync({'ppt/slides/slide1.xml':strToU8('<p:sld><a:p><a:r><a:t>Slide text</a:t></a:r></a:p></p:sld>')}));assert.match((await invoke(['convert',pptx,'--to','markdown'])).stdout,/Slide text/);
 const html=join(dir,'sample.html');await writeFile(html,'<h1>Title</h1><p><strong>Bold</strong></p>');assert.match((await invoke(['convert',html,'--to','markdown'])).stdout,/# Title/);
 await invoke(['convert',html,'--to','markdown','--in-place']);assert.match(await readFile(html,'utf8'),/# Title/);
 const malicious=join(dir,'unsafe.docx');await writeFile(malicious,zipSync({'word/document.xml':strToU8('<!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document/>')}));await assert.rejects(invoke(['convert',malicious,'--to','text']));
 const binary=join(dir,'unknown.bin');await writeFile(binary,Buffer.from([0xff,0]));await assert.rejects(invoke(['validate',binary]));
});
test('local host exact-byte revision, save, external-change conflict and no symlink media escape',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'opendoc-host-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'a.md');await writeFile(path,'# Original\r\n');
 const a=await createLocalHost(path);const base=a.snapshot();assert.equal(base.text,'# Original\r\n');
 const first=await a.host.save({expectedRevision:base.revision,text:'# Edited\r\n',version:1,generation:0});assert.equal(first.ok,true);assert.equal(await readFile(path,'utf8'),'# Edited\r\n');
 await writeFile(path,'# External\n');const fail=await a.host.save({expectedRevision:first.value.revision,text:'# Stale',version:2,generation:0});assert.equal(fail.error.code,'REVISION_CONFLICT');assert.equal(await readFile(path,'utf8'),'# External\n');
 assert.equal((await a.host.readApprovedImage('../secret.png',async()=>true)).error.code,'MEDIA_DENIED');
 assert.equal((await a.host.readApprovedImage('https://example.com/img.png',async()=>true)).error.code,'MEDIA_DENIED');
 const img=join(dir,'image.png');await writeFile(img,Buffer.from([1,2,3]));assert.equal((await a.host.readApprovedImage('image.png',async()=>false)).error.code,'MEDIA_DENIED');
 if(process.platform!=='win32'){await symlink(img,join(dir,'link.png'));assert.equal((await a.host.readApprovedImage('link.png',async()=>true)).error.code,'MEDIA_DENIED');}
});

test('managed Markdown preserves its envelope and protects pending review',async t=>{const dir=await mkdtemp(join(tmpdir(),'opendoc-managed-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'x.gpdoc.md');await invoke(['new',path,'--title','Managed']);const raw=await readFile(path,'utf8');assert.match(raw,/"filetype": "document"/);assert.match((await invoke(['convert',path,'--to','markdown'])).stdout,/^# Managed/);assert.equal((await invoke(['convert',path,'--to','gpdoc'])).stdout,raw);const {managedAdapter,parseManaged}=await import('../src/managed.mjs');const adapter=managedAdapter(await createLocalHost(path),{required:true});const initial=adapter.snapshot();assert.equal(initial.text,'# Managed\n');const result=await adapter.host.save({text:'# Revised\n',expectedRevision:initial.revision,version:1,generation:0});assert.ok(result.ok);assert.equal(parseManaged(await readFile(path,'utf8')).header,parseManaged(raw).header);const parsed=parseManaged(raw);const meta={...parsed.data,meta:{suggestions:{enabled:true,items:{}}}};await writeFile(path,'---\n'+JSON.stringify(meta)+'\n---\n# Original\n');const ro=managedAdapter(await createLocalHost(path),{required:true});assert.equal(ro.snapshot().editable,false);assert.equal((await ro.host.save({text:'not allowed',expectedRevision:ro.snapshot().revision,version:1,generation:0})).error.code,'READ_ONLY');});
