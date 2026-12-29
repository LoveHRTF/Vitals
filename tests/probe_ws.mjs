import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
const frames = await page.evaluate(() => new Promise((res) => {
  const ws = new WebSocket('ws://127.0.0.1:8787/api/v1/stream')
  const out = []
  ws.onmessage = (ev) => {
    const f = JSON.parse(ev.data)
    out.push([f.ts_ms, f.cpu?.package_w, f.gpu?.power_w])
    if (out.length === 6) { ws.close(); res(out) }
  }
  setTimeout(() => { ws.close(); res(out) }, 7000)
}))
console.log(JSON.stringify(frames))
await browser.close()
