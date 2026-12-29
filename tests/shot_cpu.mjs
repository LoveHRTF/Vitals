import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
for (const mode of ['type', 'core-type', 'core-all']) {
  await page.evaluate((m) => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cpu_display_mode: m }) }), mode)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  await page.screenshot({ path: `/tmp/cpu_${mode}.png`, clip: await page.evaluate(() => { const r = document.querySelector('[data-card="cpu"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 880) } }) })
}
await browser.close()
