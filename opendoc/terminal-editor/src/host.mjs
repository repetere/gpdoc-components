// OpenDoc revision-bound native editor host. MIT.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { validUnicode, fail, ok } from '../dist/engine/errors.js';
import { writeRoles, checkBody } from './client.mjs';
import { draftDirectory, removeDraft, saveLatest } from './drafts.mjs';
const hash = (d)=>createHash('sha256').update(JSON.stringify(d)).digest('hex');
export function createOpenDocHost({client,origin,id,baseline,creating=false,title,readOnly=false,stateDir}) {
  let base=baseline, isNew=creating, uncertain=null, conflict=false, controller=null;
  const recovery=[];
  const revision=()=>hash([origin,client.identity.tenantId,id,base?.etag??null,base?.doc.content??'']);
  const draftEditable=()=>!readOnly && writeRoles.has(client.identity.role);
  const snapshot=()=>{
    const editable=draftEditable();
    return {text:base?.doc.content??'',revision:revision(),editable,reviewable:false,
      ...(editable?{}:{readOnlyReason:'permissions'}),metadataView:{},envelope:null,
      policy:{editable,checkCandidate:text=>!validUnicode(text)?fail('INVALID_ENCODING'):Buffer.byteLength(text)>1048576?fail('FILE_TOO_LARGE'):ok(undefined)}};
  };
  async function preserve(text) {
    const dir=await draftDirectory(stateDir,{deployment:origin,id,title:title??base?.doc.title??id,creating:isNew,etag:base?.etag??null,principal:client.identity.principalId,tenant:client.identity.tenantId},base?.doc.content??'');
    await writeFile(dir.path,text,{mode:0o600});
    recovery.push(dir);return dir;
  }
  function receipt(req){return ok({text:req.text,version:req.version,generation:req.generation,revision:revision(),warnings:[]});}
  async function save(req) {
    if(!draftEditable()||req.review)return fail('READ_ONLY');
    if(req.expectedRevision!==revision()||conflict)return fail('REVISION_CONFLICT');
    const docTitle=title??base?.doc.title??id;
    try {checkBody(docTitle,req.text);}catch{return fail('FILE_TOO_LARGE');}
    // The editor invokes save again only to verify an uncertain write. Never resend it.
    if(uncertain) {
      if(req.text!==uncertain.text)return fail('SAVE_UNCERTAIN');
      try {
        const latest=await client.open(id);
        if(latest.doc.content===uncertain.text&&latest.doc.title===uncertain.title&&latest.etag!==base?.etag){base=latest;isNew=false;uncertain=null;return receipt(req);}
      }catch{}
      return fail('SAVE_UNCERTAIN');
    }
    if(!isNew&&req.text===base.doc.content&&docTitle===base.doc.title)return receipt(req);
    let local;
    try {local=await preserve(req.text);}catch{return fail('SAVE_DENIED');}
    try {
      const result=isNew?await client.create(id,docTitle,req.text):await client.save(id,docTitle,req.text,base.etag);
      if(result.doc.content!==req.text||result.doc.title!==docTitle)throw new Error('unconfirmed response');
      base=result;isNew=false;
      try {await removeDraft(local.dir);recovery.splice(recovery.indexOf(local),1);}catch{}
      return receipt(req);
    } catch(e) {
      if(e?.status===412||e?.status===409){conflict=true;try{const latest=await client.open(id);await saveLatest(local.dir,latest.doc.content);}catch{}return fail('REVISION_CONFLICT');}
      if([401,403,404,413,428,429].includes(e?.status))return fail('SAVE_DENIED');
      uncertain={text:req.text,title:docTitle};return fail('SAVE_UNCERTAIN');
    }
  }
  async function reload() {
    try {
      // Preserve arbitrary newer unsaved edits before accepting a remote baseline.
      const draft=controller?.snapshot.draft;
      if(draft?.dirty)await preserve(draft.text);
      const latest=await client.open(id);
      base=latest;isNew=false;uncertain=null;conflict=false;return ok(snapshot());
    }catch{return fail('SAVE_FAILED');}
  }
  return {snapshot,host:{save,reload,readApprovedImage:async()=>fail('MEDIA_DENIED')},
    attach(session){controller=session;},
    async finish(){const draft=controller?.snapshot.draft;if(draft?.dirty)await preserve(draft.text);return recovery.map(r=>r.path);}
  };
}
