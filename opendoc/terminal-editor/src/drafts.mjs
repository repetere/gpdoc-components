// Original OpenDoc terminal client, MIT.
import {mkdir,lstat,mkdtemp,chmod,writeFile,readFile,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {ClientError} from './client.mjs';

async function privateDirectory(path) {
  await mkdir(path,{mode:0o700});
}
export async function draftDirectory(state,metadata,original) {
  const root=resolve(state || join(homedir(),'.opendoc-terminal'));
  try { await privateDirectory(root); } catch(e) { if(e.code!=='EEXIST') throw e; }
  const st=await lstat(root);
  if(!st.isDirectory() || st.isSymbolicLink() || (process.platform!=='win32' && ((st.mode & 0o077)!==0 || st.uid!==process.getuid()))) throw new ClientError('Draft state directory must be owned by you and private (mode 0700).');
  const dir=await mkdtemp(join(root,'draft-'));
  if(process.platform!=='win32')await chmod(dir,0o700);
  const path=join(dir,'draft.md');
  await writeFile(path,original,{mode:0o600,flag:'wx'});
  await writeFile(join(dir,'original.md'),original,{mode:0o600,flag:'wx'});
  await writeFile(join(dir,'metadata.json'),JSON.stringify(metadata,null,2)+'\n',{mode:0o600,flag:'wx'});
  return {dir,path};
}
export async function readDraft(path) {
  const stat=await lstat(path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)throw new ClientError('Draft is not a regular Markdown file of at most 1 MiB.');
  try { return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(path)); }
  catch { throw new ClientError('Draft could not be read as valid UTF-8.'); }
}
export function runEditor(path, executable, args = []) {
  const editor=executable||process.env.VISUAL||process.env.EDITOR||(process.platform==='win32'?'notepad':'nano');
  // Do not invoke a shell. Explicit arguments are separate tokens. Never pass bearer credentials to the editor.
  const env={...process.env};delete env.OPENDOC_TOKEN;delete env.TOKEN;
  const outcome=spawnSync(editor,[...args,path],{stdio:'inherit',shell:false,env});
  if(outcome.error||outcome.status!==0)throw new ClientError('Editor did not exit successfully. Use --editor with an executable path and separate --editor-arg options.');
}
export async function removeDraft(dir) { await rm(dir,{recursive:true,force:true}); }
export async function saveLatest(dir,latest) {
  await writeFile(join(dir,'latest.md'),latest,{mode:0o600,flag:'wx'});
}
