import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
const grab = () => page.evaluate(() => {
  const card = document.querySelector('[data-card="power"]')
  const val = card.querySelector('.card-value, .value, [class*=value]')?.textContent?.trim()
  const sub = card.querySelector('.card-sub, [class*=sub]')?.textContent?.trim()
  // sparkline path d length + last point y
  const svg = card.querySelector('.spark svg')
  const paths = [...card.querySelectorAll('.spark path')].map(p => (p.getAttribute('d')||'').slice(0, 60))
  const ys = [...card.querySelectorAll('.spark-yaxis *')].map(e => e.textContent.trim())
  return { val, sub, nPaths: paths.length, firstPath: paths[0], ys }
})
for (let i = 0; i < 4; i++) { console.log(JSON.stringify(await grab())); await page.waitForTimeout(4000) }
await page.screenshot({ path: '/tmp/power_card.png', clip: await page.evaluate(() => { const r = document.querySelector('[data-card="power"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }) })
await browser.close()
