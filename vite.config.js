import { defineConfig } from 'vite';

// Writes precache.json: every built file the service worker should keep offline.
const precache = () => ({
  name: 'precache-list',
  generateBundle(_, bundle) {
    const files = Object.keys(bundle).filter((f) => f.startsWith('assets/'));
    this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) });
  },
});

export default defineConfig({
  base: './',
  plugins: [precache()],
  worker: { format: 'es', plugins: () => [] },
  build: { target: 'safari16', assetsInlineLimit: 0, chunkSizeWarningLimit: 4000 },
});
