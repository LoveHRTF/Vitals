import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(4000)
const info = await page.evaluate(() => {
  const card = document.querySelector('[data-card="power"]')
  const svg = card.querySelector('.spark svg')
  const paths = [...card.querySelectorAll('.spark path')].map(p => ({ d: (p.getAttribute('d')||'').slice(0,80), len: (p.getAttribute('d')||'').length }))
  const ys = [...card.querySelectorAll('.spark-yaxis *')].map(e => e.textContent.trim())
  return { hasSvg: !!svg, nPaths: paths.length, paths, ys, txt: card.textContent.slice(0,60) }
})
console.log(JSON.stringify(info, null, 1))
await page.screenshot({ path: '/tmp/pwr_chart.png', clip: await page.evaluate(() => { const r = document.querySelector('[data-card="power"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }) })
await browser.close()
