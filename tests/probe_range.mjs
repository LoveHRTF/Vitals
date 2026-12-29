import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
// 切到 6h preset（数据不满 6h 的部分应空）
const btns = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /h|分|時|時/.test(t)).slice(0, 12))
console.log('time buttons:', btns)
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => /6\s*h|6小时|6H/.test(b.textContent)); b?.click() })
await page.waitForTimeout(3000)
for (const id of ['power', 'cpu', 'mem']) {
  const r = await page.evaluate((id) => {
    const card = document.querySelector(`[data-card="${id}"]`)
    if (!card) return 'missing'
    const paths = [...card.querySelectorAll('.spark path')].map(p => (p.getAttribute('d') || ''))
    return { n: paths.length, d0: paths[0]?.slice(0, 120) }
  }, id)
  console.log(id, JSON.stringify(r))
}
await page.screenshot({ path: '/tmp/range6h.png', fullPage: false })
await browser.close()
