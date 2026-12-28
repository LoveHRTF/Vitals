import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
const ids = ['cpu','mem','gpu','temp','power','ane','disk','net','battery','fan']
const errScreen = () => page.evaluate(() => !!document.querySelector('.error-screen'))

// A. white-screen hunt: presets + expand + hover + zoom
for (const preset of ['Live','5m','1h','24h','7d','30d']) {
  await page.evaluate(p => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent===p); if(b)b.click() }, preset)
  await page.waitForTimeout(1500)
  const n = await page.evaluate(() => document.querySelectorAll('.spark').length)
  for (let i = 0; i < n; i++) {
    for (const fx of [0.1,0.4,0.7,0.95]) {
      const box = await page.evaluate(([i,fx]) => { const el=document.querySelectorAll('.spark')[i]; if(!el)return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width*fx,y:r.y+r.height/2} }, [i,fx])
      if (box) { await page.mouse.move(box.x, box.y); await page.waitForTimeout(80) }
    }
  }
  if (await errScreen()) { console.log('CRASH at preset', preset); break }
}
// expand each card + zoom inside
for (const id of ids) {
  await page.evaluate(id => document.querySelector(`[data-card="${id}"]`)?.click(), id)
  await page.waitForTimeout(800)
  // drag-zoom inside the chart
  await page.mouse.move(400, 350); await page.mouse.down(); await page.mouse.move(800, 350, {steps:5}); await page.mouse.up()
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape'); await page.waitForTimeout(400)
  if (await errScreen()) { console.log('CRASH expanding', id); break }
}
console.log('white-screen hunt: error-screen=' + await errScreen() + ' pageerrors=' + errors.length)

// B. x-domain check: 30d preset, inspect a sparkline path x-extent vs data presence
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='30d'); if(b)b.click() })
await page.waitForTimeout(2000)
const cpuPath = await page.evaluate(() => {
  const el = document.querySelector('[data-card="cpu"] .spark path')
  return el ? el.getAttribute('d')?.slice(0, 60) : 'none'
})
console.log('30d cpu spark path start:', cpuPath)
console.log('=== final error-screen=' + await errScreen() + ' ===')
for (const e of errors) console.log(e)
await browser.close()
