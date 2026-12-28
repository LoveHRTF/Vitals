import { chromium } from 'playwright'
for (let iter = 0; iter < 8; iter++) {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  let crashed = false
  page.on('crash', () => { crashed = true })
  try {
    await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.card')
    await page.waitForTimeout(2000)
    await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
    await page.waitForTimeout(2500)
    const n = await page.evaluate(() => document.querySelectorAll('.modal canvas').length)
    console.log(`iter ${iter}: canvases=${n} crashed=${crashed}`)
  } catch (e) {
    console.log(`iter ${iter}: EXCEPTION ${String(e).slice(0, 80)} crashed=${crashed}`)
  }
  await browser.close().catch(()=>{})
}
