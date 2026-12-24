import { test } from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';import {createRequire} from 'node:module';
test('source identity, package contents, MIT license, ESM export',async()=>{
 const provenance=JSON.parse(fs.readFileSync('SOURCE_PROVENANCE.json','utf8'));assert.equal(provenance.license,'MIT');for(const [file,meta] of Object.entries(provenance.source)){const b=fs.readFileSync(file);assert.equal(createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'),meta.gitBlob,file)}
 const p=JSON.parse(fs.readFileSync('package.json'));assert.equal(p.license,'MIT');assert.match(fs.readFileSync('LICENSE','utf8'),/Copyright \(c\) 2026 Repetere/);for (const f of ['index.js','index.d.ts','editor.css'])assert.ok(fs.existsSync('dist/'+f),f);
 const esm=await import('@opendoc/gpeditor');assert.ok(esm.GpdocEditor);
 const [pack]=JSON.parse(execFileSync('npm',['pack','--dry-run','--ignore-scripts','--json'],{encoding:'utf8'}));const paths=pack.files.map(f=>f.path);assert.ok(paths.includes('LICENSE'));assert.ok(paths.includes('dist/index.js'));assert.ok(paths.includes('src/GpdocEditor.tsx'));assert.ok(paths.includes('THIRD_PARTY_NOTICES.md'));assert.ok(!paths.some(p=>p.startsWith('node_modules/')||p.includes('.env')||p.includes('screenshots/')));
});
