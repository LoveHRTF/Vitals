import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const d = await page.evaluate(() => {
  const card = document.querySelector('[data-card="disk"]')
  const val = card?.querySelector('.card-value')
  return {
    fullText: val?.textContent,
    valueHTML: val?.innerHTML,
    sub: card?.querySelector('.card-sub')?.textContent,
  }
})
console.log('disk card:', JSON.stringify(d, null, 2))
// also raw diskR from snapshot
const raw = await page.evaluate(async () => (await fetch('/api/v1/snapshot?token=7a7d6addf17e659cc75d5a36')).json().then(s => s.disk))
console.log('raw disk:', JSON.stringify(raw))
await browser.close()
