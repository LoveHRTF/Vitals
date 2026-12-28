import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(2500)
let opened = false
for (let k = 0; k < 4 && !opened; k++) {
  await page.evaluate(() => document.querySelector('[data-card="cpu"]')?.click())
  await page.waitForTimeout(2000)
  opened = await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length > 0)
  console.log('open attempt', k, '→', opened)
}
const cb = await page.locator('canvas').first().boundingBox({ timeout: 8000 })
// zoom 拖拽
await page.mouse.move(cb.x + cb.width*0.3, cb.y + cb.height*0.5)
await page.mouse.down()
await page.mouse.move(cb.x + cb.width*0.6, cb.y + cb.height*0.5, { steps: 6 })
await page.mouse.up()
await page.waitForTimeout(1500)
console.log('after zoom:', await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length))
// backdrop 关闭
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(800)
console.log('after backdrop click:', await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length))
// 若还开着，试 ESC / ✕ 按钮
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(800)
console.log('after 2nd backdrop click:', await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length))
const closeBtn = await page.evaluate(() => { const b = document.querySelector('.close-row .icon-btn'); if (b) { b.click(); return true } return false })
await page.waitForTimeout(800)
console.log('closeBtn clicked:', closeBtn, '→ modal:', await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length))
await browser.close()
