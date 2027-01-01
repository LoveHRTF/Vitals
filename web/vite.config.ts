import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// The vitalsd that the dev server proxies /api to. The default is the one that runs on this Mac.
// For an isolated test instance (which leaves the real config alone), set VITALS_DEV_API=http://127.0.0.1:<port>
const API = process.env.VITALS_DEV_API ?? 'http://127.0.0.1:8787'

const THEMES = ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink']
const FONT = '@fontsource-variable/fredoka/wght.css'

// Each theme is its own stylesheet (src/themeCss.ts). This adds an inline script at the top of <body> that
// links the stored theme's sheet while the page is parsed, so the first paint already has the right theme.
// It comes after the base stylesheet in <head>, which the theme rules rely on.
function themeLinks(): Plugin {
  return {
    name: 'vitals-theme-links',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const built = (source: string) => {
          const asset = Object.values(ctx.bundle ?? {}).find((f) => f.type === 'asset' && f.originalFileNames.some((n) => n.endsWith(source)))
          if (!asset) throw new Error(`theme stylesheet not in the build: ${source}`)
          return `./${asset.fileName}`
        }
        const url = (source: string, dev: string) => (ctx.bundle ? built(source) : dev)
        const map: Record<string, string[]> = {}
        for (const t of THEMES) map[t] = [url(`src/themes/${t}.css`, `/src/themes/${t}.css`)]
        map.pink.unshift(url(FONT, `/node_modules/${FONT}`))
        const code = `(function(){var m=${JSON.stringify(map)},t=document.documentElement.dataset.theme;if(!m[t])t='classic';`
          + `for(var i=0;i<m[t].length;i++)document.write('<link rel="stylesheet" data-theme-css="'+t+'" href="'+m[t][i]+'">')})()`
        return [{ tag: 'script', children: code, injectTo: 'body-prepend' }]
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), themeLinks()],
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