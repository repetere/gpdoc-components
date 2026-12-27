// External deployment and presentation configuration; no credential fields. MIT.
import {readRegular} from './local-host.mjs';
import {ClientError} from './client.mjs';
const allowed=new Set(['displayName','serviceOrigin','palette']);
const color=/^#[a-fA-F0-9]{6}$/;
export async function loadConfig(path){
 if(!path)return {};
 let v;try{const {bytes}=await readRegular(path,64*1024);v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new ClientError('Cannot read external configuration as bounded JSON.');}
 if(!v||Object.getPrototypeOf(v)!==Object.prototype||Object.keys(v).some(k=>!allowed.has(k)))throw new ClientError('Unsupported configuration field. Credentials must not be stored here.');
 if(v.displayName!==undefined&&(typeof v.displayName!=='string'||v.displayName.length<1||v.displayName.length>40||/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(v.displayName)))throw new ClientError('Invalid display name.');
 if(v.serviceOrigin!==undefined&&typeof v.serviceOrigin!=='string')throw new ClientError('Invalid service origin.');
 if(v.palette!==undefined&&(!v.palette||Object.getPrototypeOf(v.palette)!==Object.prototype||Object.keys(v.palette).some(k=>!['foreground','background','accent'].includes(k))||Object.values(v.palette).some(c=>typeof c!=='string'||!color.test(c))))throw new ClientError('Invalid palette. Use six-digit hex colors.');
 return Object.freeze({...v,palette:v.palette?Object.freeze({...v.palette}):undefined});
}
export function brandAdapter(adapter,config={}){
 if(!config.palette)return adapter;
 const brand=s=>({...s,metadataView:{...s.metadataView,meta:{...s.metadataView.meta,theme:{palette:config.palette}}}});
 return {...adapter,snapshot:()=>brand(adapter.snapshot()),host:{...adapter.host,reload:async()=>{const r=await adapter.host.reload();return r.ok?{ok:true,value:brand(r.value)}:r;}}};
}
