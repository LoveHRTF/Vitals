import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ permissions: ['clipboard-read','clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'')))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

const nPresets = await page.evaluate(() => document.querySelectorAll('.time-presets button').length)
console.log('preset buttons:', nPresets)
// click each time preset (switches to hist mode)
for (let i = 0; i < nPresets; i++) {
  const label = await page.evaluate(i => document.querySelectorAll('.time-presets button')[i]?.textContent, i)
  await page.evaluate(i => document.querySelectorAll('.time-presets button')[i]?.click(), i)
  await page.waitForTimeout(1200)
  console.log(`clicked preset[${i}]="${label}" errors=${errors.length}`)
  if (errors.length) break
}
console.log('=== ERRORS (' + errors.length + ') ===')
for (const e of errors) console.log(e, '\n---')
await browser.close()
