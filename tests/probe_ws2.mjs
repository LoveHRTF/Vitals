import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.addInitScript(() => {
  window.__ws = { n: 0, last: 0, opened: 0, closed: 0 }
  const OrigWS = window.WebSocket
  window.WebSocket = class extends OrigWS {
    constructor(...a) { super(...a); window.__ws.opened++; this.addEventListener('open', () => window.__ws.opened++); this.addEventListener('close', () => window.__ws.closed++); this.addEventListener('message', () => { window.__ws.n++; window.__ws.last = Date.now() }) }
  }
})
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(6000)
console.log('after 6s:', JSON.stringify(await page.evaluate(() => window.__ws)))
await page.waitForTimeout(10000)
console.log('after 16s:', JSON.stringify(await page.evaluate(() => window.__ws)))
const val = await page.evaluate(() => document.querySelector('[data-card="power"]').textContent.slice(0, 80))
console.log('power card text:', val)
await browser.close()
