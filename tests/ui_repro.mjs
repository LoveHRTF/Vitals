import { chromium } from 'playwright'
const log = m => console.log(`[${Date.now()%100000}] ${m}`)
const browser = await chromium.launch()
const page = await browser.newPage()
page.on('crash', () => log('PAGE CRASHED'))
page.on('pageerror', e => log('PAGEERROR ' + String(e).slice(0,150)))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
log('loaded, clicking cpu via evaluate')
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
log('click returned')
for (let i = 0; i < 5; i++) {
  await page.waitForTimeout(1000)
  const n = await page.evaluate(() => document.querySelectorAll('.modal').length)
  log(`t+${i+1}s modal=${n}`)
}
log('dom probe done')
await browser.close()
log('closed')
