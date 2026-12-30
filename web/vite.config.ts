import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 开发服务器把 /api 转给哪个 vitalsd：默认是本机在跑的那个；
// 想用隔离的测试实例（不碰真实配置）时设 VITALS_DEV_API=http://127.0.0.1:<端口>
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