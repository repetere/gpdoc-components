#!/usr/bin/env node
// Original OpenDoc terminal client, MIT.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr } from 'node:process';
import { OpenDocClient, ClientError, validId, writeRoles, checkBody, endpoint } from './client.mjs';
import { draftDirectory, readDraft, runEditor, removeDraft, saveLatest } from './drafts.mjs';

function safe(value) {
  // Treat all document text, titles and IDs as data, not terminal instructions.
  return String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'�');
}
const out=(value='')=>stdout.write(safe(value)+'\n');
const err=value=>stderr.write(safe(value)+'\n');
const help=() => out(`OpenDoc Terminal Editor 0.1.0 — revision-checked Markdown
Usage:
  opendoc-terminal --url https://your-opendoc.example [command]
Commands:
  menu               Interactive document navigator (default)
  list               List documents in the active tenant
  view ID            Read Markdown in the terminal (safe source preview)
  edit ID            Edit existing Markdown using your terminal editor
  new ID             Compose a new document and create it only on confirmation
Options:
  --url ORIGIN       OpenDoc deployment, or set OPENDOC_URL explicitly
  --allow-loopback-http  Allow HTTP only at 127.0.0.1 or [::1] for local demo
  --title TITLE      Title override for edit or new (max 200 code units)
  --editor PATH      Editor executable; defaults to VISUAL, EDITOR or nano
  --editor-arg ARG   Pass a separate editor argument; may repeat
  --yes              Explicitly save after successful editor exit (script use)
  --help             Show help
Authentication: hidden token prompt; set OPENDOC_TOKEN for scripted runs.
Drafts: private local directory, retained if cancelled or save fails.
No marketplace publication; no live Yjs, enterprise OIDC or rich-text mode.`);
function args(tokens) {
  const opts={editorArgs:[]}, positional=[];
  while(tokens.length) {
    const token=tokens.shift();
    if(token==='--help'||token==='-h')opts.help=true;
    else if(token==='--allow-loopback-http')opts.allowLoopback=true;
    else if(token==='--yes')opts.yes=true;
    else if(['--url','--title','--editor','--editor-arg'].includes(token)){
      const value=tokens.shift();if(value===undefined)throw new ClientError('Missing value for '+token+'.');
      if(token==='--editor-arg')opts.editorArgs.push(value);else opts[token.slice(2)]=value;
    } else if(token.startsWith('-'))throw new ClientError('Unknown option. See --help.');
    else positional.push(token);
  }
  opts.command=positional[0]||'menu';opts.id=positional[1];
  if(positional.length>2 || !['menu','list','view','edit','new'].includes(opts.command))throw new ClientError('Unknown command. See --help.');
  if(['view','edit','new'].includes(opts.command))validId(opts.id);
  else if(opts.id)throw new ClientError('This command does not accept a document ID.');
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
    stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onData);
  });
}
async function list(client) {
  const docs=await client.list();
  if(!docs.length){out('No documents. Use new ID to create one.');return;}
  out('ID                                  REV     TITLE');
  for(const doc of docs)out(doc.id.padEnd(35)+' '+String(doc.revision).padEnd(7)+' '+doc.title);
}
async function view(client,id){
  const {doc}=await client.open(id);
  out(doc.title+'  •  '+doc.id+'  •  revision '+doc.revision);
  out('─'.repeat(65));
  out(doc.content);
}
async function edit(client,opts,id,creating) {
  if(!writeRoles.has(client.identity.role))throw new ClientError('This role is read-only. Use view instead.',403);
  const baseline=creating?null:await client.open(id);
  const initial=baseline?.doc.content??'';
  const title=opts.title??baseline?.doc.title??id;
  checkBody(title,initial);
  const draft=await draftDirectory(process.env.OPENDOC_STATE_DIR,{deployment:opts.origin,id,title,creating,etag:baseline?.etag??null,principal:client.identity.principalId,tenant:client.identity.tenantId},initial);
  try {
    // The path is private and predictable only to this process; no credential is written there.
    runEditor(draft.path,opts.editor,opts.editorArgs);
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
async function menu(client,opts) {
  if(!stdin.isTTY||!stdout.isTTY)throw new ClientError('Interactive menu requires a terminal. Use list, view, edit, or new.');
  for(;;) {
    out('\n╔'+ '═'.repeat(54)+'╗');
    out('║'+ '  OPENDOC / TERMINAL EDITOR'.padEnd(54)+'║');
    out('╚'+ '═'.repeat(54)+'╝');
    out('Tenant: '+client.identity.tenantId+'  |  Role: '+client.identity.role);
    out('  l  List documents     v ID  View Markdown');
    out('  e ID  Edit document   n ID  Create document');
    out('  q  Quit');
    const command=(await ask('OpenDoc › ')).trim();
    if(command==='q'||command==='quit')return;
    try {
      const [cmd,id,...extra]=command.split(/\s+/);
      if(extra.length)throw new ClientError('Enter one document ID.');
      if(cmd==='l'||cmd==='list')await list(client);
      else if(cmd==='v'||cmd==='view')await view(client,validId(id));
      else if(cmd==='e'||cmd==='edit')await edit(client,opts,validId(id),false);
      else if(cmd==='n'||cmd==='new') {
        validId(id);const title=await ask('Document title ['+id+']: ');
        await edit(client,{...opts,title:title||id},id,true);
      } else if(command)out('Unknown menu command. Try l, v ID, e ID, n ID, or q.');
    } catch(error){err(error instanceof ClientError?error.message:'OpenDoc operation failed.');}
  }
}
async function main(){
  const opts=args(process.argv.slice(2));
  if(opts.help){help();return;}
  const configured=opts.url||process.env.OPENDOC_URL||(opts.allowLoopback?'http://127.0.0.1:8787':null);
  if(!configured)throw new ClientError('Supply --url with the intended OpenDoc origin.');
  opts.origin=endpoint(configured,opts.allowLoopback);
  const client=new OpenDocClient(opts.origin,{allowLoopback:opts.allowLoopback});
  await client.discover();
  if(!process.env.OPENDOC_TOKEN)out('Connecting to '+opts.origin);
  const who=await client.connect(await hiddenToken());
  out('Connected to '+opts.origin+' as '+who.principalId+' ('+who.tenantId+' / '+who.role+').');
  if(opts.command==='list')await list(client);
  else if(opts.command==='view')await view(client,opts.id);
  else if(opts.command==='edit'||opts.command==='new')await edit(client,opts,opts.id,opts.command==='new');
  else await menu(client,opts);
}
main().catch(error=>{err(error instanceof ClientError?error.message:'OpenDoc terminal client failed.');process.exitCode=1;});
