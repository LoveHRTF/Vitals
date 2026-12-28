import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='24h'); if(b)b.click() })
await page.waitForTimeout(2500)
// hover cpu (hist, has data) first
const cpuBox = await page.evaluate(() => { const el=document.querySelector('[data-card="cpu"] .spark'); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })
await page.mouse.move(cpuBox.x, cpuBox.y, {steps:3}); await page.waitForTimeout(500)
console.log('HIST cpu tooltip:', await page.evaluate(() => document.querySelector('.spark-tooltip')?.textContent || 'NO TOOLTIP'))
// hover fan
const fanBox = await page.evaluate(() => { const el=document.querySelector('[data-card="fan"] .spark'); const r=el.getBoundingClientRect(); return {x:r.x+r.width*0.6,y:r.y+r.height/2} })
await page.mouse.move(fanBox.x, fanBox.y, {steps:3}); await page.waitForTimeout(700)
console.log('HIST fan tooltip:', await page.evaluate(() => document.querySelector('.spark-tooltip')?.textContent || 'NO TOOLTIP'))
console.log('error-screen present:', await page.evaluate(() => !!document.querySelector('.error-screen')))
console.log('error-screen text:', await page.evaluate(() => document.querySelector('.error-screen')?.textContent || 'none'))
console.log('pageerrors:', errors)
await browser.close()
