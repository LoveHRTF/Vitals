import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
for (const label of ['7d', '30d']) {
  await page.evaluate((l) => { [...document.querySelectorAll('button')].find(b => b.textContent.trim() === l)?.click() }, label)
  await page.waitForTimeout(3000)
  for (const id of ['power', 'cpu', 'fan']) {
    const r = await page.evaluate((id) => {
      const card = document.querySelector(`[data-card="${id}"]`)
      if (!card) return 'missing'
      const paths = [...card.querySelectorAll('.spark path')].map(p => (p.getAttribute('d') || ''))
      const xs = paths[0] ? (paths[0].match(/M ([\d.]+)|L ([\d.]+)/g) || []).slice(0, 3) : []
      return { nPts: (paths[0]?.match(/L/g) || []).length + 1, first: xs, d0: paths[0]?.slice(0, 60) }
    }, id)
    console.log(label, id, JSON.stringify(r))
  }
  await page.screenshot({ path: `/tmp/range_${label}.png`, clip: { x: 0, y: 0, width: 1440, height: 900 } })
}
await browser.close()
