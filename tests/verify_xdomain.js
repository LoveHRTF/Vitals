import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
// 30d window: power data only exists recently (powermetrics enabled recently)
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='30d'); if(b)b.click() })
await page.waitForTimeout(2500)
for (const id of ['cpu','power','fan','ane']) {
  const info = await page.evaluate(id => {
    const card = document.querySelector(`[data-card="${id}"]`)
    const path = card?.querySelector('.spark path[stroke]') // the line path (not area fill)
    const d = path?.getAttribute('d') || ''
    // extract first and last x coords
    const xs = [...d.matchAll(/[ML]\s*(-?[\d.]+)/g)].map(m => parseFloat(m[1]))
    return { hasPath: !!path, firstX: xs[0], lastX: xs[xs.length-1], nPts: xs.length }
  }, id)
  console.log(id, JSON.stringify(info))
}
// how far back does power data actually go?
const span = await page.evaluate(async () => {
  const r = await fetch('/api/v1/history?series=cpu.package_w&from=' + (Math.floor(Date.now()/1000)-30*86400) + '&to=' + Math.floor(Date.now()/1000) + '&token=7a7d6addf17e659cc75d5a36')
  const j = await r.json()
  const rows = j.series['cpu.package_w'] || []
  if (!rows.length) return 'no rows'
  const now = Math.floor(Date.now()/1000)
  return `rows=${rows.length} span_hours=${((rows[rows.length-1][0]-rows[0][0])/3600).toFixed(1)} firstIsHoursAgo=${((now-rows[0][0])/3600).toFixed(1)}`
})
console.log('power 30d span:', span)
await browser.close()
