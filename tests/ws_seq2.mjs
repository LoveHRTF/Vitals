import { chromium } from 'playwright'
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read','clipboard-write'] })
const page = await ctx.newPage()
await page.addInitScript(() => {
  const OrigWS = window.WebSocket
  window.__wslog = []
  const Wrapped = function(...args) {
    const ws = new OrigWS(...args)
    const tag = String(args[0]).slice(-25)
    window.__wslog.push(`ctor ${tag} t=${Math.round(performance.now()/1000)}`)
    ws.addEventListener('open', () => window.__wslog.push(`open ${tag} t=${Math.round(performance.now()/1000)}`))
    ws.addEventListener('close', e => window.__wslog.push(`close ${tag} code=${e.code} t=${Math.round(performance.now()/1000)}`))
    ws.addEventListener('error', () => window.__wslog.push(`error ${tag} t=${Math.round(performance.now()/1000)}`))
    return ws
  }
  Wrapped.prototype = OrigWS.prototype
  Object.setPrototypeOf(Wrapped, OrigWS)
  window.WebSocket = Wrapped
})
page.on('dialog', async d => { await d.accept('probe注释') })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
await page.waitForTimeout(3000)
const badge = async (step) => {
  const b = await page.evaluate(() => document.querySelector('.live-badge')?.className)
  const ws = await page.evaluate(() => window.__wslog.join(' | '))
  console.log(`${step}: badge="${b}"\n   ws=[${ws}]`)
}
// 复刻 suite 序列
await page.keyboard.down('Meta')
const cb0 = await page.locator('canvas').first().boundingBox().catch(()=>null)
console.log('no modal yet, canvas box:', !!cb0)
await page.keyboard.up('Meta')
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
await page.waitForTimeout(2500)
const cb = await page.locator('canvas').first().boundingBox()
await page.keyboard.down('Meta')
await page.mouse.click(cb.x + cb.width/2, cb.y + cb.height/2)
await page.keyboard.up('Meta')
await page.waitForTimeout(2000)
await badge('after cmd+click')
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(800)
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === '24h'); b?.click() })
await page.waitForTimeout(2500)
await page.evaluate(() => document.querySelector('[data-card="cpu"]').click())
await page.waitForTimeout(2500)
const cb2 = await page.locator('canvas').first().boundingBox()
await page.mouse.move(cb2.x + cb2.width*0.3, cb2.y + cb2.height*0.5)
await page.mouse.down()
await page.mouse.move(cb2.x + cb2.width*0.6, cb2.y + cb2.height*0.5, { steps: 6 })
await page.mouse.up()
await page.waitForTimeout(1800)
await badge('after zoom')
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(500)
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === 'Live'); b?.click() })
await page.waitForTimeout(1500)
await badge('after Live')
await page.waitForTimeout(3000)
await badge('after Live +3s')
await browser.close()
