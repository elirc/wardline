import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.API_URL ?? 'http://localhost:3180';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@wardline\/ui\/styles\.css$/, replacement: source('ui/src/styles.css') },
      { find: /^@wardline\/([a-z]+)$/, replacement: source('$1/src/index.ts') },
    ],
  },
  server: { port: 5180, strictPort: true, proxy: { '/api': api, '/health': api } },
});

function source(path: string) {
  return fileURLToPath(new URL('../../packages/', import.meta.url)) + path;
}
