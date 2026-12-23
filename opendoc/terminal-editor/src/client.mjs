// Original OpenDoc terminal client, MIT.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ETAG = /^"[1-9]\d{0,15}"$/;
const ROLES = ['owner', 'editor', 'viewer', 'commenter'];
export const writeRoles = new Set(['owner','editor']);
export class ClientError extends Error {
  constructor(message, status = 0) { super(message); this.name = 'ClientError'; this.status = status; }
}
export function endpoint(value, allowLoopback = false) {
  if(typeof value!=='string'||value.length>2048||/[\x00-\x20\x7f\\?#]/.test(value))throw new ClientError('Enter a canonical deployment origin only.');
  let url;
  try { url = new URL(value); } catch { throw new ClientError('Enter a valid HTTPS deployment URL.'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || (value!==url.origin&&value!==url.origin+'/')) throw new ClientError('Enter the deployment origin only, with no credentials, path, query or fragment.');
  const local = url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && allowLoopback)) throw new ClientError('Use HTTPS. Plain HTTP needs --allow-loopback-http and an explicit loopback IP.');
  return url.origin;
}
export function validId(id) {
  if (!ID.test(id ?? '')) throw new ClientError('Use a document ID of 1–64 letters, digits, underscores or hyphens, beginning with a letter or digit.');
  return id;
}
function validToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~+\/=-]{1,8192}$/.test(token)) throw new ClientError('A valid bearer token is required.');
  return token;
}
function sameIdentity(a,b) { return a.principalId === b.principalId && a.tenantId === b.tenantId; }
function checkIdentity(identity) {
  if (typeof identity?.principalId !== 'string' || typeof identity?.tenantId !== 'string' || !ROLES.includes(identity?.role)) throw new ClientError('Unexpected OpenDoc session response.');
  return identity;
}
function checkDocument(doc,id,etag) {
  if (doc?.id !== id || typeof doc?.content !== 'string' || typeof doc?.title !== 'string' || !Number.isSafeInteger(doc?.revision) || !ETAG.test(etag ?? '') || etag !== '"' + doc.revision + '"') throw new ClientError('Unexpected document or revision response. If this followed a save, review the current server document before retrying.');
  return { doc, etag };
}
const messages = new Map([[401,'Authentication failed. Supply a current token.'],[403,'Access denied by OpenDoc.'],[404,'Document or endpoint not found.'],[409,'Document ID already exists.'],[412,'Revision conflict: another client may have saved newer content.'],[413,'Document exceeds the service limit.'],[428,'Missing required revision.'],[429,'Service capacity or rate limit exceeded.'],[503,'Service temporarily unavailable.']]);
async function boundedJson(res) {
  if (!res.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !res.body) throw new ClientError('Unexpected response format.');
  const reader = res.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const {done,value} = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > 8*1024*1024) { await reader.cancel(); throw new ClientError('OpenDoc response exceeds the client limit.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ClientError('Invalid JSON response.'); }
}
export class OpenDocClient {
  #origin; #token; #identity; #discovered=false;
  constructor(origin, { allowLoopback = false } = {}) { this.#origin = endpoint(origin,allowLoopback); }
  async #request(path, { method='GET', body, etag, auth=true }={}) {
    const headers={accept:'application/json'};
    if (auth) headers.authorization='Bearer '+this.#token;
    if (body !== undefined) headers['content-type']='application/json';
    if (etag !== undefined) headers['if-match']=etag;
    let res;
    try {
      res=await fetch(this.#origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});
    } catch { throw new ClientError('OpenDoc request failed (network, TLS, timeout or redirect). A write may be uncertain; review the current document before retrying.'); }
    if (!res.ok) { await res.body?.cancel().catch(()=>{}); throw new ClientError(messages.get(res.status)??'OpenDoc request failed (HTTP '+res.status+').',res.status); }
    return { data: await boundedJson(res), etag: res.headers.get('etag') };
  }
  async discover() {
    const {data}=await this.#request('/api/v1/capabilities',{auth:false});
    if (data?.apiVersion!=='1'||data?.authorization!=='tenant-roles'||data?.features?.conditionalWrites!==true) throw new ClientError('Endpoint is not a supported OpenDoc v1 revision service.');
    this.#discovered=true;return data;
  }
  async connect(token) {
    if(!this.#discovered)await this.discover();
    this.#token=validToken(token);
    try { this.#identity=checkIdentity((await this.#request('/api/v1/session')).data); return {...this.#identity}; }
    catch(error) { this.#token=undefined;throw error; }
  }
  get identity() { return {...this.#identity}; }
  async #verify(write=false) {
    const current=checkIdentity((await this.#request('/api/v1/session')).data);
    if (!this.#identity || !sameIdentity(current,this.#identity)) throw new ClientError('Session identity or tenant changed. Reconnect explicitly; drafts are not uploaded.',403);
    if(write&&!writeRoles.has(current.role)) throw new ClientError('This role is read-only. Draft was not uploaded.',403);
    return current;
  }
  async list() {
    await this.#verify();
    const {data}=await this.#request('/api/v1/documents');
    await this.#verify();
    if(!Array.isArray(data?.documents)||data.documents.some(d=>!ID.test(d?.id??'')||typeof d?.title!=='string'||!Number.isSafeInteger(d?.revision))) throw new ClientError('Unexpected document list.');
    return data.documents;
  }
  async open(id) {
    validId(id);await this.#verify();
    const {data,etag}=await this.#request('/api/v1/documents/'+encodeURIComponent(id));
    await this.#verify();
    return checkDocument(data,id,etag);
  }
  async create(id,title,content) {
    validId(id);checkBody(title,content);await this.#verify(true);
    const {data,etag}=await this.#request('/api/v1/documents',{method:'POST',body:{id,title,content}});
    await this.#verify();
    return checkDocument(data,id,etag);
  }
  async save(id,title,content,etag) {
    validId(id);checkBody(title,content);
    if(!ETAG.test(etag??''))throw new ClientError('Cannot save without the exact revision read from the server.');
    await this.#verify(true);
    const {data,etag:next}=await this.#request('/api/v1/documents/'+encodeURIComponent(id),{method:'PUT',etag,body:{title,content}});
    await this.#verify();
    return checkDocument(data,id,next);
  }
}
export function checkBody(title,content) {
  if(typeof title!=='string'||title.length>200)throw new ClientError('Title must have at most 200 UTF-16 code units.');
  if(typeof content!=='string'||Buffer.byteLength(content,'utf8')>1024*1024)throw new ClientError('Markdown must be valid UTF-8 of at most 1 MiB.');
}
