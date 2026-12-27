#!/usr/bin/env node
// Original OpenDoc terminal client, MIT.
import { createInterface } from 'node:readline/promises';
import { readFile,writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {managedAdapter,createManaged} from './managed.mjs';
import {loadConfig,brandAdapter} from './config.mjs';
import { createOpenDocHost } from './host.mjs';
import { createLocalHost,createLocalFile,replaceLocalFile } from './local-host.mjs';
import { runWebEditor } from './web-host.mjs';
import { runTerminalEditor } from '../dist/engine/runtime.js';
import { readInput,convertText,inspectText,detect } from './convert.mjs';
const version=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
import { stdin, stdout, stderr } from 'node:process';
import { OpenDocClient, ClientError, validId, writeRoles, checkBody, endpoint } from './client.mjs';
import { draftDirectory, readDraft, runEditor, removeDraft, saveLatest } from './drafts.mjs';

function safe(value) {
  // Treat all document text, titles and IDs as data, not terminal instructions.
  return String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'�');
}
const out=(value='')=>stdout.write(safe(value)+'\n');
const err=value=>stderr.write(safe(value)+'\n');
const help=() => out(`OpenDoc CLI ${version} — native Markdown editor
Usage:
  opendoc open FILE [--mode edit|split|preview] [--keymap nano|vim]
  opendoc view FILE [--json]  (read-only Preview on a TTY)
  opendoc edit FILE [--editor web|terminal|local|EXECUTABLE]
  opendoc new FILE [--title TITLE] [--filetype document|slides]
  opendoc inspect|validate FILE [--json]
  opendoc convert FILE --to gpdoc|markdown|html|text|json|docx|pdf [--output PATH | --in-place]
  opendoc version [--json]
  opendoc --url ORIGIN list|whoami|login [--json]
  opendoc --url ORIGIN open|edit|view|new ID [--title TITLE]
  opendoc --url ORIGIN menu
Options: --local (force file), --remote (force service), --allow-loopback-http (literal IP only),
  --editor-arg ARG (external editor only), --yes (explicit noninteractive external remote save).
Ctrl+T cycles Edit / Split / Preview; Ctrl+S Save; Ctrl+Q Quit; F2 Nano/Vim.
Use --config FILE or OPENDOC_CONFIG for external display name, palette and deployment origin.
OPENDOC_URL is an explicit deployment origin; OPENDOC_TOKEN is a protected process credential.
Local commands make no network requests. Remote REST uses exact conditional revisions.
Legacy opendoc-terminal command remains available; no GPDoc account or hosted service.`);
function args(tokens) {
  const opts={editorArgs:[],mode:'edit',keymap:'nano',filetype:'document'}, positional=[];
  while(tokens.length) {
    const token=tokens.shift();
    if(token==='--help'||token==='-h')opts.help=true;
    else if(token==='--version')opts.version=true;
    else if(token==='--allow-loopback-http')opts.allowLoopback=true;
    else if(['--yes','--json','--local','--remote','--in-place','--no-browser'].includes(token))opts[token.slice(2)]=true;
    else if(['--url','--config','--title','--editor','--editor-arg','--mode','--keymap','--to','--output','--filetype'].includes(token)){
      const value=tokens.shift();if(value===undefined)throw new ClientError('Missing value for '+token+'.');
      if(token==='--editor-arg')opts.editorArgs.push(value);else opts[token.slice(2)]=value;
    } else if(token.startsWith('-'))throw new ClientError('Unknown option. See --help.');
    else positional.push(token);
  }
  opts.command=opts.version?'version':positional[0]||'menu';opts.id=positional[1];
  if(positional.length>2||!['menu','list','view','open','edit','new','inspect','validate','convert','version','login','whoami','logout'].includes(opts.command)||!['edit','split','preview'].includes(opts.mode)||!['nano','vim'].includes(opts.keymap)||!['document','slides'].includes(opts.filetype)||opts.local&&opts.remote)throw new ClientError('Invalid command or option. See --help.');
  const requires=['view','open','edit','new','inspect','validate','convert'].includes(opts.command);if(requires&&!opts.id)throw new ClientError('File path or remote document ID required.');if(!requires&&opts.id)throw new ClientError('This command does not accept a path or ID.');
  if(opts.output&&opts['in-place'])throw new ClientError('Choose --output or --in-place, not both.');
  return opts;
}
async function ask(question) {
  if(!stdin.isTTY||!stdout.isTTY)throw new ClientError('This prompt requires an interactive terminal. For scripts use an explicit command, OPENDOC_TOKEN, and --yes only for intended writes.');
  const rl=createInterface({input:stdin,output:stdout,terminal:true});
  try { return await rl.question(question); } finally { rl.close(); }
}
async function hiddenToken() {
  if(process.env.OPENDOC_TOKEN) {
    const token=process.env.OPENDOC_TOKEN;delete process.env.OPENDOC_TOKEN;return token;
  }
  if(!stdin.isTTY||!stderr.isTTY)throw new ClientError('Set OPENDOC_TOKEN in a protected environment for scripted runs.');
  stderr.write('Access token (hidden): ');
  return new Promise((resolve,reject)=>{
    const wasRaw=stdin.isRaw;
    let input='';
    const finish=(error)=>{stdin.removeListener('data',onData);stdin.setRawMode(Boolean(wasRaw));stdin.pause();stderr.write('\n');if(error)reject(error);else resolve(input);};
    const onData=(chunk)=>{
      for(const ch of String(chunk)){
        if(ch==='\r'||ch==='\n')return finish();
        if(ch==='\u0003'||ch==='\u0004')return finish(new ClientError('Cancelled.'));
        if(ch==='\u007f'||ch==='\b'){input=input.slice(0,-1);continue;}
        if(ch>=' '&&ch<='~'&&input.length<8192)input+=ch;
      }
    };
    // @spec OD-TERM-003 Keep the stream in byte mode for the native input decoder.
    stdin.setRawMode(true);stdin.resume();stdin.on('data',onData);
  });
}
async function list(client,opts={}) {
  const docs=await client.list();
  if(opts.json){stdout.write(JSON.stringify(docs)+'\n');return;}
  if(!docs.length){out('No documents. Use new ID to create one.');return;}
  out('ID                                  REV     TITLE');
  for(const doc of docs)out(doc.id.padEnd(35)+' '+String(doc.revision).padEnd(7)+' '+doc.title);
}
// @spec OD-TERM-004
function nativeTTY() {
  return stdin.isTTY && stdout.isTTY && process.env.TERM !== 'dumb';
}

// @spec OD-TERM-003, OD-TERM-004
async function view(client,id,opts){
  const baseline=await client.open(id);
  if(!opts.json && nativeTTY()){
    const adapter=createOpenDocHost({client,origin:opts.origin,id,baseline,readOnly:true});
    return nativeSession(adapter,opts,id);
  }
  const {doc}=baseline;
  if(opts.json){stdout.write(JSON.stringify(doc)+'\n');return;}
  out(doc.title+'  •  '+doc.id+'  •  revision '+doc.revision);
  out('─'.repeat(65));
  out(doc.content);
}
async function editExternal(client,opts,id,creating) {
  if(!writeRoles.has(client.identity.role))throw new ClientError('This role is read-only. Use view instead.',403);
  const baseline=creating?null:await client.open(id);
  const initial=baseline?.doc.content??'';
  const title=opts.title??baseline?.doc.title??id;
  checkBody(title,initial);
  const draft=await draftDirectory(process.env.OPENDOC_STATE_DIR,{deployment:opts.origin,id,title,creating,etag:baseline?.etag??null,principal:client.identity.principalId,tenant:client.identity.tenantId},initial);
  try {
    // The path is private and predictable only to this process; no credential is written there.
    runEditor(draft.path,opts.editor==='local'?undefined:opts.editor,opts.editorArgs);
    const content=await readDraft(draft.path);
    if(!creating&&content===initial&&title===baseline.doc.title){await removeDraft(draft.dir);out('No changes; nothing uploaded.');return;}
    const confirm=opts.yes||/^y(?:es)?$/i.test((await ask((creating?'Create':'Save')+' document '+id+'? [y/N] ')).trim());
    if(!confirm){out('Not uploaded. Draft kept: '+draft.path);return;}
    const result=creating?await client.create(id,title,content):await client.save(id,title,content,baseline.etag);
    await removeDraft(draft.dir);out('Saved '+id+' at revision '+result.doc.revision+'.');
  } catch(error) {
    err(error instanceof ClientError?error.message:'Could not complete editing or local draft operation.');
    if(error?.status===412) {
      try { const {doc}=await client.open(id);await saveLatest(draft.dir,doc.content);err('Latest server Markdown: '+draft.dir+'/latest.md'); }
      catch { err('Could not safely fetch latest server Markdown.'); }
      err('No overwrite attempted. Compare original.md, draft.md and latest.md. Open the current revision in a fresh edit and reconcile manually.');
    } else if(creating&&error?.status===409)err('Choose a new ID, or open the existing document explicitly. No overwrite attempted.');
    err('Your local draft is kept: '+draft.path);
    process.exitCode=1;
  }
}
// @spec OD-TERM-002
function terminalCapabilities(){
  const depth=stdout.getColorDepth?.()??4;
  const {LC_ALL,LC_CTYPE,LANG,NO_COLOR}=process.env;
  return {
    color:NO_COLOR===undefined && depth!==1,
    colorDepth:depth>=24?24:depth>=8?8:4,
    unicode:!/^(?:C|POSIX)$/i.test(LC_ALL||LC_CTYPE||LANG||''),
  };
}

// @spec OD-TERM-001, OD-TERM-003, OD-TERM-004
async function nativeSession(adapter,opts,name){
  adapter=brandAdapter(managedAdapter(adapter,{required:opts.managed===true}),opts.configData);
  if(!nativeTTY()||opts.json)throw new ClientError('An interactive terminal is required for native editing.');
  if(process.platform==='win32'){const [maj,min]=process.versions.node.split('.').map(Number);if((maj===22&&min<17)||(maj===24&&min<2)||maj===23)throw new ClientError('Windows terminal editing requires Node 22.17+ or 24.2+.');}
  delete process.env.OPENDOC_TOKEN;delete process.env.TOKEN;
  const snap=adapter.snapshot();
  const result=await runTerminalEditor({snapshot:snap,host:adapter.host,mode:snap.editable?opts.mode:'preview',keymap:opts.keymap,input:stdin,output:stdout,basename:name,displayName:opts.configData?.displayName,capabilities:terminalCapabilities(),runtime:{onReady:session=>adapter.attach(session)}});
  for(const path of await adapter.finish())out('Recovery draft: '+path);
  if(!result.ok)throw new ClientError(result.error.message);if(result.value.exitCode)process.exitCode=result.value.exitCode;
}
async function edit(client,opts,id,creating){
  if(opts.editor&&!['terminal','web'].includes(opts.editor))return editExternal(client,opts,id,creating);
  if(creating&&!writeRoles.has(client.identity.role))throw new ClientError('This role is read-only.',403);
  const baseline=creating?null:await client.open(id);const title=opts.title??baseline?.doc.title??id;checkBody(title,baseline?.doc.content??'');
  const adapter=createOpenDocHost({client,origin:opts.origin,id,baseline,creating,title:opts.title??(creating?title:undefined),stateDir:process.env.OPENDOC_STATE_DIR});
  if(opts.editor==='web')return runWebEditor(managedAdapter(adapter),id,{noBrowser:opts['no-browser'],config:opts.configData});
  return nativeSession(adapter,opts,id);
}
const emit=(opts,data,message)=>opts.json?stdout.write(JSON.stringify(data)+'\n'):out(message);
async function localCommand(opts){
  const path=opts.id;delete process.env.OPENDOC_TOKEN;delete process.env.TOKEN;
  if(opts.command==='new'){const title=(opts.title||'').replace(/[\r\n]/g,' ');let text=title?'# '+title+'\n':'';if(path.toLowerCase().endsWith('.gpdoc.md')||opts.filetype==='slides')text=createManaged(text,title||basename(path),opts.filetype);const created=await createLocalFile(path,text);emit(opts,{path:created},'Created '+created);return;}
  if(['open','edit','view'].includes(opts.command)){
    if(!['markdown','gpdoc','text'].includes(detect(path)))throw new ClientError('Native editing supports local Markdown or plain text. Convert other formats first.');
    // @spec OD-TERM-003, OD-TERM-004
    if(opts.command==='view'&&(!nativeTTY()||opts.json)){const x=await readInput(path);return emit(opts,{markdown:x.text},x.text);}
    if(opts.editor==='web')return runWebEditor(managedAdapter(await createLocalHost(path,{readOnly:opts.command==='view'}),{required:path.toLowerCase().endsWith('.gpdoc.md')}),basename(path),{noBrowser:opts['no-browser'],config:opts.configData});
    if(opts.editor&&opts.editor!=='terminal'){runEditor(path,opts.editor==='local'?undefined:opts.editor,opts.editorArgs);return;}
    return nativeSession(await createLocalHost(path,{readOnly:opts.command==='view'}),{...opts,managed:path.toLowerCase().endsWith('.gpdoc.md')},basename(path));
  }
  const input=await readInput(path);
  if(['inspect','validate'].includes(opts.command)){const facts=inspectText(input);emit(opts,facts,opts.command==='validate'?'Valid '+facts.format+' document.':JSON.stringify(facts,null,2));return;}
  if(opts.command==='convert'){
    if(!opts.to)throw new ClientError('Specify --to FORMAT.');const bytes=opts.to==='gpdoc'?Buffer.from(input.managedSource||createManaged(input.text,basename(path))):await convertText(input.text,opts.to);
    if(opts['in-place']){if(!['gpdoc','markdown','text','html','json'].includes(opts.to)||!['gpdoc','markdown','text','html','json'].includes(input.format))throw new ClientError('In-place conversion accepts text formats only.');const saved=await replaceLocalFile(path,bytes.toString('utf8'),input.bytes);emit(opts,{path:saved,bytes:bytes.length},'Saved '+saved);}
    else if(opts.output){await writeFile(opts.output,bytes,{flag:'wx',mode:0o600});emit(opts,{path:opts.output,bytes:bytes.length},'Created '+opts.output);}
    else{if(opts.json)throw new ClientError('--json requires an output path for conversion.');stdout.write(bytes);}return;
  }
  throw new ClientError('This command needs an explicit OpenDoc deployment origin.');
}
async function menu(client,opts) {
  if(!stdin.isTTY||!stdout.isTTY)throw new ClientError('Interactive menu requires a terminal. Use list, view, edit, or new.');
  for(;;) {
    out('\n╔'+ '═'.repeat(54)+'╗');
    out('║'+ '  OPENDOC / TERMINAL EDITOR'.padEnd(54)+'║');
    out('╚'+ '═'.repeat(54)+'╝');
    out('Tenant: '+client.identity.tenantId+'  |  Role: '+client.identity.role);
    out('  l  List documents     v ID  Preview document');
    out('  e ID  Edit document   n ID  Create document');
    out('  q  Quit');
    const command=(await ask('OpenDoc › ')).trim();
    if(command==='q'||command==='quit')return;
    try {
      const [cmd,id,...extra]=command.split(/\s+/);
      if(extra.length)throw new ClientError('Enter one document ID.');
      if(cmd==='l'||cmd==='list')await list(client);
      else if(cmd==='v'||cmd==='view')await view(client,validId(id),opts);
      else if(cmd==='e'||cmd==='edit')await edit(client,opts,validId(id),false);
      else if(cmd==='n'||cmd==='new') {
        validId(id);const title=await ask('Document title ['+id+']: ');
        await edit(client,{...opts,title:title||id},id,true);
      } else if(command)out('Unknown menu command. Try l, v ID, e ID, n ID, or q.');
    } catch(error){err(error instanceof ClientError?error.message:'OpenDoc operation failed.');}
  }
}
async function main(){
  const opts=args(process.argv.slice(2));if(opts.command==='edit'&&!opts.editor&&!opts.editorArgs.length)opts.editor='web';if(opts.help){help();return;}if(opts.command==='version'){emit(opts,{version},version);return;}
  opts.configData=await loadConfig(opts.config||process.env.OPENDOC_CONFIG);
  const configured=opts.url||process.env.OPENDOC_URL||opts.configData.serviceOrigin||(opts.allowLoopback?'http://127.0.0.1:8787':null);
  const local=opts.local||['inspect','validate','convert'].includes(opts.command)||(!opts.remote&&['open','edit','view','new'].includes(opts.command)&&(!configured||/[./\\]/.test(opts.id)));
  if(local)return localCommand(opts);
  if(opts.command==='logout'){delete process.env.OPENDOC_TOKEN;out('No persistent token is stored by this client. Clear any external secret injection.');return;}
  if(!configured)throw new ClientError('Supply --url with the intended OpenDoc origin, or open a local file.');
  opts.origin=endpoint(configured,opts.allowLoopback);const client=new OpenDocClient(opts.origin,{allowLoopback:opts.allowLoopback});await client.discover();
  const who=await client.connect(await hiddenToken());if(!opts.json&&!['view','list','whoami','login'].includes(opts.command))out('Connected to '+opts.origin+' as '+who.principalId+' ('+who.tenantId+' / '+who.role+').');
  if(['login','whoami'].includes(opts.command)){emit(opts,who,'Connected as '+who.principalId+' ('+who.tenantId+' / '+who.role+'). Token is process-local.');return;}
  if(opts.command==='list')return list(client,opts);
  if(opts.command==='view')return view(client,validId(opts.id),opts);
  if(['open','edit','new'].includes(opts.command))return edit(client,opts,validId(opts.id),opts.command==='new');
  return menu(client,opts);
}
main().catch(error=>{err(error instanceof ClientError?error.message:error?.code==='EEXIST'?'Output already exists; no overwrite attempted.':'OpenDoc CLI operation failed.');process.exitCode=1;});
