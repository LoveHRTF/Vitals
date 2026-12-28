import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ permissions: ['clipboard-read','clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'')))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
const ids = ['cpu','mem','gpu','temp','power','ane','disk','net','battery','fan']
const views = ['monitor','about','hub']
let iter = 0
const t0 = Date.now()
while (Date.now() - t0 < 75000 && !errors.length) {
  iter++
  const r = Math.random()
  if (r < 0.3) {
    // toggle view via nav
    await page.evaluate(() => { const b = document.querySelectorAll('.topbar button, nav button, .nav button'); if (b.length) b[Math.floor(Math.random()*b.length)].click() })
  } else if (r < 0.6) {
    const id = ids[Math.floor(Math.random()*ids.length)]
    await page.evaluate(id => document.querySelector(`[data-card="${id}"]`)?.click(), id)
    await page.waitForTimeout(400 + Math.random()*600)
    await page.keyboard.press('Escape')
  } else if (r < 0.8) {
    const n = await page.evaluate(() => document.querySelectorAll('.time-presets button').length)
    await page.evaluate(i => { const b = document.querySelectorAll('.time-presets button'); if(b[i]) b[i].click() }, Math.floor(Math.random()*n))
  } else {
    // hover random spark
    const n = await page.evaluate(() => document.querySelectorAll('.spark').length)
    const i = Math.floor(Math.random()*n)
    const box = await page.evaluate(i => { const el=document.querySelectorAll('.spark')[i]; if(!el)return null; const r=el.getBoundingClientRect(); return {x:r.x+Math.random()*r.width,y:r.y+r.height/2} }, i)
    if (box) await page.mouse.move(box.x, box.y)
  }
  await page.waitForTimeout(500 + Math.random()*800)
}
console.log('iterations:', iter)
console.log('=== ERRORS (' + errors.length + ') ===')
for (const e of errors) console.log(e, '\n---')
await browser.close()
