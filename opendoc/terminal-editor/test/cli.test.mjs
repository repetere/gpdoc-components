import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,readdir,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {OpenDocClient} from '../src/client.mjs';
import {startLocalServer,createDevelopmentAuthenticator} from '../../src/node-adapter.mjs';
import {createOpenDocHandler} from '../../src/api.mjs';
import {MemoryDocumentStore} from '../../src/memory-store.mjs';

const exec=promisify(execFile);
const cli=process.env.OPENDOC_TEST_ENTRY||fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
test('CLI entrypoint creates, opens and edits real documents, saves no secret, retains conflicts',async t=>{
  const base=await mkdtemp(join(tmpdir(),'od-terminal-test-'));t.after(()=>rm(base,{recursive:true,force:true}));
  const auth=createDevelopmentAuthenticator();
  const server=await startLocalServer({handle:createOpenDocHandler({store:new MemoryDocumentStore(),authenticate:auth.authenticate}),port:0});
  t.after(()=>server.close());
  const client=new OpenDocClient(server.url,{allowLoopback:true});await client.discover();await client.connect(auth.token);
  const editor=join(base,'editor.mjs');
  await writeFile(editor,`import{writeFile}from'node:fs/promises'; if(process.env.OPENDOC_TOKEN||process.env.TOKEN)process.exit(99); await writeFile(process.argv.at(-1),process.env.TEST_CONTENT);`);
  const state=join(base,'state');
  const env={...process.env,OPENDOC_TOKEN:auth.token,TOKEN:auth.token,OPENDOC_STATE_DIR:state,TEST_CONTENT:'# New Markdown\n'};
  const run=(args,extra={})=>exec(process.execPath,[cli,'--url',server.url,'--allow-loopback-http',...args],{env:{...env,...extra}});
  const editorArgs=['--editor',process.execPath,'--editor-arg',editor,'--yes'];
  const created=await run(['new','demo','--title','Demo notes',...editorArgs]);
  assert.match(created.stdout,/revision 1/);
  assert.ok(!created.stdout.includes(auth.token));
  assert.match((await run(['list'])).stdout,/Demo notes/);
  assert.match((await run(['view','demo'])).stdout,/# New Markdown/);
  assert.match((await run(['edit','demo',...editorArgs],{TEST_CONTENT:'# Edited Markdown\n'})).stdout,/revision 2/);
  assert.equal((await client.open('demo')).doc.content,'# Edited Markdown\n');
  assert.deepEqual(await readdir(state),[]);
  // A concurrent client writes while the native editor is open.
  const race=join(base,'race.mjs');await writeFile(race,`
import{writeFile}from'node:fs/promises';
if(process.env.OPENDOC_TOKEN||process.env.TOKEN)process.exit(99);
await writeFile(process.argv.at(-1),'# Unsaved local draft\\n');
const origin=process.env.TEST_ORIGIN;
const token=process.env.COMPETITOR_TOKEN;
const res=await fetch(origin+'/api/v1/documents/demo',{method:'PUT',headers:{authorization:'Bearer '+token,'content-type':'application/json','if-match':'"2"'},body:JSON.stringify({title:'Demo notes',content:'# Concurrent save\\n'})});
if(!res.ok)process.exit(9);
`);
  let failure;
  try { await run(['edit','demo','--editor',process.execPath,'--editor-arg',race,'--yes'],{TEST_ORIGIN:server.url,COMPETITOR_TOKEN:auth.token}); } catch(e) { failure=e; }
  assert.equal(failure.code,1);assert.match(failure.stderr,/Revision conflict/);assert.match(failure.stderr,/No overwrite attempted/);
  assert.ok(!failure.stderr.includes(auth.token));
  assert.equal((await client.open('demo')).doc.content,'# Concurrent save\n');
  const [dir]=await readdir(state);assert.ok(dir);
  const path=join(state,dir);
  assert.equal(await readFile(join(path,'draft.md'),'utf8'),'# Unsaved local draft\n');
  assert.equal(await readFile(join(path,'original.md'),'utf8'),'# Edited Markdown\n');
  assert.equal(await readFile(join(path,'latest.md'),'utf8'),'# Concurrent save\n');
  assert.ok(!(await readFile(join(path,'metadata.json'),'utf8')).includes(auth.token));
  if(process.platform!=='win32'){
    assert.equal((await stat(path)).mode&0o777,0o700);
    assert.equal((await stat(join(path,'draft.md'))).mode&0o777,0o600);
  }
  // Reconciliation via another explicit editor invocation with current revision.
  assert.match((await run(['edit','demo',...editorArgs],{TEST_CONTENT:'# Reconciled\n'})).stdout,/revision 4/);
  assert.equal((await client.open('demo')).doc.content,'# Reconciled\n');
});
