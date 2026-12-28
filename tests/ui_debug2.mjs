import { chromium } from 'playwright'
const log = (m) => console.log(`[${new Date().toISOString().slice(11,19)}] ${m}`)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
page.on('pageerror', e => log('PAGEERROR: ' + String(e).slice(0, 300)))
page.on('console', m => log('CONSOLE[' + m.type() + ']: ' + m.text().slice(0, 200)))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(2500)
log('clicking')
await page.locator('[data-card="cpu"]').click()
await page.waitForTimeout(2500)
const info = await page.evaluate(() => ({
  backdrop: document.querySelectorAll('.modal-backdrop').length,
  modal: document.querySelectorAll('.modal').length,
  canvas: document.querySelectorAll('canvas').length,
  uplotWrap: document.querySelectorAll('.uplot-wrap').length,
  chartBlock: document.querySelectorAll('.chart-block').length,
  appChildren: document.querySelector('.app')?.children.length,
  bodyLen: document.body.innerText.length,
  sparkCount: document.querySelectorAll('.spark').length,
}))
log(JSON.stringify(info))
await browser.close()
