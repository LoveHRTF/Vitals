import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.addInitScript(() => {
  window.__ws = []; window.__snap = 0
  const OrigWS = window.WebSocket
  window.WebSocket = class extends OrigWS {
    constructor(...a) { super(...a); this.addEventListener('message', (ev) => { try { const f = JSON.parse(ev.data); if (f.cpu) window.__ws.push([f.ts_ms, f.cpu.package_w]) } catch {} }) }
  }
  const of = window.fetch
  window.fetch = function (...a) { if (String(a[0]).includes('snapshot')) window.__snap++; return of.apply(this, a) }
})
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(4000)
for (let i = 0; i < 5; i++) {
  const r = await page.evaluate(() => ({ card: document.querySelector('[data-card="power"]').textContent.slice(0, 50), ws: window.__ws.slice(-3), wsN: window.__ws.length, snap: window.__snap }))
  console.log(i, JSON.stringify(r))
  await page.waitForTimeout(3000)
}
await browser.close()
