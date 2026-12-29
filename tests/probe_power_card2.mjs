import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
for (let i = 0; i < 5; i++) {
  const t = await page.evaluate(() => document.querySelector('[data-card="power"]').textContent)
  console.log(i, t.slice(0, 90))
  await page.waitForTimeout(3000)
}
await browser.close()
