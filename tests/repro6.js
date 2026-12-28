import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'')))
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
// live mode: hover cpu spark (has data) -> tooltip should appear
const cpuBox = await page.evaluate(() => { const el=document.querySelector('[data-card="cpu"] .spark'); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })
await page.mouse.move(cpuBox.x, cpuBox.y, {steps:3})
await page.waitForTimeout(500)
console.log('LIVE cpu tooltip:', await page.evaluate(() => document.querySelector('.spark-tooltip')?.textContent || 'NO TOOLTIP'))
// now 24h hist, hover fan
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='24h'); if(b)b.click() })
await page.waitForTimeout(2500)
const fanBox = await page.evaluate(() => { const el=document.querySelector('[data-card="fan"] .spark'); const r=el.getBoundingClientRect(); return {x:r.x+r.width*0.6,y:r.y+r.height/2} })
console.log('fan box:', JSON.stringify(fanBox))
await page.mouse.move(fanBox.x, fanBox.y, {steps:3})
await page.waitForTimeout(600)
console.log('HIST fan tooltip:', await page.evaluate(() => document.querySelector('.spark-tooltip')?.textContent || 'NO TOOLTIP'))
console.log('errors:', errors.length)
for (const e of errors) console.log(e)
await browser.close()
