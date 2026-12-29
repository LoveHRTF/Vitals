import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(4000)
let last = '', changes = 0
for (let i = 0; i < 12; i++) {
  const t = await page.evaluate(() => document.querySelector('[data-card="power"]').textContent.slice(0, 40))
  if (t !== last) { changes++; last = t }
  console.log(i, t)
  await page.waitForTimeout(5000)
}
console.log('distinct values in 60s:', changes)
await page.screenshot({ path: '/tmp/power_card2.png', clip: await page.evaluate(() => { const r = document.querySelector('[data-card="power"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }) })
await browser.close()
