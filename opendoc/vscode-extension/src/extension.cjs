'use strict';
const vscode = require('vscode');
const {randomUUID} = require('node:crypto');
const {RestClient, ClientError, endpoint, validateToken} = require('./client.cjs');
const {DocumentSession} = require('./workspace.cjs');
const SECRET = 'opendoc.currentBearer';
const SCHEME = 'opendoc';
const SAVED_SCHEME = 'opendoc-saved';
const titleText = s => (s.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,' ').trim() || 'Untitled').slice(0,200);
const fileName = s => titleText(s).replace(/[\/\\:#?%<>|*"']/g,'_').replace(/\.md$/i,'').slice(0,120)+'.md';
const message = e => e instanceof ClientError ? e.message : 'OpenDoc operation failed.';
class DocumentsTree {
  #event = new vscode.EventEmitter();
  onDidChangeTreeData = this.#event.event;
  items = [];
  update(items) {this.items=items;this.#event.fire();}
  getChildren() {return this.items;}
  getTreeItem(doc) {
    const item = new vscode.TreeItem(titleText(doc.title),vscode.TreeItemCollapsibleState.None);
    item.id = doc.id;
    item.description = 'r'+doc.revision;
    item.iconPath = new vscode.ThemeIcon('markdown');
    item.command = {command:'opendoc.open',title:'Open Markdown',arguments:[doc.id]};
    return item;
  }
  dispose() {this.#event.dispose();}
}
function activate(context) {
  let binding, changing=false;
  const tree=new DocumentsTree();
  const event=new vscode.EventEmitter();
  const snapshots=new Map();
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const ready=context.secrets.delete(SECRET);
  const connected=()=>binding?.session.active===true;
  const requireBinding=()=>{
    if(changing || !connected()) throw new ClientError('SESSION','Connect to an OpenDoc deployment first.');
    return binding;
  };
  function resolve(uri) {
    const b=requireBinding();
    if(uri.scheme!==SCHEME || uri.authority!==b.key || uri.query || uri.fragment) throw new ClientError('SESSION','This document is bound to a different OpenDoc session. Copy local edits before closing.');
    const id=uri.path.split('/')[1];
    if(!id || uri.path.split('/').length!==3) throw new ClientError('NOT_FOUND','Invalid OpenDoc document location.');
    const record=b.session.get(id);
    if(uri.toString()!==b.uris.get(id)?.toString()) throw new ClientError('NOT_FOUND','Open the document from the OpenDoc list first.');
    return {b,id,record};
  }
  function uriFor(b,record) {
    const id=record.doc.id;
    if(!b.uris.has(id)) b.uris.set(id,vscode.Uri.from({scheme:SCHEME,authority:b.key,path:'/'+id+'/'+fileName(record.doc.title)}));
    return b.uris.get(id);
  }
  function providerError(e) {
    if(e instanceof ClientError && e.code==='NOT_FOUND') return vscode.FileSystemError.FileNotFound(e.message);
    if(e instanceof ClientError && ['SESSION','IDENTITY','AUTH','FORBIDDEN'].includes(e.code)) return vscode.FileSystemError.NoPermissions(e.message);
    return vscode.FileSystemError.Unavailable(message(e));
  }
  const fsProvider={
    onDidChangeFile:event.event,
    watch(){return new vscode.Disposable(()=>{});},
    stat(uri) {
      try {
        const {b,record:r}=resolve(uri);
        return {type:vscode.FileType.File,size:Buffer.byteLength(r.doc.content),ctime:0,mtime:r.mtime,...(!b.session.canWrite?{permissions:vscode.FilePermission.Readonly}:{})};
      } catch(e){throw providerError(e);}
    },
    readFile(uri) {
      try {return Buffer.from(resolve(uri).record.doc.content,'utf8');}
      catch(e){throw providerError(e);}
    },
    async writeFile(uri,bytes,options) {
      let found;
      try {
        found=resolve(uri);
        if(!options.overwrite) throw new ClientError('FORBIDDEN','Use OpenDoc: Create Markdown Document to create a document.');
        const {b,id}=found;
        let text;
        try {text=decoder.decode(bytes);} catch {throw new ClientError('TEXT_LIMIT','OpenDoc files must be UTF-8 Markdown.');}
        await b.session.save(id,text);
        await updateContext();
        tree.update(tree.items.map(x=>x.id===id?{id,title:b.session.get(id).doc.title,revision:b.session.get(id).doc.revision}:x));
        // No Changed event: the native editor just wrote this buffer.
      } catch(e) {
        await updateContext();
        if(found?.record.blocked) {
          // Keep the native dirty buffer; no automatic resave or base reload.
          void vscode.window.showWarningMessage(message(e)+' Your editor buffer was kept.', 'Compare Saved Revision').then(action=>{
            if(action==='Compare Saved Revision') return commands.review(uri);
          },()=>{});
        }
        throw providerError(e);
      }
    },
    readDirectory(){throw vscode.FileSystemError.NoPermissions('Use the OpenDoc Documents view.');},
    createDirectory(){throw vscode.FileSystemError.NoPermissions('Directories are not supported.');},
    delete(){throw vscode.FileSystemError.NoPermissions('OpenDoc REST has no delete operation.');},
    rename(){throw vscode.FileSystemError.NoPermissions('Renaming virtual files is not supported.');}
  };
  async function updateContext() {
    await vscode.commands.executeCommand('setContext','opendoc.connected',connected());
    await vscode.commands.executeCommand('setContext','opendoc.canWrite',connected()&&binding.session.canWrite);
    if(connected()) {
      const i=binding.session.identity;
      status.text='$(database) OpenDoc · '+i.role;
      status.tooltip='OpenDoc: '+binding.origin+' · '+i.tenantId;
      status.show();
    } else status.hide();
  }
  async function refresh() {
    const b=requireBinding();
    try{tree.update(await b.session.list());}finally{await updateContext();}
  }
  async function disconnect() {
    if(changing || binding?.session.busy) throw new ClientError('BUSY','Wait for the current OpenDoc request to finish.');
    changing=true;
    try{
      binding?.session.disconnect();binding=undefined;
      tree.update([]);snapshots.clear();
      await ready;await context.secrets.delete(SECRET);
    }finally{changing=false;await updateContext();}
  }
  async function connectTo(url,token) {
    const origin=endpoint(url);validateToken(token);
    if(changing || binding?.session.busy) throw new ClientError('BUSY','Wait for the current OpenDoc request to finish.');
    changing=true;
    try{
      // Never replace a secret while an old connection can use it.
      binding?.session.disconnect();binding=undefined;tree.update([]);snapshots.clear();
      await ready; await context.secrets.delete(SECRET);
      await context.secrets.store(SECRET,token);
      const client=new RestClient(origin,()=>context.secrets.get(SECRET));
      await client.connect();
      const session=new DocumentSession(client);
      const items=await session.list();
      binding={origin,key:randomUUID(),session,uris:new Map()};
      tree.update(items);
      return client.identity;
    }catch(e){await context.secrets.delete(SECRET);throw e;}
    finally{changing=false;await updateContext();}
  }
  async function connect() {
    if(!vscode.workspace.isTrusted) throw new ClientError('SESSION','Trust this workspace before connecting.');
    let url=await vscode.window.showInputBox({title:'OpenDoc deployment origin',prompt:'HTTPS origin; HTTP only for a local loopback IP demo. Enter an endpoint you trust.',placeHolder:'http://127.0.0.1:8787',ignoreFocusOut:true,validateInput:v=>{try{endpoint(v);return null;}catch(e){return message(e);}}});
    if(url===undefined)return;
    url=endpoint(url);
    if(connected()) {
      const choice=await vscode.window.showWarningMessage('Connecting will invalidate existing OpenDoc tabs. Copy unsaved edits first. Continue?',{modal:true},'Connect');
      if(choice!=='Connect')return;
    }
    const token=await vscode.window.showInputBox({title:'Bearer access token for '+url,password:true,ignoreFocusOut:true,prompt:'The token is stored using VS Code SecretStorage for this explicit session. Never enter an ID token.',validateInput:v=>{try{validateToken(v);return null;}catch(e){return message(e);}}});
    if(token===undefined)return;
    const user=await connectTo(url,token);
    await vscode.commands.executeCommand('opendoc.documents.focus');
    void vscode.window.showInformationMessage('OpenDoc connected · '+user.role+'.');
  }
  async function showDocument(b,record) {
    const uri=uriFor(b,record);
    const doc=await vscode.workspace.openTextDocument(uri);
    if(doc.languageId!=='markdown') await vscode.languages.setTextDocumentLanguage(doc,'markdown');
    return vscode.window.showTextDocument(doc,{preview:false});
  }
  async function open(id) {
    const b=requireBinding();
    if(typeof id!=='string') {
      const selected=await vscode.window.showQuickPick((await b.session.list()).map(d=>({label:titleText(d.title),description:'r'+d.revision,detail:d.id})),{placeHolder:'Select an OpenDoc document'});
      if(!selected)return;
      id=selected.detail;
    }
    const record=await b.session.open(id);
    await updateContext();
    return showDocument(b,record);
  }
  async function createWithTitle(title) {
    const b=requireBinding();
    const id='doc-'+randomUUID();
    try {
      const r=await b.session.create(id,title);
      tree.update([...tree.items,{id,title:r.doc.title,revision:r.doc.revision}]);
      return showDocument(b,r);
    } catch(e) {
      void vscode.window.showWarningMessage(message(e)+' If the outcome is uncertain, refresh the OpenDoc list before creating another document. ID: '+id);
      throw e;
    } finally{await updateContext();}
  }
  async function create() {
    const b=requireBinding();
    if(!b.session.canWrite)throw new ClientError('FORBIDDEN','Your OpenDoc tenant role is read-only.');
    const title=await vscode.window.showInputBox({title:'Create OpenDoc Markdown document',prompt:'Creates an empty document in the connected tenant.',validateInput:v=>v.trim()&&v.length<=200?null:'Enter a title of 1–200 characters.'});
    if(title===undefined)return;
    const choice=await vscode.window.showInformationMessage('Create an empty document in '+b.origin+'?',{modal:true},'Create');
    if(choice!=='Create')return;
    return createWithTitle(title);
  }
  function activeUri(uri){return uri instanceof vscode.Uri?uri:vscode.window.activeTextEditor?.document.uri;}
  async function review(uri) {
    uri=activeUri(uri);
    if(!uri)throw new ClientError('NOT_FOUND','Open an OpenDoc document first.');
    const {b,id}=resolve(uri);
    const saved=await b.session.review(id);
    for(const [key,v] of snapshots) if(v.documentId===id) snapshots.delete(key);
    const snapshot=vscode.Uri.from({scheme:SAVED_SCHEME,authority:b.key,path:'/'+randomUUID()+'/'+fileName(saved.title)});
    snapshots.set(snapshot.toString(),{documentId:id,content:saved.content});
    // Compare server readback (left) against native local buffer (right).
    await vscode.commands.executeCommand('vscode.diff',snapshot,uri,'OpenDoc saved r'+saved.revision+' ↔ local draft');
    return saved.etag;
  }
  async function useReviewed(uri) {
    uri=activeUri(uri);
    if(!uri)throw new ClientError('NOT_FOUND','Open an OpenDoc document first.');
    const {b,id,record}=resolve(uri);
    if(!record.reviewed)throw new ClientError('CONFLICT','Run Compare with Saved Revision first.');
    const etag=record.reviewed.etag;
    const choice=await vscode.window.showWarningMessage('Use the compared saved revision as the next save baseline? The local draft stays unchanged. The next native Save may replace that reviewed version; a newer change will still conflict.',{modal:true},'Use Reviewed Revision');
    if(choice!=='Use Reviewed Revision')return;
    b.session.acceptReviewed(id,etag);
    void vscode.window.showInformationMessage('Reviewed revision selected. Review your local edits, then Save when ready.');
  }
  const status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left,10);
  status.command='opendoc.session';
  const commands={connect,disconnect,refresh,open,create,review,useReviewed,session:async()=>{
    const b=requireBinding();
    const i=await b.session.check();await updateContext();
    const messageText='OpenDoc: '+b.origin+' · '+i.tenantId+' · '+i.role;
    void vscode.window.showInformationMessage(messageText);
  }};
  function register(name,handler) {
    context.subscriptions.push(vscode.commands.registerCommand('opendoc.'+name,async(...args)=>{
      try{return await handler(...args);}catch(e){void vscode.window.showErrorMessage(message(e));return undefined;}
    }));
  }
  for (const [name,handler] of Object.entries(commands))register(name,handler);
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(SCHEME,fsProvider,{isCaseSensitive:true}),
    vscode.workspace.registerTextDocumentContentProvider(SAVED_SCHEME,{provideTextDocumentContent(uri){return snapshots.get(uri.toString())?.content??'';}}),
    vscode.window.registerTreeDataProvider('opendoc.documents',tree),
    vscode.workspace.onDidCloseTextDocument(doc=>{
      if(doc.uri.scheme===SAVED_SCHEME)snapshots.delete(doc.uri.toString());
      if(doc.uri.scheme!==SCHEME || !connected())return;
      try{const {b,id}=resolve(doc.uri);if(!b.session.busy){b.session.forget(id);b.uris.delete(id);}}catch{}
    }),
    status,tree,event,
    new vscode.Disposable(()=>{if(!binding?.session.busy)binding?.session.disconnect(); binding=undefined; snapshots.clear();void ready.then(()=>context.secrets.delete(SECRET)).catch(()=>{});})
  );
  void updateContext();
  // The desktop smoke uses the real activation, file system provider, native save
  // and tree, while bypassing only interactive token/title prompts in Test mode.
  return context.extensionMode===vscode.ExtensionMode.Test ? {connectTo,createWithTitle,open,review,acceptReviewed(uri,etag){const {b,id}=resolve(uri);b.session.acceptReviewed(id,etag);},disconnect,refresh} : undefined;
}
module.exports={activate};
