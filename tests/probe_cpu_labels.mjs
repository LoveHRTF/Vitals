import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
for (const mode of ['type', 'core-type']) {
  await page.evaluate((m) => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cpu_display_mode: m }) }), mode)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  const geo = await page.evaluate(() => {
    const card = document.querySelector('[data-card="cpu"]')
    const rows = [...card.querySelectorAll('.card-chart')].map((r) => {
      const label = r.querySelector('.card-chart-label')
      const spark = r.querySelector('.spark')
      const plot = r.querySelector('.spark-plot')
      const lr = label.getBoundingClientRect(), sr = spark.getBoundingClientRect(), pr = plot?.getBoundingClientRect()
      return {
        labelText: label.textContent,
        rowH: Math.round(r.getBoundingClientRect().height),
        labelW: Math.round(lr.width), labelH: Math.round(lr.height),
        labelLines: Math.round(lr.height / 13),
        sparkH: Math.round(sr.height), sparkW: Math.round(sr.width),
        plotH: pr ? Math.round(pr.height) : null,
      }
    })
    const cardR = card.getBoundingClientRect()
    return { cardH: Math.round(cardR.height), cardW: Math.round(cardR.width), rows }
  })
  console.log(mode, JSON.stringify(geo, null, 1))
  await page.screenshot({ path: `/tmp/cpu_${mode}.png`, clip: await page.evaluate(() => { const r = document.querySelector('[data-card="cpu"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }) })
}
await browser.close()
