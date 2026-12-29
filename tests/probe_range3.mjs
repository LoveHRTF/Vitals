import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '30d')?.click() })
await page.waitForTimeout(2500)
await page.click('[data-card="power"]')
await page.waitForTimeout(2500)
const info = await page.evaluate(() => {
  const exp = document.querySelector('.expanded, [class*=expanded], .modal, [role=dialog]') || document.body
  const paths = [...exp.querySelectorAll('svg path')].map(p => (p.getAttribute('d') || '')).filter(d => d.length > 20)
  return { n: paths.length, d0: paths[0]?.slice(0, 100), cls: exp.className }
})
console.log(JSON.stringify(info))
await page.screenshot({ path: '/tmp/expanded30d.png' })
await browser.close()
