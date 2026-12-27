import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=dirname(fileURLToPath(import.meta.url));
rmSync(join(root,'dist/engine'),{recursive:true,force:true});
const result=spawnSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'-p','engine/tsconfig.json','--noEmit','false','--outDir','dist/engine','--rootDir','engine/src'],{cwd:root,stdio:'inherit'});
if(result.status!==0)process.exit(result.status||1);
const lock=JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8'));
const notices=['# Third-party runtime notices','The native engine is MIT. Its bundled dependencies retain their own licenses.'];
const allowed=new Set(['MIT','ISC','BSD-2-Clause','BSD-3-Clause','Apache-2.0','0BSD','Unlicense','PSF-2.0','(BSD-2-Clause AND MIT)']);
for(const [rel,entry] of Object.entries(lock.packages).sort(([a],[b])=>a.localeCompare(b))){
 if(!rel||entry.dev)continue;
 const dir=join(root,rel),pkg=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
 const label=pkg.license||(pkg.name==='format'&&pkg.version==='0.2.2'?'MIT':null);
 if(!allowed.has(label))throw new Error('Review dependency license: '+pkg.name+' '+pkg.version);
 const names=readdirSync(dir).filter(n=>/^(licen[sc]e|copying|notice)([.-]|$)/i.test(n)).sort();
 const license=names.length?names.map(n=>readFileSync(join(dir,n),'utf8')).join('\n\n'):pkg.name==='format'&&pkg.version==='0.2.2'?readFileSync(join(root,'licenses/format-0.2.2.txt'),'utf8'):pkg.name==='@nodable/entities'&&pkg.version==='3.1.0'?readFileSync(join(root,'licenses/nodable-entities-3.1.0.txt'),'utf8'):null;
 if(!license)throw new Error('Missing dependency notice: '+pkg.name);
 notices.push(`## ${pkg.name} ${pkg.version} (${label})\n\n${license.trim().split(/\r?\n/).map(line=>line.trimEnd()).join('\n')}`);
}
writeFileSync(join(root,'THIRD_PARTY_NOTICES.md'),notices.join('\n\n')+'\n');
