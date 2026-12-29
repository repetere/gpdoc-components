// Capability-scoped loopback editor; no bearer token or workspace access in browser. MIT.
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {join,extname} from 'node:path';
import {ClientError} from './client.mjs';
const root=fileURLToPath(new URL('../dist/web/',import.meta.url));
const types={'.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8'};
const safeMessage=code=>({REVISION_CONFLICT:'Revision conflict. Your browser draft is unchanged; reload only after preserving it.',SAVE_UNCERTAIN:'Save result uncertain. Check the current revision before writing again.',SAVE_DENIED:'Save denied. Draft retained.',FILE_BUSY:'File is busy; try again later.'}[code]??'Save failed. Draft retained.');
export async function startWebEditor(adapter,name,{noBrowser=false,config={}}={}){
 const entries=await readdir(join(root,'assets')).catch(()=>{throw new ClientError('Build the OpenDoc Web bundle first.');});
 const staticFiles=new Map([['',await readFile(join(root,'index.html'))]]);
 for(const entry of entries){if(!/^[A-Za-z0-9_.-]+\.(?:js|css|woff2?|ttf)$/.test(entry))throw new ClientError('Unexpected web asset.');staticFiles.set('assets/'+entry,await readFile(join(root,'assets',entry)));}
 const random=randomBytes(24).toString('hex'),prefix='/'+random+'/';let origin='',host='',busy=false,version=0;
 const server=createServer(async(req,res)=>{
  const finish=(status,data,type='application/json; charset=utf-8')=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});res.end(type.startsWith('application/json')?JSON.stringify(data):data);};
  try{
   if(req.headers.host!==host||!req.url?.startsWith(prefix)||req.url.includes('?')||req.url.includes('#'))return finish(404,{message:'Not found'});
   const part=req.url.slice(prefix.length);
   const snapshot=()=>{const s=adapter.snapshot();return {name,displayName:config.displayName||'OpenDoc',palette:config.palette,text:s.text,revision:s.revision,editable:s.editable}};
   if(req.method==='GET'&&part==='document')return finish(200,snapshot());
   if(req.method==='GET'&&staticFiles.has(part))return finish(200,staticFiles.get(part),part?types[extname(part)]:types['.html']);
   if(req.method!=='POST'||!['save','reload'].includes(part))return finish(404,{message:'Not found'});
   if(req.headers.origin!==origin||!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))return finish(403,{message:'Invalid origin'});
   if(busy)return finish(409,{message:'Another operation is in progress'});busy=true;
   try{
    let chunks=[],bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>4*1024*1024)return finish(413,{message:'Request too large'});chunks.push(chunk);}
    let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return finish(400,{message:'Invalid request'});}
    if(part==='reload'){const r=await adapter.host.reload();if(!r.ok)return finish(409,{message:'Reload failed; draft retained'});return finish(200,snapshot());}
    if(typeof body?.text!=='string'||Buffer.byteLength(body.text)>1024*1024||typeof body.revision!=='string')return finish(400,{message:'Invalid document'});
    const r=await adapter.host.save({text:body.text,expectedRevision:body.revision,version:++version,generation:0});
    if(!r.ok)return finish(r.error.code==='READ_ONLY'?403:409,{message:safeMessage(r.error.code)});
    return finish(200,{revision:r.value.revision});
   }finally{busy=false;}
  }catch{if(!res.headersSent)finish(500,{message:'OpenDoc request failed; draft retained'});else res.end();}
 });
 server.requestTimeout=30000;server.headersTimeout=10000;server.keepAliveTimeout=1000;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});host='127.0.0.1:'+server.address().port;origin='http://'+host;const url=origin+prefix;
 if(!noBrowser){const program=process.platform==='darwin'?'open':process.platform==='win32'?'rundll32.exe':'xdg-open';const args=process.platform==='win32'?['url.dll,FileProtocolHandler',url]:[url];const child=spawn(program,args,{shell:false,stdio:'ignore',detached:true});child.on('error',()=>{});child.unref();}
 return {url,close:()=>new Promise(resolve=>server.close(()=>resolve()))};
}
export async function runWebEditor(adapter,name,options={}){
 const runtime=await startWebEditor(adapter,name,options);process.stdout.write('OpenDoc editor: '+runtime.url+'\nKeep this terminal open; Ctrl-C closes the local editor.\n');
 await new Promise(resolve=>{const done=()=>{process.removeListener('SIGINT',done);process.removeListener('SIGTERM',done);resolve();};process.on('SIGINT',done);process.on('SIGTERM',done);});await runtime.close();
}
