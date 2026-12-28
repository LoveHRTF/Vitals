import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ permissions: ['clipboard-read','clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'')))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='24h'); if(b)b.click() })
await page.waitForTimeout(2500)
// dispatch a real mousemove on the fan spark to trigger React onMove
const res = await page.evaluate(() => {
  const spark = document.querySelector('[data-card="fan"] .spark')
  if (!spark) return 'no spark'
  const r = spark.getBoundingClientRect()
  const evt = new MouseEvent('mousemove', { clientX: r.x + r.width*0.6, clientY: r.y + r.height/2, bubbles: true })
  spark.dispatchEvent(evt)
  return 'dispatched'
})
console.log(res)
await page.waitForTimeout(800)
const tip = await page.evaluate(() => document.querySelector('.spark-tooltip')?.textContent || 'NO TOOLTIP')
console.log('fan tooltip:', tip)
console.log('errors:', errors.length)
for (const e of errors) console.log(e)
await browser.close()
