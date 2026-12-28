import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ permissions: ['clipboard-read','clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'')))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
// select 24h preset -> hist mode
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='24h'); if(b)b.click() })
await page.waitForTimeout(2000)
console.log('mode: hist (24h)')
// hover each spark, especially fan (all-null) and power (has nulls)
const n = await page.evaluate(() => document.querySelectorAll('.spark').length)
for (let i = 0; i < n; i++) {
  const title = await page.evaluate(i => document.querySelectorAll('[data-card]')[i]?.getAttribute('data-card'), i)
  const box = await page.evaluate(i => { const el=document.querySelectorAll('.spark')[i]; if(!el)return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width*0.7, y:r.y+r.height/2} }, i)
  if (box) { await page.mouse.move(box.x, box.y); await page.waitForTimeout(400) }
  console.log(`hover spark[${i}] (${title}) errors=${errors.length}`)
  if (errors.length) break
}
console.log('=== ERRORS (' + errors.length + ') ===')
for (const e of errors) console.log(e, '\n---')
await browser.close()
