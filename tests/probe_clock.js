import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
for (let i = 0; i < 4; i++) {
  const badge = await page.evaluate(() => document.querySelector('.live-badge')?.textContent)
  console.log(i+'s badge: '+JSON.stringify(badge))
  await page.waitForTimeout(1000)
}
await browser.close()
