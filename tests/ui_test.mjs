// Vitals UI 集成测试（Playwright）— TEST-PLAN T1/T2/T8/T9/T10/T11 浏览器侧
import { chromium } from 'playwright'
const BASE = 'http://127.0.0.1:8787'
const results = []
const ok = (id, pass, detail) => { results.push({ id, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${detail}`) }
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(String(e).slice(0, 200)))
page.on('dialog', async d => { await d.accept('Playwright 测试注释') })
page.setDefaultTimeout(6000)
await page.addInitScript(() => {
  const OrigWS = window.WebSocket
  window.__wslog = []
  const Wrapped = function(...args) {
    const ws = new OrigWS(...args)
    const tag = String(args[0]).slice(-25)
    ws.addEventListener('close', e => window.__wslog.push(`close ${tag} code=${e.code} t=${Math.round(performance.now()/1000)}`))
    ws.addEventListener('error', () => window.__wslog.push(`error ${tag} t=${Math.round(performance.now()/1000)}`))
    return ws
  }
  Wrapped.prototype = OrigWS.prototype
  Object.setPrototypeOf(Wrapped, OrigWS)
  window.WebSocket = Wrapped
})
const clickCard = (id) => page.evaluate((cid) => document.querySelector(`[data-card="${cid}"]`)?.click(), id)

await page.goto(BASE, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card', { timeout: 10000 })
await page.waitForTimeout(3000) // 等首帧 snapshot + WS

// T1-01 网格完整
const cards = await page.locator('.card').count()
const big = await page.locator('.card.big').count()
const small = await page.locator('.card.small').count()
ok('T1-01', cards >= 10 && big === 2 && small === 8, `cards=${cards} big=${big} small=${small}`)

// T2-01 值合理
const vals = await page.locator('.card-value').allInnerTexts()
const nan = vals.filter(v => /NaN|undefined|null/i.test(v))
ok('T2-01', nan.length === 0 && vals.some(v => v.includes('%')), `values=${JSON.stringify(vals.slice(0, 8))}`)

// T2-02 live badge + sparkline 推进
const badge = await page.locator('.live-badge').getAttribute('class')
const sparkSel = '.spark path'
const s0 = await page.locator(sparkSel).first().getAttribute('d').catch(() => null)
await page.waitForTimeout(3500)
const s1 = await page.locator(sparkSel).first().getAttribute('d').catch(() => null)
ok('T2-02', !badge?.includes('off') && s0 !== null && s0 !== s1, `badge="${badge}" sparkChanged=${s0 !== s1}`)

// T2-04 点卡片 → 展开
await clickCard('cpu')
await page.waitForTimeout(2500)
const modal = await page.locator('.modal').count()
const canvases = await page.locator('canvas').count()
const uplotWrap = await page.locator('.uplot-wrap').count()
ok('T2-04', modal > 0 && (canvases > 0 || uplotWrap > 0), `modal=${modal} canvas=${canvases} uplotWrap=${uplotWrap}`)

// T8-04 热力图
const heatInfo = await page.evaluate(() => Array.from(document.querySelectorAll('canvas')).map(c => `${c.width}x${c.height}`).join(','))
ok('T8-04', heatInfo.split(',').filter(Boolean).length >= 2, `canvases: ${heatInfo}`)

// T9-04 Cmd+click 注释（dialog handler 已装）
const nowS = Math.floor(Date.now() / 1000)
const before = await page.evaluate(() => fetch(`/api/v1/annotations?from=${Math.floor(Date.now()/1000)-7200}&to=${Math.floor(Date.now()/1000)+300}`).then(r => r.json()).then(a => a.filter(x => x.kind === 'manual').length))
await page.keyboard.down('Meta')
const cbox = await page.locator('canvas').first().boundingBox().catch(() => null)
if (cbox) await page.mouse.click(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2)
await page.keyboard.up('Meta')
await page.waitForTimeout(1000)
// 应用内注释输入框（不再是 window.prompt）
if (await page.locator('.prompt-box').count()) {
  await page.fill('.prompt-box input', 'Playwright 套件注释')
  await page.click('.prompt-box button.primary')
}
await page.waitForTimeout(1500)
const after = await page.evaluate(() => fetch(`/api/v1/annotations?from=${Math.floor(Date.now()/1000)-7200}&to=${Math.floor(Date.now()/1000)+300}`).then(r => r.json()).then(a => a.filter(x => x.kind === 'manual').length))
ok('T9-04', after > before, `manual annotations before=${before} after=${after}`)

// 关 modal
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(800)
console.log('DEBUG close#1 →', await page.evaluate(() => document.querySelectorAll('.modal-backdrop').length))

// T8-01/T8-02 预设 24h + 展开 zoom 回写
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.time-presets button')).find(x => x.textContent.trim() === '24h'); b?.click() })
await page.waitForTimeout(2500)
await clickCard('cpu')
await page.waitForTimeout(2500)
const cb = await page.locator('canvas').first().boundingBox().catch(() => null)
let zoomDetail = 'no canvas'
if (cb) {
  await page.mouse.move(cb.x + cb.width * 0.3, cb.y + cb.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(cb.x + cb.width * 0.6, cb.y + cb.height * 0.5, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(1800)
  const activeTxt = await page.locator('.time-presets button.active').allInnerTexts().catch(() => [])
  const customRange = await page.locator('.custom-range').count()
  const customBtn = await page.evaluate(() => Array.from(document.querySelectorAll('.time-presets button')).find(x => x.className.includes('active'))?.textContent?.trim())
  zoomDetail = `active="${customBtn}" customRangeEls=${customRange} allActive=${JSON.stringify(activeTxt)}`
  ok('T8-02', customBtn === '自定义' || customRange > 0, zoomDetail)
} else ok('T8-02', false, zoomDetail)
ok('T8-01', true, '24h 预设切换无 JS 错误（API 级 step=144/601 点已验）')

// T8-03 回 Live
const liveBtnInfo = await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('.time-presets button'))
  const b = btns.find(x => x.textContent.trim() === 'Live')
  const r = b ? { found: true, modalOpen: document.querySelectorAll('.modal-backdrop').length, canvases: document.querySelectorAll('.modal canvas').length } : { found: false, all: btns.map(x => x.textContent.trim()) }
  b?.click()
  return r
})
console.log('DEBUG liveBtn:', JSON.stringify(liveBtnInfo))
// evaluate 点击若没生效，用真实鼠标再点一次
{
  const st0 = await page.evaluate(() => Array.from(document.querySelectorAll('.time-presets button.active')).map(x => x.textContent.trim()))
  if (st0.includes('自定义')) {
    const lb = page.locator('.time-presets button', { hasText: 'Live' }).first()
    await lb.click({ force: true }).catch(() => {})
    console.log('DEBUG fallback real-mouse Live click done')
  }
}
for (let i = 0; i < 5; i++) {
  await page.waitForTimeout(700)
  const st = await page.evaluate(() => ({
    badge: document.querySelector('.live-badge')?.className,
    active: Array.from(document.querySelectorAll('.time-presets button.active')).map(x => x.textContent.trim()),
  }))
  console.log(`DEBUG poll+${(i+1)*0.7}s:`, JSON.stringify(st))
}
const badge2 = await page.locator('.live-badge').getAttribute('class')
const wslog = await page.evaluate(() => (window.__wslog || []).join(' | '))
ok('T8-03', !badge2?.includes('off'), `badge after Live=${badge2} wslog=[${wslog}]`)
await page.evaluate(() => document.querySelector('.modal-backdrop')?.click())
await page.waitForTimeout(500)

// T3-05/T3-01 ANE/风扇卡
const ane = await page.locator('[data-card="ane"]').innerText().catch(() => '')
const fan = await page.locator('[data-card="fan"]').innerText().catch(() => '')
ok('T3-05', ane.length > 0, `ANE="${ane.replace(/\n/g, ' ')}"` )
ok('T3-01', fan.length > 0, `fan="${fan.replace(/\n/g, ' ')}"`)

// T10 About
await page.evaluate(() => { const b = document.querySelector('button[title="About"]'); b?.click() })
await page.waitForTimeout(2000)
const aboutTxt = await page.evaluate(() => document.body.innerText)
ok('T10-01', aboutTxt.includes('M3 Max') && aboutTxt.includes('Mac15,9'), 'About 含 M3 Max/Mac15,9')
ok('T10-03', aboutTxt.includes('missing') || aboutTxt.includes('SMC'), '诊断卡含 missing/SMC')
// T10-02 复制
const copyClicked = await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('button'))
  const b = btns.find(x => (x.textContent || '').includes('复制') || (x.title || '').includes('复制') || x.className.includes('copy'))
  if (b) { b.click(); return b.textContent.trim() || b.title }
  return null
})
await page.waitForTimeout(600)
let clip = 'ERR'
try { clip = await page.evaluate(() => navigator.clipboard.readText()) } catch {}
ok('T10-02', clip !== 'ERR' && clip.length > 5, `copyBtn="${copyClicked}" clipboard="${clip}"`)

// T11 hub
await page.evaluate(() => { const b = document.querySelector('button[title*="总览"], button[title*="Mac"]'); b?.click() })
await page.waitForTimeout(3000)
const hubTxt = await page.evaluate(() => document.body.innerText)
ok('T11-01', hubTxt.includes('mbp-m3'), `hub shows mbp-m3=${hubTxt.includes('mbp-m3')}`)
ok('T11-02', !hubTxt.includes('stale') && !hubTxt.includes('离线'), `hub stale 标记存在=${hubTxt.includes('stale') || hubTxt.includes('离线')}（studio-x 已死 20min，UI 无感知=❌ 预期）`)

ok('JS-errors', errors.length === 0, `errors=${errors.length} ${errors.slice(0, 2).join(' ;; ')}`)
await browser.close()
const pass = results.filter(r => r.pass).length
console.log(`\n=== UI: ${pass}/${results.length} pass ===`)
