import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
for (let i = 0; i < 6; i++) {
  const r = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/snapshot?token=7a7d6addf17e659cc75d5a36')).json()
    const card = document.querySelector('[data-card="disk"] .card-value')?.textContent
    return { read_mbs: s.disk.read_mbs, card }
  })
  console.log(i+'s read_mbs='+r.read_mbs.toFixed(0)+'  card="'+r.card+'"')
  await page.waitForTimeout(1000)
}
await browser.close()
