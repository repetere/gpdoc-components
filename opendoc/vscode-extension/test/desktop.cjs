// Actual VS Code extension-host smoke with a temporary loopback OpenDoc server.
'use strict';
const assert=require('node:assert/strict');
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
module.exports.run=async()=>{
  const serverRoot=process.env.OPENDOC_TEST_SERVER_ROOT;
  assert.ok(serverRoot,'Set the isolated OpenDoc source directory');
  const [{createOpenDocHandler},{MemoryDocumentStore},{startLocalServer}]=await Promise.all(['api.mjs','memory-store.mjs','node-adapter.mjs'].map(name=>import(pathToFileURL(path.join(serverRoot,'src',name)).href)));
  const store=new MemoryDocumentStore();
  const app=await startLocalServer({port:0,handle:createOpenDocHandler({store,authenticate:r=>r.headers.get('authorization')==='Bearer smoke-token'?{principalId:'test',tenantId:'test',role:'owner'}:null})});
  try{
    const extension=vscode.extensions.getExtension('repetere.opendoc');
    assert.ok(extension);
    const api=await extension.activate();
    assert.ok(api,'Extension test controls unavailable');
    const role=await api.connectTo(app.url,'smoke-token');
    assert.equal(role.role,'owner');
    const editor=await api.createWithTitle('OpenDoc technical note');
    assert.equal(editor.document.uri.scheme,'opendoc');
    assert.equal(editor.document.languageId,'markdown');
    const id=editor.document.uri.path.split('/')[1];
    const body='# OpenDoc technical note\n\nNative Markdown editing backed by revision-safe REST saves.\n\n- Signed deployment profiles: foundation contract\n- Local reference tenant\n- Explicit conflict review\n';
    assert.ok(await editor.edit(edit=>edit.insert(new vscode.Position(0,0),body)));
    assert.ok(await editor.document.save());
    assert.equal(store.get('test',id).content,body);
    store.replace('test',id,2,{title:'OpenDoc technical note',content:'# Concurrent server edit\n'});
    assert.ok(await editor.edit(edit=>edit.insert(new vscode.Position(editor.document.lineCount-1,0),'\nLocal draft before conflict\n')));
    const draft=editor.document.getText();
    let saved;
    try{saved=await editor.document.save();}catch{}
    assert.notEqual(saved,true);
    assert.equal(editor.document.getText(),draft);
    assert.equal(store.get('test',id).content,'# Concurrent server edit\n');
    const reviewed=await api.review(editor.document.uri);
    assert.equal(reviewed,'"3"');
    api.acceptReviewed(editor.document.uri,reviewed);
    assert.ok(await editor.document.save());
    assert.equal(store.get('test',id).content,draft);
    await api.refresh();
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await vscode.commands.executeCommand('opendoc.documents.focus');
    await vscode.window.showTextDocument(editor.document,{preview:false,viewColumn:vscode.ViewColumn.One});
    if(process.env.OPENDOC_SCREENSHOT_READY){
      await vscode.commands.executeCommand('notifications.clearAll').catch(()=>{});
      await pause(1500);
      fs.writeFileSync(process.env.OPENDOC_SCREENSHOT_READY,'native-smoke-ready');
      await pause(15_000);
    }
    console.log('OpenDoc desktop smoke PASS: connected, created, edited, saved, compared, reconciled native Markdown.');
    await api.disconnect();
  }finally{await app.close();}
};
