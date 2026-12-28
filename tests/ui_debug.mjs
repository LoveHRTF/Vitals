import { chromium } from 'playwright'
const log = (m) => console.log(`[${new Date().toISOString().slice(11,19)}] ${m}`)
log('launch')
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
page.on('pageerror', e => log('PAGEERROR: ' + String(e).slice(0, 200)))
log('goto domcontentloaded')
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded', timeout: 15000 })
log('goto done')
await page.waitForSelector('.card', { timeout: 10000 })
log('cards rendered')
await page.waitForTimeout(3000)
log('click cpu card')
await page.locator('[data-card="cpu"]').click({ timeout: 8000 })
log('clicked, waiting modal')
await page.waitForSelector('.modal', { timeout: 8000 })
log('modal appeared')
const info = await page.evaluate(() => ({
  canvas: document.querySelectorAll('canvas').length,
  uplot: document.querySelectorAll('.uplot-wrap').length,
  heatmap: document.querySelectorAll('.heatmap, canvas').length,
}))
log('modal content: ' + JSON.stringify(info))
await page.waitForTimeout(2000)
const s0 = await page.locator('.spark path').first().getAttribute('d', { timeout: 5000 })
log('spark d len: ' + (s0?.length ?? -1))
await browser.close()
log('done')
