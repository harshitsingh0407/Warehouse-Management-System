import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { SECURITY_HEADERS } from './security-headers';

/**
 * Vite: dev server with instant hot reload + production bundler.
 *
 * The proxy is the key piece of our architecture (ADR-0007): the browser calls
 * http://localhost:5173/api/... (same origin as the page) and Vite forwards it to the API on
 * :3000. Netlify does exactly the same in production, so the code never contains an API host.
 */
const API_TARGET = process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
    },
  },
  preview: {
    port: 4173,
    // The production build, served with the production security headers (ADR-0028).
    headers: { ...SECURITY_HEADERS },
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
    },
  },
  build: {
    // Maps are written for error tracking but not linked from the bundles (and nginx/Netlify
    // don't serve them), so the readable source isn't published with the app.
    sourcemap: 'hidden',
    outDir: 'dist',
  },
});
