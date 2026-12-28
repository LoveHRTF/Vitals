import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
for (let i = 0; i < 6; i++) {
  const d = await page.evaluate(() => {
    const card = document.querySelector('[data-card="disk"]')
    return { value: card?.querySelector('.card-value')?.textContent, sub: card?.querySelector('.card-sub')?.textContent }
  })
  const raw = await page.evaluate(async () => (await fetch('/api/v1/snapshot?token=7a7d6addf17e659cc75d5a36')).json().then(s => s.disk.read_mbs))
  console.log(i+'s read_mbs='+raw.toFixed(1)+' card='+JSON.stringify(d.value)+' sub='+d.sub)
  await page.waitForTimeout(1000)
}
await browser.close()
