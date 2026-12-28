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
// instrument: wrap console, inspect fan card spark
const info = await page.evaluate(() => {
  const fan = document.querySelector('[data-card="fan"]')
  const spark = fan?.querySelector('.spark')
  const svg = spark?.querySelector('svg path')
  return {
    fanExists: !!fan,
    sparkExists: !!spark,
    sparkRect: spark ? spark.getBoundingClientRect() : null,
    hasPath: !!svg,
    sparkHTML: spark ? spark.outerHTML.slice(0, 200) : null,
  }
})
console.log(JSON.stringify(info, null, 2))
// hover fan spark center slowly
if (info.sparkRect) {
  const r = info.sparkRect
  await page.mouse.move(r.x + r.width/2, r.y + r.height/2, {steps: 5})
  await page.waitForTimeout(600)
  const tip = await page.evaluate(() => document.querySelector('.spark-tooltip')?.textContent || 'NO TOOLTIP')
  console.log('fan tooltip:', tip)
}
console.log('errors:', errors.length)
for (const e of errors) console.log(e)
await browser.close()
