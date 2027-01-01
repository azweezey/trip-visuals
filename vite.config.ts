import { defineConfig } from 'vite';

// Served from GitHub Pages at https://azweezey.github.io/trip-visuals/
export default defineConfig({
  base: '/trip-visuals/',
  build: { target: ['es2020', 'chrome100'], modulePreload: { polyfill: false }, outDir: 'dist-local', chunkSizeWarningLimit: 900 },
  preview: { host: '0.0.0.0', port: 4386, strictPort: true, allowedHosts: true },
});
