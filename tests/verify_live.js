import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
const errors = []
page.on('pageerror', e => errors.push(e.message))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
// monitor view: time presets present
console.log('monitor time-presets:', await page.evaluate(() => document.querySelectorAll('.time-presets button').length))
// power value present (ANE card not empty)
const aneVal = await page.evaluate(() => document.querySelector('[data-card="ane"] .card-value')?.textContent)
console.log('ANE card value:', JSON.stringify(aneVal))
// sample power value twice 2s apart to confirm it can change (live)
const read = () => page.evaluate(() => document.querySelector('[data-card="power"] .card-value')?.textContent)
const v1 = await read(); await page.waitForTimeout(2500); const v2 = await read()
console.log('power v1=', v1, 'v2=', v2)
// switch to About: time presets should be GONE
await page.evaluate(() => { const b=[...document.querySelectorAll('.icon-btn')].find(x=>x.title==='About'); if(b)b.click() })
await page.waitForTimeout(800)
console.log('about time-presets:', await page.evaluate(() => document.querySelectorAll('.time-presets button').length))
console.log('about live-badge:', await page.evaluate(() => document.querySelectorAll('.live-badge').length))
// back to monitor
await page.evaluate(() => { const b=[...document.querySelectorAll('.icon-btn')].find(x=>x.title==='About'); if(b)b.click() })
await page.waitForTimeout(500)
console.log('back monitor time-presets:', await page.evaluate(() => document.querySelectorAll('.time-presets button').length))
console.log('pageerrors:', errors.length, errors.slice(0,2))
await browser.close()
