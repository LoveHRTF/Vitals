import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
const ids = ['cpu','mem','gpu','temp','power','ane','disk','net','battery','fan']

for (const preset of ['Live','5m','1h','24h','7d','30d']) {
  await page.evaluate(p => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent===p); if(b)b.click() }, preset)
  await page.waitForTimeout(1800)
  // hover every spark across the full width (hits null regions too)
  const n = await page.evaluate(() => document.querySelectorAll('.spark').length)
  for (let i = 0; i < n; i++) {
    for (const fx of [0.15, 0.5, 0.85]) {
      const box = await page.evaluate(([i,fx]) => { const el=document.querySelectorAll('.spark')[i]; if(!el)return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width*fx, y:r.y+r.height/2} }, [i,fx])
      if (box) { await page.mouse.move(box.x, box.y); await page.waitForTimeout(120) }
    }
  }
  const errScreen = await page.evaluate(() => !!document.querySelector('.error-screen'))
  console.log(`preset=${preset} sparks=${n} error-screen=${errScreen} pageerrors=${errors.length}`)
  if (errScreen || errors.length) break
}
// expand each card in hist mode
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='24h'); if(b)b.click() })
await page.waitForTimeout(1500)
for (const id of ids) {
  await page.evaluate(id => document.querySelector(`[data-card="${id}"]`)?.click(), id)
  await page.waitForTimeout(700)
  await page.mouse.move(640, 360); await page.waitForTimeout(250)
  await page.keyboard.press('Escape'); await page.waitForTimeout(400)
  if (await page.evaluate(() => !!document.querySelector('.error-screen'))) { console.log('crash expanding '+id); break }
}
console.log('=== final: error-screen='+await page.evaluate(()=>!!document.querySelector('.error-screen'))+' pageerrors='+errors.length+' ===')
for (const e of errors) console.log(e)
await browser.close()
