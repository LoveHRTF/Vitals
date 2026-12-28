import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
page.on('pageerror', e => console.log('PAGEERROR:', String(e).slice(0, 300)))
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE-ERR:', m.text().slice(0, 200)) })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(2500)
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
await page.waitForTimeout(3000)
const dump = await page.evaluate(() => {
  const modal = document.querySelector('.modal')
  if (!modal) return 'NO MODAL'
  return {
    canvases: modal.querySelectorAll('canvas').length,
    uplotWraps: modal.querySelectorAll('.uplot-wrap').length,
    uplotChildren: Array.from(modal.querySelectorAll('.uplot-wrap')).map(w => w.children.length + ':' + w.innerHTML.slice(0, 60)),
    heatmapWrap: modal.querySelectorAll('.heatmap-wrap').length,
    chartBlocks: modal.querySelectorAll('.chart-block').length,
    modalText: modal.innerText.slice(0, 300),
  }
})
console.log(JSON.stringify(dump, null, 1))
await browser.close()
