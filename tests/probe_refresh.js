import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
// read store state directly
const st = () => page.evaluate(() => {
  const s = window.__ZUSTAND__ || null
  // zustand store isn't on window; read via the power card + a frames probe
  return {
    power: document.querySelector('[data-card="power"] .card-value')?.textContent,
    cpu: document.querySelector('[data-card="cpu"] .card-value')?.textContent,
    mem: document.querySelector('[data-card="mem"] .card-value')?.textContent,
    liveBadge: document.querySelector('.live-badge')?.textContent,
  }
})
for (let i = 0; i < 6; i++) {
  console.log(i*1000+'ms', JSON.stringify(await st()))
  await page.waitForTimeout(1000)
}
await browser.close()
