import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
const page = await ctx.newPage()
// 监控 WS 生命周期
await page.addInitScript(() => {
  const OrigWS = window.WebSocket
  window.__wslog = []
  window.WebSocket = function(...args) {
    const ws = new OrigWS(...args)
    const tag = String(args[0]).slice(-30)
    window.__wslog.push(`open ${tag}`)
    ws.addEventListener('close', e => window.__wslog.push(`close ${tag} code=${e.code}`))
    ws.addEventListener('error', () => window.__wslog.push(`error ${tag}`))
    return ws
  }
  window.WebSocket.prototype = OrigWS.prototype
  Object.setPrototypeOf(window.WebSocket, OrigWS)
})
page.on('console', m => { const t=m.text(); if(t.startsWith('WSLOG')) console.log(t) })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(3000)
const badge = async (step) => {
  const b = await page.evaluate(() => document.querySelector('.live-badge')?.className)
  const ws = await page.evaluate(() => window.__wslog.slice(-4).join(' | '))
  console.log(`${step}: badge="${b}" ws=[${ws}]`)
}
await badge('t+3s')
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === '24h'); b?.click() })
await page.waitForTimeout(2500); await badge('after 24h')
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
await page.waitForTimeout(2500); await badge('after modal')
const cb = await page.locator('canvas').first().boundingBox()
await page.mouse.move(cb.x + cb.width*0.3, cb.y + cb.height*0.5)
await page.mouse.down()
await page.mouse.move(cb.x + cb.width*0.6, cb.y + cb.height*0.5, { steps: 6 })
await page.mouse.up()
await page.waitForTimeout(1800); await badge('after zoom')
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(800); await badge('after close')
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === 'Live'); b?.click() })
await page.waitForTimeout(1500); await badge('after Live')
await browser.close()
