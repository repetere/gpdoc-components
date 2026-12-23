'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {RestClient,endpoint}=require('../src/client.cjs');
const {DocumentSession}=require('../src/workspace.cjs');
async function fixture(t){
  const [{createOpenDocHandler},{MemoryDocumentStore},{startLocalServer}]=await Promise.all([import('../../src/api.mjs'),import('../../src/memory-store.mjs'),import('../../src/node-adapter.mjs')]);
  let identity={principalId:'alice',tenantId:'team',role:'owner'}, auth='Bearer demo-token', calls=[];
  const store=new MemoryDocumentStore();
  const handle=createOpenDocHandler({store,authenticate:req=>req.headers.get('authorization')===auth?{...identity}:null});
  const app=await startLocalServer({port:0,handle:r=>{calls.push({method:r.method,path:new URL(r.url).pathname});return handle(r);}});
  t.after(()=>app.close());
  return {store,app,calls,changeIdentity:i=>identity={...identity,...i},changeToken:t=>auth='Bearer '+t};
}
test('canonical origin validation excludes remote HTTP, URL credentials, paths and normalized URLs',()=>{
  assert.equal(endpoint('http://127.0.0.1:8787/'),'http://127.0.0.1:8787');
  assert.equal(endpoint('https://docs.example.test'),'https://docs.example.test');
  for(const e of ['http://docs.example.test','http://localhost:8787','https://alice:pw@docs.example.test','https://docs.example.test/api','https://docs.example.test?x','https://EXAMPLE.test','https://docs.example.test:443','https://example.test/../','https://docs.example.test#']) assert.throws(()=>endpoint(e),{code:'ENDPOINT'});
});
test('real OpenDoc API: list/create/open/save exact Markdown and conflict review/application',async(t)=>{
  const {store,app,calls}=await fixture(t);
  const c=new RestClient(app.url,()=> 'demo-token');
  assert.equal((await c.connect()).role,'owner');
  const s=new DocumentSession(c);
  const a=await s.create('doc-a','Test title');
  assert.equal(a.doc.revision,1);
  assert.deepEqual(await s.list(),[{id:'doc-a',title:'Test title',revision:1}]);
  const content='---\ntitle: Sample\n---\n# Markdown\n\n- First\n';
  await s.save('doc-a',content);
  assert.equal(store.get('team','doc-a').content,content);
  store.replace('team','doc-a',2,{title:'Changed remote title',content:'# Remote\n'});
  const draft='# Local draft\n';
  await assert.rejects(s.save('doc-a',draft),{code:'CONFLICT'});
  const writes=calls.filter(x=>x.method==='PUT').length;
  await assert.rejects(s.save('doc-a',draft),{code:'CONFLICT'});
  assert.equal(calls.filter(x=>x.method==='PUT').length,writes,'No silent retry');
  assert.equal(s.get('doc-a').doc.content,content,'Last acknowledged version remains cached');
  assert.equal(store.get('team','doc-a').content,'# Remote\n');
  const remote=await s.review('doc-a');
  assert.equal(remote.etag,'"3"');
  assert.equal(remote.content,'# Remote\n');
  s.acceptReviewed('doc-a',remote.etag);
  assert.equal(store.get('team','doc-a').revision,3,'Review does not write');
  await s.save('doc-a',draft);
  assert.equal(store.get('team','doc-a').title,'Changed remote title');
  assert.equal(store.get('team','doc-a').content,draft);
  s.disconnect();
  await assert.rejects(s.open('doc-a'),{code:'SESSION'});
});
test('lost acknowledgment blocks any retry; review does not claim unconfirmed persistence',async(t)=>{
  const {store,app,calls}=await fixture(t);
  let drop=false;
  const c=new RestClient(app.url,()=> 'demo-token',async(url,opts)=>{
    const response=await fetch(url,opts);
    if(drop&&opts.method==='PUT'){await response.text();throw Error('synthetic transport loss');}
    return response;
  });
  await c.connect();const s=new DocumentSession(c);
  await s.create('lost','Uncertain');drop=true;
  await assert.rejects(s.save('lost','# Accepted before network loss'),{code:'UNAVAILABLE'});
  assert.equal(store.get('team','lost').revision,2);
  assert.equal(s.get('lost').doc.revision,1);
  drop=false;
  await assert.rejects(s.save('lost','# Retry'),{code:'CONFLICT'});
  assert.equal(calls.filter(x=>x.method==='PUT').length,1);
  const reviewed=await s.review('lost');
  assert.equal(reviewed.content,'# Accepted before network loss');
  assert.equal(reviewed.etag,'"2"');
});
test('session role downgrade, account and tenant drift never transmit PUT',async(t)=>{
  const {store,app,calls,changeIdentity}=await fixture(t);
  const c=new RestClient(app.url,()=> 'demo-token');await c.connect();
  const s=new DocumentSession(c);
  await s.create('restricted','Protected');
  changeIdentity({role:'viewer'});
  await assert.rejects(s.save('restricted','Forbidden'),{code:'FORBIDDEN'});
  assert.equal(calls.filter(x=>x.method==='PUT').length,0);
  changeIdentity({role:'editor',principalId:'bob'});
  await assert.rejects(s.review('restricted'),{code:'IDENTITY'});
  await assert.rejects(s.open('different-id'),{code:'IDENTITY'});
  assert.equal(calls.filter(x=>x.method==='PUT').length,0);
  assert.equal(store.get('team','restricted').content,'');
});
test('read-only binding may list/read but cannot create or write',async(t)=>{
  const {store,app,changeIdentity,calls}=await fixture(t);
  store.create('team',{id:'doc-a',title:'A',content:'Read me'});
  changeIdentity({role:'commenter'});
  const c=new RestClient(app.url,()=> 'demo-token');await c.connect();
  const s=new DocumentSession(c);
  assert.equal(s.canWrite,false);
  assert.equal((await s.open('doc-a')).doc.content,'Read me');
  await assert.rejects(s.create('nope','X'),{code:'FORBIDDEN'});
  await assert.rejects(s.save('doc-a','No'),{code:'FORBIDDEN'});
  assert.equal(calls.filter(x=>['PUT','POST'].includes(x.method)).length,0);
});
test('authenticated redirect never forwards the bearer to another origin',async(t)=>{
  let received=0;
  const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',r));
  const other=createServer((_req,res)=>{received++;res.end('bad');});await listen(other);t.after(()=>other.close());
  const source=createServer((req,res)=>{
    if(req.url==='/api/v1/capabilities'){
      assert.equal(req.headers.authorization,undefined);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({apiVersion:'1',authorization:'tenant-roles',features:{conditionalWrites:true}}));return;
    }
    assert.equal(req.headers.authorization,'Bearer demo-token');
    res.writeHead(302,{location:'http://127.0.0.1:'+other.address().port+'/redirect'});res.end();
  });await listen(source);t.after(()=>source.close());
  const c=new RestClient('http://127.0.0.1:'+source.address().port,()=> 'demo-token');
  await assert.rejects(c.connect(),{code:'UNAVAILABLE'});
  assert.equal(received,0);
});
