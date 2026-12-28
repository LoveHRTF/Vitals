import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const read = () => page.evaluate(() => ({
  power: document.querySelector('[data-card="power"] .card-value')?.textContent,
  cpu: document.querySelector('[data-card="cpu"] .card-value')?.textContent,
  temp: document.querySelector('[data-card="temp"] .card-value')?.textContent,
}))
for (let i = 0; i < 8; i++) { console.log(i+'s', JSON.stringify(await read())); await page.waitForTimeout(1000) }
await browser.close()
