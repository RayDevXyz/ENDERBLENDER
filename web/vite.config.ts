import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` proxies the API to a server started with `cargo run` (port 8080).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: 'http://localhost:8080', ws: true },
    },
  },
  // three.js alone is ~700 kB; the app is a single-page tool, so one chunk is fine.
  build: { chunkSizeWarningLimit: 1200 },
  test: { environment: 'node' },
});
