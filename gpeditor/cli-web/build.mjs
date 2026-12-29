import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
import {copyFile} from 'node:fs/promises';
const root=fileURLToPath(new URL('.',import.meta.url));
const outDir=fileURLToPath(new URL('../../opendoc/terminal-editor/dist/web/',import.meta.url));
await build({root,configFile:false,base:'./',plugins:[react()],build:{assetsInlineLimit:0,outDir,emptyOutDir:true,sourcemap:false,rollupOptions:{output:{entryFileNames:'assets/[name]-[hash].js',assetFileNames:'assets/[name]-[hash][extname]',chunkFileNames:'assets/[name]-[hash].js'}}}});
await copyFile(new URL('../THIRD_PARTY_NOTICES.md',import.meta.url),new URL('../../opendoc/terminal-editor/dist/web/THIRD_PARTY_NOTICES.md',import.meta.url));
