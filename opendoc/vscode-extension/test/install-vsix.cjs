// MIT: verify the actual local unsigned VSIX using the separately licensed
// desktop VS Code CLI in an isolated test profile, not by unzipping alone.
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {downloadAndUnzipVSCode,resolveCliArgsFromVSCodeExecutablePath}=require('@vscode/test-electron');
(async()=>{
 const location=process.argv[2];if(!location||!path.isAbsolute(location))throw Error('Absolute temporary install path required');
 fs.mkdirSync(location,{recursive:true});
 const executable=await downloadAndUnzipVSCode('1.105.1');
 const [cli,...args]=resolveCliArgsFromVSCodeExecutablePath(executable);
 const extdir=path.join(location,'extensions'),userdir=path.join(location,'user');
 const base=[...args,'--extensions-dir',extdir,'--user-data-dir',userdir,'--no-sandbox','--disable-gpu'];
 const run=(...params)=>{
  const result=spawnSync(cli,[...base,...params],{encoding:'utf8',timeout:120000});
  if(result.status!==0)throw Error('VS Code CLI failure: '+(result.stderr||result.error?.message||result.status));
  return result.stdout;
 };
 const vsix=path.resolve(__dirname,'../dist/opendoc-0.1.0.vsix');
 run('--install-extension',vsix,'--force');
 const installed=run('--list-extensions','--show-versions');
 if(!installed.split(/\r?\n/).some(line=>line.trim().toLowerCase()==='repetere.opendoc@0.1.0'))throw Error('Installed reference extension identity/version not confirmed');
 const extensionPath=path.join(extdir,fs.readdirSync(extdir).find(name=>name.toLowerCase().startsWith('repetere.opendoc-0.1.0'))||'missing');
 if(!fs.existsSync(path.join(extensionPath,'package.json')))throw Error('Installed extension package missing');
 fs.writeFileSync(path.join(location,'installed-path.txt'),extensionPath,'utf8');
 console.log('Confirmed installed unsigned VSIX in isolated VS Code CLI: repetere.opendoc@0.1.0');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
