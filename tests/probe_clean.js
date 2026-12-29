import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const cards = await page.evaluate(() => {
  const out = {}
  for (const id of ['gpu','ane','fan','power','temp']) {
    const c = document.querySelector(`[data-card="${id}"]`)
    out[id] = { value: c?.querySelector('.card-value')?.textContent, sub: c?.querySelector('.card-sub')?.textContent }
  }
  return out
})
console.log(JSON.stringify(cards, null, 1))
// scan whole page for leftover caveat strings
const body = await page.evaluate(() => document.body.innerText)
for (const s of ['macOS 27','无路径','idle','SMC','推断','降级','IOReport']) {
  if (body.includes(s)) console.log('LEFTOVER:', s)
}
console.log('caveat scan done')
await browser.close()
