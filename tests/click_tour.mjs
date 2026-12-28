// 全量点击巡游：找白屏复现路径
import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
let crash = null
page.on('crash', () => { crash = 'renderer crash' })
page.on('pageerror', e => { if (!crash) crash = 'pageerror: ' + String(e).slice(0, 200) })
page.on('dialog', async d => { await d.accept('tour注释') })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card', { timeout: 10000 })

const alive = async (tag) => {
  const n = await page.evaluate(() => document.querySelectorAll('.card, .about-card, .hub-grid, .topbar').length).catch(() => -1)
  if (n <= 0 || crash) { console.log(`DEAD at ${tag}: cards=${n} ${crash || ''}`); return false }
  return true
}
const step = async (tag, fn) => {
  try { await fn() } catch (e) { console.log(`step err ${tag}: ${String(e).slice(0, 100)}`) }
  await page.waitForTimeout(600)
  if (!(await alive(tag))) process.exit(1)
}

for (let lap = 1; lap <= 2; lap++) {
  console.log(`--- lap ${lap} ---`)
  // 每张卡展开/关闭
  for (const id of ['cpu','mem','gpu','temp','power','ane','disk','net','battery','fan']) {
    await step(`open ${id}`, () => page.evaluate((cid) => document.querySelector(`[data-card="${cid}"]`)?.click(), id))
    await page.waitForTimeout(1200)
    if (!(await alive(`modal ${id}`))) process.exit(1)
    await step(`close ${id}`, () => page.evaluate(() => document.querySelector('.modal-backdrop')?.click()))
  }
  // 预设全遍历
  for (const p of ['5m','15m','1h','6h','24h','7d','30d','Live']) {
    await step(`preset ${p}`, () => page.evaluate((pp) => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === pp); b?.click() }, p))
    await page.waitForTimeout(900)
  }
  // 24h 下展开 cpu + 热力图切 7d + zoom + 注释
  await step('preset 24h', () => page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === '24h'); b?.click() }))
  await page.waitForTimeout(1500)
  await step('open cpu', () => page.evaluate(() => document.querySelector('[data-card="cpu"]')?.click()))
  await page.waitForTimeout(1500)
  await step('heatmap 7d toggle', () => page.evaluate(() => { const b = Array.from(document.querySelectorAll('.modal button')).find(x => x.textContent.includes('7d')); b?.click() }))
  await page.waitForTimeout(1500)
  const cb = await page.locator('canvas').first().boundingBox().catch(() => null)
  if (cb) {
    await step('zoom drag', async () => {
      await page.mouse.move(cb.x + cb.width*0.2, cb.y + cb.height*0.5)
      await page.mouse.down()
      await page.mouse.move(cb.x + cb.width*0.5, cb.y + cb.height*0.5, { steps: 5 })
      await page.mouse.up()
    })
    await step('dblclick reset', () => page.mouse.dblclick(cb.x + cb.width/2, cb.y + cb.height/2))
    await step('cmd+click anno', async () => {
      await page.keyboard.down('Meta')
      await page.mouse.click(cb.x + cb.width*0.4, cb.y + cb.height*0.5)
      await page.keyboard.up('Meta')
    })
  }
  // mem 展开（timeline）+ battery 展开（timeline）
  await step('close', () => page.evaluate(() => document.querySelector('.modal-backdrop')?.click()))
  await step('open mem', () => page.evaluate(() => document.querySelector('[data-card="mem"]')?.click()))
  await page.waitForTimeout(1500)
  await step('close mem', () => page.evaluate(() => document.querySelector('.modal-backdrop')?.click()))
  await step('open battery', () => page.evaluate(() => document.querySelector('[data-card="battery"]')?.click()))
  await page.waitForTimeout(1500)
  await step('close battery', () => page.evaluate(() => document.querySelector('.modal-backdrop')?.click()))
  // About 全操作
  await step('about', () => page.evaluate(() => document.querySelector('button[title="About"]')?.click()))
  await page.waitForTimeout(1500)
  await step('lan toggle', () => page.evaluate(() => { const t = Array.from(document.querySelectorAll('button,input[type=checkbox]')).find(x => (x.textContent||'').includes('局域网') || x.getAttribute('aria-label')?.includes('lan')); t?.click() }))
  await page.waitForTimeout(1500)
  await step('autostart toggle', () => page.evaluate(() => { const t = Array.from(document.querySelectorAll('button')).find(x => (x.textContent||'').includes('自启')); t?.click() }))
  await page.waitForTimeout(1500)
  await step('copy', () => page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent||'').includes('复制')); b?.click() }))
  await step('back monitor', () => page.evaluate(() => document.querySelector('button[title="About"]')?.click()))
  // Hub
  await step('hub', () => page.evaluate(() => { const b = document.querySelector('button[title*="总览"], button[title*="Mac"]'); b?.click() }))
  await page.waitForTimeout(2500)
  await step('hub back', () => page.evaluate(() => { const b = document.querySelector('button[title*="总览"], button[title*="Mac"]'); b?.click() }))
  await page.waitForTimeout(1000)
}
console.log('TOUR COMPLETE, no death. els=', await page.evaluate(() => document.querySelectorAll('.card, .about-card, .topbar').length))
await browser.close()
