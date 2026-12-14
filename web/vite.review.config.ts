import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The review guide page, phase 1: a standalone demo build (sample guide,
// demo transport) into dist/review-demo, for publishing as a static bundle.
// It touches neither the dashboard nor the share build. Phase 2 moves the
// page into the share build; until then it already keeps to that build's
// rules: no inline scripts, no remote fonts or CDNs, no eval, no data: URLs.
const root = import.meta.dirname

export default defineConfig({
  root: path.resolve(root, 'review/demo'),
  base: './',
  // guide.json and change.diff, served next to the page as a guide artifact holds them.
  publicDir: path.resolve(root, 'review/demo/public'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(root, 'src') },
  },
  worker: { format: 'es' },
  build: {
    outDir: path.resolve(root, 'dist/review-demo'),
    emptyOutDir: true,
    modulePreload: false,
    // Fonts and icons are files, never data: URLs a strict CSP would refuse.
    assetsInlineLimit: 0,
  },
})
