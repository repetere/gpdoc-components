'use strict';
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {runTests}=require('@vscode/test-electron');
(async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'opendoc-vscode-test-'));
  const development=process.env.OPENDOC_EXTENSION_PATH??path.resolve(__dirname,'..');
  try {
    const result=await runTests({
      version:'1.105.1',
      extensionDevelopmentPath:development,
      extensionTestsPath:path.resolve(__dirname,'desktop.cjs'),
      launchArgs:[dir,'--disable-extensions','--skip-welcome','--skip-release-notes','--disable-workspace-trust','--disable-gpu','--no-sandbox','--user-data-dir',path.join(dir,'user'),'--extensions-dir',path.join(dir,'extensions')],
      extensionTestsEnv:{OPENDOC_TEST_SERVER_ROOT:path.resolve(__dirname,'../..'),OPENDOC_SCREENSHOT_READY:process.env.OPENDOC_SCREENSHOT_READY??''}
    });
    if(result!==0) process.exitCode=1;
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error('OpenDoc desktop smoke failed:',e.message);process.exitCode=1;});
