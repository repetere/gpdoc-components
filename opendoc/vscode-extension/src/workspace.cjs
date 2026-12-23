// In-memory revision authority for a single explicit editor connection.
'use strict';
const {ClientError, verifyText} = require('./client.cjs');
class DocumentSession {
  #client; #records = new Map(); #active = true; #working = false;
  constructor(client) { this.#client=client; }
  get active() { return this.#active; }
  get busy() { return this.#working; }
  get identity() { return this.#client.identity; }
  get canWrite() { return this.#active && ['owner','editor'].includes(this.identity?.role); }
  #assertActive() { if(!this.#active) throw new ClientError('SESSION','This document belongs to a disconnected OpenDoc session. Copy any local draft before closing.'); }
  async #run(action) {
    this.#assertActive();
    if(this.#working) throw new ClientError('BUSY','Wait for the current OpenDoc request to finish.');
    this.#working=true;
    try {return await action();} finally {this.#working=false;}
  }
  disconnect() {
    if(this.busy) throw new ClientError('BUSY','Wait for the current OpenDoc request to finish.');
    this.#active=false; this.#records.clear();
  }
  get(id) { this.#assertActive(); const record=this.#records.get(id); if(!record) throw new ClientError('NOT_FOUND','Open the document from the OpenDoc list first.'); return record; }
  forget(id) { if(!this.busy) this.#records.delete(id); }
  async list() { return this.#run(()=>this.#client.list()); }
  async check() { return this.#run(()=>this.#client.checkSession()); }
  async open(id) {
    return this.#run(async()=>{
      if(!this.#records.has(id)) this.#records.set(id,this.#record(await this.#client.get(id)));
      return this.get(id);
    });
  }
  #record(doc) { return {doc, mtime:Date.now(), baseline:doc.etag, blocked:false, reviewed:null}; }
  async create(id,title) {
    return this.#run(async()=>{ const doc=await this.#client.create(id,title,''); const record=this.#record(doc); this.#records.set(id,record); return record; });
  }
  async save(id,content) {
    return this.#run(async()=>{
      const r=this.get(id);
      if(r.blocked) throw new ClientError('CONFLICT','Save is blocked until you compare the saved revision and explicitly accept a reviewed baseline.');
      verifyText(r.doc.title,content);
      try {
        const doc=await this.#client.replace(id,r.doc.title,content,r.baseline);
        r.doc=doc; r.baseline=doc.etag; r.reviewed=null; r.mtime=Math.max(Date.now(),r.mtime+1);
        return r;
      } catch (e) {
        // A lost acknowledgment or protocol error can conceal a committed write.
        // Also fence role/identity errors; never retry or silently refresh the ETag.
        r.blocked=true; r.reviewed=null; throw e;
      }
    });
  }
  async review(id) {
    return this.#run(async()=>{
      const r=this.get(id);
      r.reviewed=null;
      const doc=await this.#client.get(id);
      r.reviewed=doc;
      return doc;
    });
  }
  acceptReviewed(id,etag) {
    this.#assertActive();
    if(this.busy) throw new ClientError('BUSY','Wait for the current OpenDoc request to finish.');
    const r=this.get(id);
    if(!r.reviewed || r.reviewed.etag !== etag) throw new ClientError('CONFLICT','Compare the current saved version again.');
    if(!this.canWrite) throw new ClientError('FORBIDDEN','Your OpenDoc role is read-only.');
    r.baseline=r.reviewed.etag;
    // Preserve the reviewed server title, not an earlier title that might have changed.
    r.doc={...r.doc,title:r.reviewed.title};
    r.reviewed=null; r.blocked=false;
    // No remote mutation and no file event; keep the native editor buffer intact.
  }
}
module.exports = {DocumentSession};
