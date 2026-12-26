import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/** Serve the production headers in `vite preview`, so the browser tests run under the real CSP. */
function pagesHeaders() {
  const block = readFileSync('public/_headers', 'utf8').split('\n\n')[0];
  return Object.fromEntries(block.split('\n').slice(1).map((l) => {
    const i = l.indexOf(':');
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  }));
}

export default defineConfig({
  plugins: [react()],
  // Fonts stay as files: the exporter fetches them and the CSP only allows same-origin requests.
  build: { target: 'es2022', assetsInlineLimit: 0 },
  preview: { headers: pagesHeaders() },
  test: { include: ['tests/unit/**/*.test.ts'] },
});
