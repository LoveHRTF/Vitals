import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
const axes = await page.evaluate(() => {
  const out = {}
  for (const id of ['battery', 'fan', 'disk-disk0']) {
    const card = document.querySelector(`[data-card="${id}"]`)
    if (!card) { out[id] = 'missing'; continue }
    const ys = [...card.querySelectorAll('.spark-yaxis')].map((y) => y.textContent.trim())
    out[id] = ys
  }
  return out
})
console.log(JSON.stringify(axes))
await browser.close()
