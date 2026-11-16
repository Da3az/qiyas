import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';

/**
 * Static SPA. No SSR anywhere, so there is no long-running frontend process to
 * leak memory or to keep alive — the build output is files a CDN can serve.
 */
export default defineConfig({
  plugins: [
    // Must come before the React plugin: it generates the route tree the
    // application imports.
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwind(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // The evidence files are the dashboard's data source for everything
      // except the playground, which is what lets the dashboard work with no
      // service running at all.
      '@evidence': fileURLToPath(new URL('../../docs/evidence', import.meta.url)),
      // The committed corpus, for the browser page.
      '@corpus': fileURLToPath(new URL('../harness/corpus', import.meta.url)),
      // The methodology page renders the repository's own markdown, so the
      // dashboard and the documentation cannot drift apart.
      '@docs': fileURLToPath(new URL('../../docs', import.meta.url)),
    },
  },
  server: {
    port: 5180,
    // The evidence files and the corpus live above the Vite root. Allowing the
    // repository root is narrower than it sounds: the dev server still refuses
    // anything outside it.
    fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] },
  },
  build: { outDir: 'dist', sourcemap: true },
});
