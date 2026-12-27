// OpenDoc portable local Markdown host. MIT.
import {createHash,randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {open,lstat,realpath,rename,unlink,mkdir,rmdir,link} from 'node:fs/promises';
import {dirname,basename,resolve,isAbsolute,relative,sep,extname} from 'node:path';
import {ok,fail,validUnicode} from '../dist/engine/errors.js';
import {ClientError} from './client.mjs';
import {draftDirectory} from './drafts.mjs';
import {writeFile} from 'node:fs/promises';
const MAX=1024*1024;
const digest=(b)=>createHash('sha256').update(b).digest('hex');
const decode=(bytes)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
export async function readRegular(path,max=MAX){
 const before=await lstat(path);
 if(!before.isFile()||before.isSymbolicLink()||before.size>max)throw new ClientError('Expected a regular bounded file, not a symlink.');
 const fd=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{ const st=await fd.stat(); if(!st.isFile()||st.dev!==before.dev||st.ino!==before.ino||st.size>max)throw new ClientError('File changed or exceeds size limit.');
  const data=Buffer.alloc(max+1);let end=0;while(end<data.length){const {bytesRead}=await fd.read(data,end,data.length-end,end);if(!bytesRead)break;end+=bytesRead;}if(end>max)throw new ClientError('File exceeds size limit.');
  const after=await fd.stat(); if(st.size!==after.size||st.mtimeMs!==after.mtimeMs||st.ctimeMs!==after.ctimeMs)throw new ClientError('File changed while reading.');
  return {bytes:data.subarray(0,end),stat:after};
 }finally{await fd.close();}
}
export async function canonicalTarget(file){const absolute=resolve(file),parent=await realpath(dirname(absolute));return resolve(parent,basename(absolute));}
async function load(path,{missing=false}={}){try{const {bytes,stat}=await readRegular(path);return {text:decode(bytes),revision:digest(bytes),mode:stat.mode&0o777,missing:false};}catch(e){if(missing&&e.code==='ENOENT')return {text:'',revision:digest('missing:'+path),mode:0o600,missing:true};throw e;}}
export const candidate=text=>!validUnicode(text)?fail('INVALID_ENCODING'):Buffer.byteLength(text)>MAX?fail('FILE_TOO_LARGE'):ok(undefined);
export async function writeRevision(path,text,base){
 if(!candidate(text).ok)return fail('FILE_TOO_LARGE');
 const lock=path+'.opendoc-lock', temp=path+'.opendoc-'+randomBytes(12).toString('hex')+'.tmp';let ownLock=false,ownTemp=false;
 try{
  try{await mkdir(lock,{mode:0o700});ownLock=true;}catch(e){return fail(e.code==='EEXIST'?'FILE_BUSY':'SAVE_DENIED');}
  const now=await load(path,{missing:true});if(now.revision!==base.revision||now.missing!==base.missing)return fail('REVISION_CONFLICT');
  const fd=await open(temp,'wx',base.mode);ownTemp=true;try{await fd.chmod(base.mode);await fd.writeFile(text,'utf8');await fd.sync();}finally{await fd.close();}
  const final=await load(path,{missing:true});if(final.revision!==base.revision||final.missing!==base.missing)return fail('REVISION_CONFLICT');
  if(base.missing){try{await link(temp,path);}catch(e){if(e.code==='EEXIST')return fail('REVISION_CONFLICT');throw e;}}else await rename(temp,path);
  const saved=await load(path);if(saved.text!==text)return fail('SAVE_UNCERTAIN');return ok(saved);
 }catch(e){return fail(e.code==='EACCES'||e.code==='EPERM'?'SAVE_DENIED':'SAVE_UNCERTAIN');}
 finally{if(ownTemp)await unlink(temp).catch(()=>{});if(ownLock)await rmdir(lock).catch(()=>{});}
}
export async function createLocalHost(file,{readOnly=false}={}){
 const path=await canonicalTarget(file);let base=await load(path);let controller=null;let uncertain=null;
 const snapshot=()=>({text:base.text,revision:base.revision,editable:!readOnly,reviewable:false,...(readOnly?{readOnlyReason:'permissions'}:{}),metadataView:{},envelope:null,policy:{editable:!readOnly,checkCandidate:candidate}});
 const receipt=(req)=>ok({text:req.text,version:req.version,generation:req.generation,revision:base.revision,warnings:[]});
 const host={async save(req){if(readOnly||req.review)return fail('READ_ONLY');if(req.expectedRevision!==base.revision)return fail('REVISION_CONFLICT');if(uncertain!==null){try{const latest=await load(path);if(req.text===uncertain&&latest.text===uncertain){base=latest;uncertain=null;return receipt(req);}}catch{}return fail('SAVE_UNCERTAIN');} if(req.text===base.text)return receipt(req);const result=await writeRevision(path,req.text,base);if(!result.ok){if(result.error.code==='SAVE_UNCERTAIN')uncertain=req.text;return result;}base=result.value;return receipt(req);},
 async reload(){try{base=await load(path);uncertain=null;return ok(snapshot());}catch{return fail('SAVE_FAILED');}},
 async readApprovedImage(ref,confirm){try{if(typeof ref!=='string'||ref.length>1024||isAbsolute(ref)||/[\\\x00-\x1f:#?]/.test(ref)||extname(ref).toLowerCase()!=='.png')return fail('MEDIA_DENIED'); const root=dirname(path),target=resolve(root,ref),rel=relative(root,target);if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))return fail('MEDIA_DENIED');if(await realpath(target)!==target)return fail('MEDIA_DENIED');if(!await confirm(rel))return fail('MEDIA_DENIED');if(await realpath(target)!==target)return fail('MEDIA_DENIED');const {bytes}=await readRegular(target,2*1024*1024);return ok(bytes);}catch{return fail('MEDIA_DENIED');}}};
 return {snapshot,host,attach(session){controller=session;},async finish(){const draft=controller?.snapshot.draft;if(draft?.dirty){const dir=await draftDirectory(process.env.OPENDOC_STATE_DIR,{local:path,revision:base.revision},base.text);await writeFile(dir.path,draft.text,{mode:0o600});return [dir.path];}return [];}};
}
export async function createLocalFile(file,text){const path=await canonicalTarget(file);const base=await load(path,{missing:true});if(!base.missing)throw new ClientError('File already exists; no overwrite attempted.');const result=await writeRevision(path,text,base);if(!result.ok)throw new ClientError(result.error.message);return path;}
export async function replaceLocalFile(file,text,expectedBytes){const path=await canonicalTarget(file);const base=await load(path);if(base.revision!==digest(expectedBytes))throw new ClientError('File changed; no overwrite attempted.');const result=await writeRevision(path,text,base);if(!result.ok)throw new ClientError(result.error.message);return path;}
