// Original OpenDoc REST client. MIT; see LICENSE.
'use strict';
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const TENANT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const ROLES = new Set(['owner','editor','viewer','commenter']);
const MAX_CONTENT = 1024 * 1024;
const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_LIST = 1000;
const MAX_TOKEN = 8192;
class ClientError extends Error {
  constructor(code, message) { super(message); this.name = 'OpenDocError'; this.code = code; }
}
function fail(code, message) { throw new ClientError(code, message); }
function endpoint(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f\\?#]/.test(value)) fail('ENDPOINT','Enter an exact HTTPS origin, or an HTTP loopback IP origin for a local demo.');
  let u;
  try { u = new URL(value); } catch { fail('ENDPOINT','Invalid deployment URL.'); }
  if (u.username || u.password || u.pathname !== '/' || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(u.hostname))) || (value !== u.origin && value !== u.origin + '/')) {
    fail('ENDPOINT','Use a canonical HTTPS origin (HTTP allowed only for 127.0.0.1 or [::1]); no paths, credentials, or redirects.');
  }
  return u.origin;
}
function validateToken(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_TOKEN || !/^[A-Za-z0-9._~+/-]+={0,2}$/.test(value)) fail('TOKEN','Enter a valid bounded bearer access token.');
  return value;
}
const isRecord = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function verifySession(value) {
  if (!isRecord(value) || typeof value.principalId !== 'string' || !ID.test(value.principalId) || typeof value.tenantId !== 'string' || !TENANT.test(value.tenantId) || !ROLES.has(value.role)) fail('PROTOCOL','OpenDoc returned an invalid session.');
  return Object.freeze({ principalId: value.principalId, tenantId: value.tenantId, role: value.role });
}
function verifyMetadata(value) {
  if (!isRecord(value) || typeof value.id !== 'string' || !ID.test(value.id) || typeof value.title !== 'string' || value.title.length > 200 || !Number.isSafeInteger(value.revision) || value.revision < 1) fail('PROTOCOL','OpenDoc returned an invalid document.');
  return { id: value.id, title: value.title, revision: value.revision };
}
function verifyDocument(value, etag, id) {
  const metadata = verifyMetadata(value);
  if (id !== undefined && metadata.id !== id || typeof value.content !== 'string' || Buffer.byteLength(value.content) > MAX_CONTENT || etag !== '"' + metadata.revision + '"') fail('PROTOCOL','OpenDoc returned an invalid document or revision.');
  return Object.freeze({...metadata, content: value.content, etag});
}
function verifyText(title, content) {
  if (typeof title !== 'string' || title.length > 200 || typeof content !== 'string' || Buffer.byteLength(content) > MAX_CONTENT) fail('TEXT_LIMIT','Title exceeds 200 characters or Markdown exceeds 1 MiB.');
}
function route(id) {
  if (typeof id !== 'string' || !ID.test(id)) fail('DOCUMENT_ID','Invalid OpenDoc document ID.');
  return '/api/v1/documents/' + id;
}
const statusErrors = {
  401: ['AUTH','OpenDoc authentication required. Reconnect explicitly.'],
  403: ['FORBIDDEN','OpenDoc denied access. Check session or ask your administrator.'],
  404: ['NOT_FOUND','Document not found.'],
  409: ['CONFLICT','Document already exists. Refresh the list.'],
  412: ['CONFLICT','The saved revision changed. Compare with the saved revision first.'],
  413: ['TEXT_LIMIT','Document exceeds the server limit.'],
  428: ['CONFLICT','The server requires a current revision. Compare before saving.'],
  429: ['CAPACITY','The OpenDoc reference service reached its capacity.']
};
async function boundedJson(response) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) fail('PROTOCOL','OpenDoc returned a non-JSON response.');
  const declared = response.headers.get('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE)) fail('PROTOCOL','OpenDoc response exceeds the client limit.');
  if (!response.body) fail('PROTOCOL','OpenDoc returned an empty response.');
  const reader = response.body.getReader(); let size = 0; const chunks = [];
  try {
    while (true) {
      const {done,value} = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) { await reader.cancel(); fail('PROTOCOL','OpenDoc response exceeds the client limit.'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size))); }
  catch { fail('PROTOCOL','OpenDoc returned invalid JSON.'); }
}
class RestClient {
  #origin; #secret; #identity; #fetch;
  constructor(url, secret, fetcher = globalThis.fetch) {
    this.#origin = endpoint(url);
    if (typeof secret !== 'function' || typeof fetcher !== 'function') throw new TypeError('Secret reader and fetch required.');
    this.#secret = secret; this.#fetch = fetcher;
  }
  get origin() { return this.#origin; }
  get identity() { return this.#identity; }
  async #request(method, path, { body, etag, publicRequest = false } = {}) {
    const headers = {'Accept':'application/json'};
    if (!publicRequest) headers.Authorization = 'Bearer ' + validateToken(await this.#secret());
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (etag !== undefined) headers['If-Match'] = etag;
    let response;
    try {
      response = await this.#fetch(this.#origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect:'error', signal: AbortSignal.timeout(20_000) });
    } catch { fail('UNAVAILABLE','OpenDoc request failed or timed out. No automatic retry was made.'); }
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(()=>{});
      const [code,message] = statusErrors[response.status] ?? ['UNAVAILABLE','OpenDoc request did not succeed. No automatic retry was made.'];
      fail(code,message);
    }
    let value;
    try { value = await boundedJson(response); }
    catch (e) { if(e instanceof ClientError) throw e; fail('UNAVAILABLE','OpenDoc response was interrupted; no automatic retry was made.'); }
    return { value, etag: response.headers.get('etag') };
  }
  async connect() {
    if (this.#identity) fail('SESSION','This connection was already bound.');
    const {value:c} = await this.#request('GET','/api/v1/capabilities',{publicRequest:true});
    if (c?.apiVersion !== '1' || c?.features?.conditionalWrites !== true || c?.authorization !== 'tenant-roles') fail('PROTOCOL','Deployment does not advertise a compatible OpenDoc REST v1 API.');
    const {value} = await this.#request('GET','/api/v1/session');
    this.#identity = verifySession(value);
    return this.#identity;
  }
  async checkSession(write = false) {
    if (!this.#identity) fail('SESSION','Connect to an OpenDoc deployment first.');
    const {value} = await this.#request('GET','/api/v1/session');
    const identity = verifySession(value);
    if (identity.principalId !== this.#identity.principalId || identity.tenantId !== this.#identity.tenantId) fail('IDENTITY','The OpenDoc account or tenant changed. Disconnect and reconnect; old drafts cannot be saved to the new account.');
    this.#identity = identity;
    if (write && !['owner','editor'].includes(identity.role)) fail('FORBIDDEN','Your OpenDoc tenant role is read-only.');
    return identity;
  }
  async list() {
    await this.checkSession();
    const {value} = await this.#request('GET','/api/v1/documents');
    await this.checkSession();
    if (!Array.isArray(value?.documents) || value.documents.length > MAX_LIST) fail('PROTOCOL','OpenDoc returned an invalid or oversized list.');
    const result = value.documents.map(verifyMetadata);
    if (new Set(result.map(d=>d.id)).size !== result.length) fail('PROTOCOL','OpenDoc returned duplicate document IDs.');
    return result;
  }
  async get(id) {
    const url = route(id);
    await this.checkSession();
    const {value,etag} = await this.#request('GET',url);
    await this.checkSession();
    return verifyDocument(value,etag,id);
  }
  async create(id,title,content='') {
    route(id); verifyText(title,content); await this.checkSession(true);
    const {value,etag} = await this.#request('POST','/api/v1/documents',{ body:{id,title,content} });
    await this.checkSession();
    return verifyDocument(value,etag,id);
  }
  async replace(id,title,content,etag) {
    const url = route(id); verifyText(title,content);
    if (typeof etag !== 'string' || !/^"[1-9]\d{0,15}"$/.test(etag) || !Number.isSafeInteger(Number(etag.slice(1,-1)))) fail('CONFLICT','Missing or invalid reviewed revision. Compare first.');
    await this.checkSession(true);
    const outcome = await this.#request('PUT',url,{ body:{title,content},etag });
    await this.checkSession();
    return verifyDocument(outcome.value,outcome.etag,id);
  }
}
module.exports = {RestClient, ClientError, endpoint, validateToken, verifyText, MAX_CONTENT};
