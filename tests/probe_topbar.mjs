import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const t = await page.evaluate(() => {
  const bar = document.querySelector('.topbar')
  return { txt: bar.innerText.replace(/\n/g, ' | '), hasBadge: !!bar.querySelector('.live-badge') }
})
console.log(JSON.stringify(t))
await browser.close()
