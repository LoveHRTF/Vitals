import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.addInitScript(() => {
  window.__ws = []
  const OrigWS = window.WebSocket
  window.WebSocket = class extends OrigWS {
    constructor(...a) { super(...a); this.addEventListener('message', (ev) => { try { const f = JSON.parse(ev.data); if (f.cpu) window.__ws.push([f.ts_ms, f.cpu.package_w]) } catch {} }) }
  }
})
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(8000)
const ws = await page.evaluate(() => window.__ws)
console.log('page ws frames:', JSON.stringify(ws))
const card = await page.evaluate(() => document.querySelector('[data-card="power"]').textContent.slice(0, 60))
console.log('card:', card)
await browser.close()
