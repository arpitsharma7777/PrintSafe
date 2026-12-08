import { defineConfig, normalizePath } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { createRequire } from 'node:module'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const require = createRequire(import.meta.url)
const pdfjsDistPath = path.dirname(require.resolve('pdfjs-dist/package.json'))
const wasmDir = normalizePath(path.join(pdfjsDistPath, 'wasm'))

export default defineConfig({
  plugins: [
    react(),
    // PDF.js loads JBIG2/JPEG 2000 decoders from /wasm/. Copy the directory
    // flat into build output and serve it from dev; the plugin preserves the
    // full node_modules path unless stripBase is set.
    viteStaticCopy({
      targets: [{ src: wasmDir, dest: 'wasm', rename: { stripBase: true } }],
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    // The backend allowlists exactly FRONTEND_URL. Fail instead of silently
    // moving to another port, which would be blocked by CORS.
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY || 'http://localhost:5000',
        changeOrigin: true,
      },
      // Must be regex: bare '/s' also matches '/src/...' and breaks Vite assets
      '^/s/': {
        target: process.env.VITE_API_PROXY || 'http://localhost:5000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: process.env.VITE_API_PROXY || 'http://localhost:5000',
        ws: true,
      },
    },
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
})
