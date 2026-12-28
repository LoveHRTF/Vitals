import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(2500)
const state = async (tag) => {
  const s = await page.evaluate(() => ({
    backdrop: document.querySelectorAll('.modal-backdrop').length,
    modal: document.querySelectorAll('.modal').length,
    canvases: document.querySelectorAll('.modal canvas').length,
    active: Array.from(document.querySelectorAll('.time-presets button.active')).map(x => x.textContent.trim()),
    badge: document.querySelector('.live-badge')?.className,
  }))
  console.log(tag, JSON.stringify(s))
}
await state('initial:')
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
await page.waitForTimeout(2000)
await state('modal open:')
// 关 modal
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(1000)
await state('after backdrop click:')
// Live 点击
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === 'Live'); b?.click() })
await page.waitForTimeout(1500)
await state('after Live:')
await browser.close()
