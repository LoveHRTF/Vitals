import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The vitalsd that the dev server proxies /api to. The default is the one that runs on this Mac.
// For an isolated test instance (which leaves the real config alone), set VITALS_DEV_API=http://127.0.0.1:<port>
const API = process.env.VITALS_DEV_API ?? 'http://127.0.0.1:8787'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: API, changeOrigin: true, ws: true },
      '/metrics': { target: API, changeOrigin: true },
    },
  },
})