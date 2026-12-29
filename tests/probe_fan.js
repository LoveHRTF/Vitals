import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const fan = await page.evaluate(() => {
  const c = document.querySelector('[data-card="fan"]')
  return { value: c?.querySelector('.card-value')?.textContent, sub: c?.querySelector('.card-sub')?.textContent }
})
console.log('idle fan card:', JSON.stringify(fan))
const raw = await page.evaluate(async () => (await fetch('/api/v1/snapshot?token=7a7d6addf17e659cc75d5a36')).json().then(s => ({fans: s.fans, temp: s.cpu.temp_c})))
console.log('raw:', JSON.stringify(raw))
await browser.close()
