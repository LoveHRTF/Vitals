import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
for (let i = 0; i < 5; i++) {
  const d = await page.evaluate(() => {
    const card = document.querySelector('[data-card="disk"]')
    return { value: card?.querySelector('.card-value')?.textContent, sub: card?.querySelector('.card-sub')?.textContent }
  })
  console.log(i+'s', JSON.stringify(d))
  await page.waitForTimeout(1000)
}
await browser.close()
