import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
page.on('console', m => { const t = m.text(); if (t.startsWith('[uplot') || t.startsWith('[onZoom]')) console.log(t) })
await page.goto('http://localhost:5179', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(2500)
console.log('--- click cpu ---')
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
await page.waitForTimeout(5000)
console.log('--- final canvases:', await page.evaluate(() => document.querySelectorAll('.modal canvas').length),
  'wraps:', await page.evaluate(() => Array.from(document.querySelectorAll('.uplot-wrap')).map(w=>w.children.length).join(',')))
await browser.close()
