// Public GPDoc document profile v1 (MIT). Preserve metadata; reviewing is a host capability.
import {randomUUID} from 'node:crypto';
import {parseDocument,visit,isAlias} from 'yaml';
import {ClientError} from './client.mjs';
import {ok,fail} from '../dist/engine/errors.js';
const map=v=>v&&typeof v==='object'&&!Array.isArray(v);
function strictHeader(raw){const doc=parseDocument(raw,{uniqueKeys:true,strict:true,schema:'core'});if(doc.errors.length||doc.warnings.length)throw new ClientError('Malformed or unsupported front matter.');visit(doc,(_key,node)=>{if(isAlias(node)||node?.anchor||node?.tag)throw new ClientError('YAML aliases, anchors and explicit tags are unsupported.');});const data=doc.toJS({maxAliasCount:0});if(raw.trimStart().startsWith('{'))JSON.parse(raw);return data;}
export function managedMetadata(data){if(!map(data)||!['document','slides'].includes(data.filetype)||['id','filename','created_at','updated_at'].some(k=>typeof data[k]!=='string'||!data[k])||('meta' in data&&!map(data.meta)))throw new ClientError('Managed document identity or metadata is invalid.');return data;}
export function parseManaged(text,{required=false}={}){
 const match=/^(?:\ufeff)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);if(!match){if(required)throw new ClientError('Managed Markdown requires a complete front matter envelope.');return null;}
 const raw=match[1],appearsManaged=/(?:^|\r?\n)\s*gpdoc_metadata\s*:/.test(raw)||/^\s*\{/.test(raw)&&/"filetype"\s*:/.test(raw);
 if(!appearsManaged){if(required)throw new ClientError('Managed Markdown identity is missing.');return null;}
 const root=strictHeader(raw);const data=raw.trimStart().startsWith('{')?root:root?.gpdoc_metadata;
 if(!raw.trimStart().startsWith('{')&&['id','filetype','meta'].some(k=>Object.hasOwn(root,k)))throw new ClientError('Competing root metadata fields.');
 managedMetadata(data);if('content' in data||'gpdoc_metadata' in data)throw new ClientError('The Markdown body is authoritative; competing embedded content is unsupported.');
 const meta=data.meta??{};return {data,header:match[0],body:text.slice(match[0].length),protected:!!(Object.hasOwn(meta,'suggestions')||Object.hasOwn(meta,'comments')||data.filetype!=='document')};
}
export function createManaged(text,filename,filetype='document'){
 const existing=parseManaged(text);if(existing)return text;
 const now=new Date().toISOString(),metadata={id:randomUUID(),filename,filetype,created_at:now,updated_at:now,meta:{location:'/'}};
 const generic=/^(?:\ufeff)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
 if(generic){const root=strictHeader(generic[1]);if(!map(root)||['id','filetype','meta','gpdoc_metadata'].some(k=>Object.hasOwn(root,k)))throw new ClientError('Cannot safely combine existing front matter with a managed document.');const newline=generic[0].includes('\r\n')?'\r\n':'\n';const lines=['gpdoc_metadata:',...Object.entries(metadata).filter(([k])=>k!=='meta').map(([k,v])=>'  '+k+': '+JSON.stringify(v)),'  meta:','    location: "/"'];const offset=generic[0].lastIndexOf(newline+'---');return generic[0].slice(0,offset)+newline+lines.join(newline)+generic[0].slice(offset)+text.slice(generic[0].length);}
 return '---\n'+JSON.stringify(metadata,null,2)+'\n---\n'+text;
}
export function managedAdapter(adapter,{required=false}={}){
 let active=parseManaged(adapter.snapshot().text,{required});
 const project=s=>{active=parseManaged(s.text,{required});return active?{...s,text:active.body,editable:s.editable&&!active.protected,reviewable:false,...(active.protected?{readOnlyReason:'protected-review'}:{}),metadataView:active.data,policy:{editable:s.policy.editable&&!active.protected,checkCandidate:text=>s.policy.checkCandidate(active.header+text)}}:s;};
 return {...adapter,snapshot:()=>project(adapter.snapshot()),host:{...adapter.host,async save(req){if(active?.protected)return fail('READ_ONLY');if(!active)return adapter.host.save(req);const body=req.text,header=active.header;const result=await adapter.host.save({...req,text:header+body});return result.ok?ok({...result.value,text:body}):result;},async reload(){const r=await adapter.host.reload();return r.ok?ok(project(r.value)):r;}},attach(session){adapter.attach({get snapshot(){const snap=session.snapshot;return active?{...snap,draft:{...snap.draft,text:active.header+snap.draft.text}}:snap;}});}};
}
