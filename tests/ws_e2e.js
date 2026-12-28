import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(1500)
const res = await page.evaluate(() => new Promise((resolve) => {
  const ws = new WebSocket('ws://127.0.0.1:8787/api/v1/stream')
  let n = 0; const ts = []
  ws.onopen = () => {}
  ws.onmessage = (ev) => { n++; const f = JSON.parse(ev.data); ts.push(f.ts_ms); if (n >= 6) { ws.close(); resolve({ count: n, deltas: ts.slice(1).map((t,i)=>t-ts[i]) }) } }
  ws.onerror = (e) => resolve({ error: 'ws error' })
  setTimeout(() => resolve({ count: n, timeout: true, deltas: ts.slice(1).map((t,i)=>t-ts[i]) }), 8000)
}))
console.log('WS e2e:', JSON.stringify(res))
await browser.close()
