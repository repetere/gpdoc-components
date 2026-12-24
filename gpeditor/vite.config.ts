import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import dts from 'vite-plugin-dts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const metadata = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const externals = Object.keys({...metadata.dependencies, ...metadata.peerDependencies});
export default defineConfig({
  plugins: [react(), dts({ rollupTypes: true })],
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'GpdocEditor', formats: ['es'], cssFileName: 'editor',
      fileName: format => format === 'es' ? 'index.js' : 'index.cjs',
    },
    rollupOptions: { external: id => externals.some(name => id === name || id.startsWith(`${name}/`)) },
    cssCodeSplit: false, sourcemap: true,
  },
});
