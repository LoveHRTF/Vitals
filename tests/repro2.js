import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ permissions: ['clipboard-read','clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'')))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

const log = (m) => console.log(`[${errors.length}] ${m}`)

// 1. hover every sparkline in the grid
const sparkCount = await page.evaluate(() => document.querySelectorAll('.spark').length)
log('sparks: ' + sparkCount)
for (let i = 0; i < sparkCount; i++) {
  const box = await page.evaluate(i => { const el = document.querySelectorAll('.spark')[i]; if(!el) return null; const r = el.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2} }, i)
  if (box) { await page.mouse.move(box.x, box.y); await page.waitForTimeout(250) }
  if (errors.length) { log('crash hovering spark '+i); break }
}

// 2. expand each card, hover its chart, close
for (const id of ['cpu','mem','gpu','temp','power','ane','disk','net','battery','fan']) {
  await page.evaluate(id => document.querySelector(`[data-card="${id}"]`)?.click(), id)
  await page.waitForTimeout(900)
  // hover the expanded chart middle
  await page.mouse.move(590, 380); await page.waitForTimeout(300)
  await page.mouse.move(700, 300); await page.waitForTimeout(300)
  // close via Escape
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  if (errors.length) { log('crash expanding '+id); break }
  log('expanded '+id+' ok')
}
console.log('=== ERRORS (' + errors.length + ') ===')
for (const e of errors) console.log(e, '\n---')
await browser.close()
