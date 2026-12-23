import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenDocClient,endpoint,ClientError,checkBody,validId } from '../src/client.mjs';
import { createServer } from 'node:http';
import { startLocalServer,createDevelopmentAuthenticator } from '../../src/node-adapter.mjs';
import { createOpenDocHandler } from '../../src/api.mjs';
import { MemoryDocumentStore } from '../../src/memory-store.mjs';

test('endpoint validates origin and explicit loopback permission',()=>{
  assert.equal(endpoint('https://docs.example/'),'https://docs.example');
  assert.equal(endpoint('http://127.0.0.1:8787',true),'http://127.0.0.1:8787');
  for(const bad of ['http://docs.example','http://localhost:8787','https://u:p@docs.example','https://docs.example/?token=bad','https://docs.example/api','https://docs.example/#x','file:///a','http://127.0.0.1:8787','https://DOCS.example','https://docs.example:443','https://docs.example/path/..','https://docs.example#']){
    assert.throws(()=>endpoint(bad),ClientError);
  }
  assert.throws(()=>endpoint('http://192.168.0.1',true),ClientError);
  assert.throws(()=>validId('../not-id'),ClientError);
  assert.throws(()=>checkBody('a'.repeat(201),'abc'),ClientError);
  assert.throws(()=>checkBody('title','😀'.repeat(262145)),ClientError);
});

test('actual OpenDoc reference list/create/read/guarded save and stale ETag',async t=>{
  const auth=createDevelopmentAuthenticator();
  const store=new MemoryDocumentStore();
  const server=await startLocalServer({handle:createOpenDocHandler({store,authenticate:auth.authenticate}),port:0});
  t.after(()=>server.close());
  const one=new OpenDocClient(server.url,{allowLoopback:true});
  const two=new OpenDocClient(server.url,{allowLoopback:true});
  for(const c of [one,two]){await c.discover();await c.connect(auth.token);}
  assert.deepEqual(await one.list(),[]);
  const created=await one.create('notes','Notes','# Markdown\n');
  assert.equal(created.etag,'"1"');
  assert.equal((await two.list())[0].id,'notes');
  const old=await two.open('notes');
  assert.equal((await one.save('notes','Notes','# changed\n',created.etag)).etag,'"2"');
  await assert.rejects(two.save('notes','Notes','# conflict\n',old.etag),e=>e.status===412);
  assert.equal((await two.open('notes')).doc.content,'# changed\n');
  await assert.rejects(one.create('notes','Notes','new'),e=>e.status===409);
});
test('no overwrite after same token session identity changes; read-only is enforced',async t=>{
  let identity={principalId:'writer',tenantId:'example',role:'editor'};
  const store=new MemoryDocumentStore();
  const handle=createOpenDocHandler({store,authenticate:async req=>req.headers.get('authorization')==='Bearer demo'?identity:null});
  const server=await startLocalServer({handle,port:0});t.after(()=>server.close());
  const c=new OpenDocClient(server.url,{allowLoopback:true});
  await c.discover();await assert.rejects(c.connect('bad'),e=>e.status===401);await c.connect('demo');
  const doc=await c.create('one','One','existing');
  identity={...identity,role:'viewer'};
  await assert.rejects(c.save('one','One','changed',doc.etag),e=>e.status===403);
  identity={principalId:'different',tenantId:'another',role:'editor'};
  await assert.rejects(c.save('one','One','changed',doc.etag),e=>e.status===403);
  assert.equal(store.get('example','one').content,'existing');
  assert.equal(store.get('another','one'),null);
});
test('redirects never forward token',async t=>{
  let called=false;
  const trap=createServer((req,res)=>{called=true;res.end();});
  await new Promise(r=>trap.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>trap.close(r)));
  const source=createServer((req,res)=>{res.writeHead(302,{location:'http://127.0.0.1:'+trap.address().port+'/capture'});res.end();});
  await new Promise(r=>source.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>source.close(r)));
  const c=new OpenDocClient('http://127.0.0.1:'+source.address().port,{allowLoopback:true});
  await assert.rejects(c.connect('demo'),ClientError);assert.equal(called,false);
});

test('direct adapter connect verifies unauthenticated capability before sending a token',async t=>{
  const requests=[];
  const source=createServer((req,res)=>{requests.push(req.headers.authorization);res.setHeader('content-type','application/json');res.end(JSON.stringify({apiVersion:'incompatible'}));});
  await new Promise(r=>source.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>source.close(r)));
  const c=new OpenDocClient('http://127.0.0.1:'+source.address().port,{allowLoopback:true});
  await assert.rejects(c.connect('synthetic-test'),ClientError);
  assert.deepEqual(requests,[undefined]);
});
