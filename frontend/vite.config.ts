import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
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
