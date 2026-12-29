import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
// switch to 1h preset (hist mode)
await page.evaluate(() => { const b=[...document.querySelectorAll('.time-presets button')].find(x=>x.textContent==='1h'); if(b)b.click() })
await page.waitForTimeout(1500)
const read = () => page.evaluate(() => {
  const g = (id) => document.querySelector(`[data-card="${id}"] .card-value`)?.textContent
  return { cpu: g('cpu'), power: g('power'), temp: g('temp'), disk: g('disk'), net: g('net') }
})
console.log('--- hist mode (1h), watching 6s ---')
for (let i = 0; i < 6; i++) { console.log(i+'s', JSON.stringify(await read())); await page.waitForTimeout(1000) }
await browser.close()
