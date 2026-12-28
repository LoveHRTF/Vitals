import { chromium } from 'playwright'
for (let iter = 0; iter < 6; iter++) {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  let crashed = false
  page.on('crash', () => { crashed = true })
  try {
    await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.card', { timeout: 10000 })
    await page.waitForTimeout(3000)
    // suite 前奏：allInnerTexts + sparkline getAttribute
    await page.locator('.card-value').allInnerTexts()
    const s0 = await page.locator('.spark path').first().getAttribute('d').catch(() => null)
    await page.waitForTimeout(3500)
    const s1 = await page.locator('.spark path').first().getAttribute('d').catch(() => null)
    // 开 modal
    await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
    await page.waitForTimeout(2500)
    const n = await page.evaluate(() => document.querySelectorAll('.modal canvas').length)
    console.log(`iter ${iter}: canvases=${n} crashed=${crashed} spark=${s0 !== s1}`)
  } catch (e) {
    console.log(`iter ${iter}: EXCEPTION ${String(e).slice(0, 100)} crashed=${crashed}`)
  }
  await browser.close().catch(()=>{})
}
