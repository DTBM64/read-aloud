import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Use the onnxruntime build that loads its WebAssembly glue from public/ort/
// as a separate file: its multi-core helper threads need to start from that file.
const ortExtern = fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.wasm.min.mjs', import.meta.url));

// Writes precache.json: every built file the service worker should keep offline.
const precache = () => ({
  name: 'precache-list',
  generateBundle(_, bundle) {
    const files = [...Object.keys(bundle).filter((f) => f.startsWith('assets/')), 'ort/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.wasm'];
    this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) });
  },
});

export default defineConfig({
  base: './',
  plugins: [precache()],
  resolve: { alias: [{ find: /^onnxruntime-web\/wasm$/, replacement: ortExtern }] },
  worker: { format: 'es', plugins: () => [] },
  build: { target: 'safari16', assetsInlineLimit: 0, chunkSizeWarningLimit: 4000 },
});
