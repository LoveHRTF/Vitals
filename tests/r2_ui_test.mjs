// R2 UI 集成测试：13 卡渲染 + 分解条 + 热力行 + 卡片隐藏/恢复 + 阈值持久化 +
// 事件页 + 进程/SSD 展开表 + 导出按钮 + live 刷新 + per-iface/风扇/电池副行。
import { chromium } from 'playwright'

const BASE = 'http://127.0.0.1:8787'
let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name} ${extra}`) }
}

const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1440, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

await page.goto(BASE, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
// 确定性起点：重置卡序/隐藏/大小档位（用户实机 config 可能有自定义值，如 cpu=特大）
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card_order: [], hidden_cards: [], card_sizes: {}, toolbar_time_controls: true }) }))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

console.log('== T-R2-01 卡片渲染（逐盘卡）==')
const cards = await page.evaluate(() => [...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card))
const expected = ['cpu', 'mem', 'gpu', 'temp', 'power', 'fan', 'disk-disk0', 'net', 'battery', 'proc']
for (const id of expected) ok(`card ${id}`, cards.includes(id), `got: ${cards.join(',')}`)
ok('no legacy disk/ssd/capacity cards', !cards.includes('disk') && !cards.includes('ssd') && !cards.includes('capacity'), cards.join(','))
ok('ANE card removed', !cards.includes('ane'), cards.join(','))
ok('GPU is big card', await page.evaluate(() => document.querySelector('[data-card="gpu"]')?.classList.contains('big')))
ok('power sits next to GPU', cards.indexOf('power') === cards.indexOf('gpu') + 1, cards.join(','))
ok('temp next to power', cards.indexOf('temp') === cards.indexOf('power') + 1, cards.join(','))
ok('CPU big', await page.evaluate(() => document.querySelector('[data-card="cpu"]')?.classList.contains('big')))
const bigWidths = await page.evaluate(() => {
  const w = (id) => document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect().width ?? 0
  return { cpu: w('cpu'), mem: w('mem'), gpu: w('gpu') }
})
ok('GPU same width as CPU', Math.abs(bigWidths.gpu - bigWidths.cpu) < 2, JSON.stringify(bigWidths))
ok('big cards keep half-width (not squeezed to thirds)', bigWidths.cpu > 500, JSON.stringify(bigWidths))
const rowTops = await page.evaluate(() => {
  const t = (id) => document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect().top ?? -1
  return { gpu: t('gpu'), power: t('power'), temp: t('temp') }
})
ok('power+temp on GPU row (right of it)', Math.abs(rowTops.gpu - rowTops.power) < 2 && Math.abs(rowTops.gpu - rowTops.temp) < 2, JSON.stringify(rowTops))

console.log('== T-R2-02 CPU 副行（load/频率/进程数）==')
const cpuSub = await page.evaluate(() => document.querySelector('[data-card="cpu"] .card-sub')?.textContent ?? '')
ok('load', /load\s*\d/.test(cpuSub), cpuSub)
ok('freq', /P \d+\.\d+ GHz \/ E/.test(cpuSub), cpuSub)
ok('proc count', /\d+ 进程/.test(cpuSub), cpuSub)

console.log('== T-R2-03 内存分解条 ==')
ok('mem-bar', await page.evaluate(() => !!document.querySelector('[data-card="mem"] .mem-bar')))
const segs = await page.evaluate(() => document.querySelectorAll('[data-card="mem"] .mem-bar > span').length)
ok('mem-bar segments ≥3', segs >= 3, `got ${segs}`)

console.log('== T-R2-04 常驻逐核热力行（补19 移除：底部莫名长条）==')
ok('core strip removed', await page.evaluate(() => !document.querySelector('.core-strip')))

console.log('== T-R2-05 live 每秒刷新 + 顶栏时间控件 ==')
// 确定性起点：重置 toolbar 控件为开（默认态）
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toolbar_time_controls: true, card_order: [], hidden_cards: [], card_sizes: {} }) }))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
// 顶栏默认带时间控件（用户反馈 2026-12-29：没让默认关）+ 图标
ok('topbar time controls visible by default', await page.evaluate(() => !!document.querySelector('.time-presets')))
ok('topbar icons present', await page.evaluate(() => [...document.querySelectorAll('.icon-btn')].length >= 3))
// 设置里可关再开
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
ok('tray readout toggle in About', await page.evaluate(() => [...document.querySelectorAll('.switch-row')].some((r) => r.textContent.includes('菜单栏托盘读数'))))
const toggleTime = () => page.evaluate(() => {
  const rows = [...document.querySelectorAll('.switch-row')]
  const row = rows.find((r) => r.textContent.includes('顶栏时间控件'))
  row?.querySelector('.toggle')?.click()
})
await toggleTime() // 关
await page.waitForTimeout(800)
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(600)
ok('time controls hide after disable', await page.evaluate(() => !document.querySelector('.time-presets')))
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
await toggleTime() // 再开
await page.waitForTimeout(800)
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(600)
ok('time controls reappear after enable', await page.evaluate(() => !!document.querySelector('.time-presets')))
const v1 = await page.evaluate(() => document.querySelector('[data-card="cpu"] .card-value')?.textContent)
await page.waitForTimeout(2500)
const v2 = await page.evaluate(() => document.querySelector('[data-card="cpu"] .card-value')?.textContent)
ok('cpu value reflows', v1 !== undefined && v2 !== undefined, `${v1} vs ${v2}`)
// 帧时钟在跳
const clock1 = await page.evaluate(() => document.querySelector('.live-badge')?.textContent ?? '')
await page.waitForTimeout(1500)
const clock2 = await page.evaluate(() => document.querySelector('.live-badge')?.textContent ?? '')
ok('live clock ticks', clock1 !== clock2, `${clock1} vs ${clock2}`)

console.log('== T-R2-06 网络副行（精简）+ 展开逐接口表 ==')
const netSub = await page.evaluate(() => document.querySelector('[data-card="net"] .card-sub')?.textContent ?? '')
ok('tx row', /↑ 发送/.test(netSub), netSub)
ok('wifi row', /Wi-Fi/.test(netSub), netSub)
ok('tcp row', /TCP \d+/.test(netSub), netSub)
// 用户反馈：macOS 枚举 en0-en6 共 7 接口，副行不再全列（<2 个活跃接口时不显示分解）
ok('no iface spam in sub', (netSub.match(/en\d/g) || []).length <= 3, netSub)
await page.click('[data-card="net"]')
await page.waitForTimeout(800)
ok('net expanded: per-iface table', await page.evaluate(() => document.body.textContent.includes('逐接口')))
const ifaceRows = await page.evaluate(() => document.querySelectorAll('.proc-table tbody tr').length)
ok('net expanded: iface rows >= 1', ifaceRows >= 1, `got ${ifaceRows}`)
await page.evaluate(() => { const b = document.querySelector('.modal-backdrop'); if (b) b.click() })
await page.waitForTimeout(400)

console.log('== T-R2-07 风扇全量 + 电池健康副行 ==')
const fanSub = await page.evaluate(() => document.querySelector('[data-card="fan"] .card-sub')?.textContent ?? '')
ok('fan list or 静音', /静音|rpm|停转/.test(fanSub), fanSub)
const battSub = await page.evaluate(() => document.querySelector('[data-card="battery"] .card-sub')?.textContent ?? '')
ok('battery health', /健康 \d+%|无电池/.test(battSub), battSub)

console.log('== T-R2-08 逐盘卡（信息集中）+ 展开表 ==')
const diskTitle = await page.evaluate(() => document.querySelector('[data-card="disk-disk0"] .card-title')?.textContent ?? '')
ok('disk card title = volume name', diskTitle === 'Macintosh HD', diskTitle)
const diskSub0 = await page.evaluate(() => document.querySelector('[data-card="disk-disk0"] .card-sub')?.textContent ?? '')
ok('disk card sub starts with bsd', diskSub0.startsWith('disk0'), diskSub0)
const diskSub = diskSub0
ok('disk card has model+health+temp+TB', /APPLE SSD/.test(diskSub) && /健康/.test(diskSub) && /°C/.test(diskSub) && /TB/.test(diskSub), diskSub)
ok('disk card has capacity', /GB|TB/.test(diskSub), diskSub)
await page.click('[data-card="disk-disk0"]')
await page.waitForTimeout(800)
ok('disk expanded: SMART table', await page.evaluate(() => !!document.querySelector('.proc-table') && document.querySelector('.proc-table').textContent.includes('disk0')))
ok('disk expanded: IO chart', await page.evaluate(() => !!document.querySelector('.uplot-wrap canvas')))
ok('disk expanded: capacity section', await page.evaluate(() => document.body.textContent.includes('容量（disk0）')))
await page.evaluate(() => { const b = document.querySelector('.modal-backdrop'); if (b) b.click() })
await page.waitForTimeout(400)

console.log('== T-R2-09 进程展开表 ==')
await page.click('[data-card="proc"]')
await page.waitForTimeout(800)
const procRows = await page.evaluate(() => document.querySelectorAll('.proc-table tbody tr').length)
ok('proc table rows > 0', procRows > 0, `got ${procRows}`)
// 导出按钮
ok('export buttons', await page.evaluate(() => [...document.querySelectorAll('a.chip')].some((a) => a.textContent.includes('CSV'))))
await page.evaluate(() => { const b = document.querySelector('.modal-backdrop'); if (b) b.click() })
await page.waitForTimeout(400)

console.log('== T-R2-10 卡片隐藏/恢复 ==')
await page.hover('[data-card="temp"]')
await page.waitForTimeout(200)
await page.click('[data-card="temp"] .card-menu-btn')
await page.waitForTimeout(200)
await page.evaluate(() => { [...document.querySelectorAll('.card-menu-pop button')].find((b) => b.textContent.includes('隐藏'))?.click() })
await page.waitForTimeout(800)
const cardsAfterHide = await page.evaluate(() => [...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card))
ok('temp hidden', !cardsAfterHide.includes('temp'), cardsAfterHide.join(','))
ok('restore hint', await page.evaluate(() => !!document.body.textContent.match(/\d+ 张卡已隐藏/)))
await page.evaluate(() => { [...document.querySelectorAll('.link-btn')].find((b) => b.textContent.includes('全部恢复'))?.click() })
await page.waitForTimeout(800)
const cardsRestored = await page.evaluate(() => [...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card))
ok('temp restored', cardsRestored.includes('temp'), cardsRestored.join(','))

console.log('== T-R2-11 阈值编辑持久化（About）==')
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
ok('threshold inputs', await page.evaluate(() => document.body.textContent.includes('CPU 温度阈值')))
const thInput = page.locator('input[type="number"]').first()
await thInput.fill('88')
await thInput.blur()
await page.waitForTimeout(800)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
const thAfter = await page.evaluate(() => {
  const inputs = [...document.querySelectorAll('input[type="number"]')]
  return inputs.map((i) => i.value)
})
ok('temp threshold persisted = 88', thAfter.includes('88'), JSON.stringify(thAfter))
// 恢复 95
const thInput2 = page.locator('input[type="number"]').first()
await thInput2.fill('95')
await thInput2.blur()
await page.waitForTimeout(600)

console.log('== T-R2-12 通知渠道 + 静默 ==')
ok('notify inputs', await page.evaluate(() => document.body.textContent.includes('Webhook') && document.body.textContent.includes('Bark') && document.body.textContent.includes('ntfy')))
ok('silence button', await page.evaluate(() => !!([...document.querySelectorAll('button')].find((b) => b.textContent.includes('静默')))))

console.log('== T-R2-13 事件页 ==')
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === '事件列表')?.click() })
await page.waitForTimeout(1000)
ok('events view', await page.evaluate(() => document.body.textContent.includes('事件（')))
ok('event filters', await page.evaluate(() => [...document.querySelectorAll('.chip')].some((c) => c.textContent === '告警')))
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === '事件列表')?.click() })
await page.waitForTimeout(400)

console.log('== T-R2-14 自定义序列卡 ==')
// 确定性起点：清空 custom_series + 重载（store config 与服务端同步）
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ custom_series: [] }) }))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
await page.evaluate(() => { [...document.querySelectorAll('.chip')].find((c) => c.textContent === 'cpu.load1')?.click() })
await page.waitForTimeout(800)
// 回 monitor（About 图标 toggle：about → monitor）
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(1000)
const hasCustom = await page.evaluate(() => [...document.querySelectorAll('[data-card]')].some((c) => c.dataset.card === 'custom-cpu.load1'))
ok('custom card rendered', hasCustom)
// 清理
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(600)
await page.evaluate(() => { [...document.querySelectorAll('.chip')].find((c) => c.textContent === 'cpu.load1')?.click() })
await page.waitForTimeout(400)

console.log('== T-R2-16 拖拽排序 + sparkline 纵坐标 + 警告删除 ==')
// T14 结束停在 About 视图 → 先回 monitor
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
// 纵坐标：有数据的卡 sparkline 带 max/min 标签
ok('spark y-axis present', await page.evaluate(() => document.querySelectorAll('.spark-yaxis').length >= 8))
ok('yaxis max/min labels', await page.evaluate(() => {
  const el = document.querySelector('[data-card="cpu"] .spark-yaxis')
  return !!el && el.children.length === 2 && el.children[0].textContent.length > 0
}))
// 警告删除
const bodyText = await page.evaluate(() => document.body.textContent)
ok('no sudo nag', !bodyText.includes('需 powermetrics'), '')
ok('no ssid nag', !bodyText.includes('未授权SSID'), '')
ok('no desktop nag', !bodyText.includes('台式机'), '')
// 菜单只剩隐藏（上移/下移已删）
ok('menu hide-only', await page.evaluate(async () => {
  document.querySelector('[data-card="temp"] .card-menu-btn')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 250))
  const txt = document.querySelector('.card-menu-pop')?.textContent ?? ''
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  return txt.includes('隐藏') && !txt.includes('上移') && !txt.includes('下移')
}))
// 拖拽（手动指针序列，验补12 动画）：proc 卡拖到 temp 卡上 → proc 插到 temp 位置
const procBox = await page.locator('[data-card="proc"]').boundingBox()
const tempBox = await page.locator('[data-card="temp"]').boundingBox()
await page.mouse.move(procBox.x + procBox.width / 2, procBox.y + 16)
await page.mouse.down()
await page.mouse.move(procBox.x + procBox.width / 2 + 50, procBox.y + 16, { steps: 5 })
await page.waitForTimeout(150)
const midDrag = await page.evaluate(() => {
  const it = document.querySelector('[data-card="proc"]')?.closest('.grid-item')
  return { dragging: it?.classList.contains('dragging') ?? false, transform: it?.style.transform ?? '' }
})
ok('drag float follows cursor', midDrag.dragging && midDrag.transform.includes('translate'), JSON.stringify(midDrag))
await page.mouse.move(tempBox.x + tempBox.width / 2, tempBox.y + tempBox.height / 2, { steps: 8 })
await page.waitForTimeout(150)
ok('drop target ring', await page.evaluate(() => document.querySelector('[data-card="temp"]')?.closest('.grid-item')?.classList.contains('drag-over') ?? false))
await page.mouse.up()
await page.waitForTimeout(700)
const orderAfter = await page.evaluate(() => [...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card))
ok('proc moved before temp', orderAfter.indexOf('proc') === orderAfter.indexOf('temp') - 1, orderAfter.join(','))
// FLIP：换位后卡片带 transform transition（平滑滑动而非瞬移）
ok('flip transition applied', await page.evaluate(() => {
  const it = document.querySelector('[data-card="proc"]')?.closest('.grid-item')
  return (it?.style.transition ?? '').includes('transform')
}))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const orderReload = await page.evaluate(() => [...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card))
ok('order persists after reload', orderReload.join(',') === orderAfter.join(','), orderReload.join(','))
// 恢复默认序（确定性）
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card_order: [] }) }))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)

console.log('== T-R2-17 卡片大小档位（右下角拖拽）==')
ok('resize handle present', await page.evaluate(() => !!document.querySelector('[data-card="temp"] .card-resize')))
ok('default tiers', await page.evaluate(() => {
  const cls = (id) => document.querySelector(`[data-card="${id}"]`)?.closest('.grid-item')?.className ?? ''
  return cls('cpu').includes('size-big') && cls('temp').includes('size-small')
}))
// 拖右下角 +150px → 特大档（2 列 × 2 行）
const tHandle = await page.locator('[data-card="temp"] .card-resize').boundingBox()
await page.mouse.move(tHandle.x + tHandle.width / 2, tHandle.y + tHandle.height / 2)
await page.mouse.down()
await page.mouse.move(tHandle.x + 150, tHandle.y + 150, { steps: 8 })
await page.waitForTimeout(150)
// 补15：拖动中卡片宽高 1:1 跟手（内联 px），不再只改 span
ok('resize live preview (card follows cursor)', await page.evaluate(() => {
  const c = document.querySelector('[data-card="temp"]')
  const h = parseFloat(c?.style.height ?? '0')
  return h > 210 && h < 420
}), await page.evaluate(() => document.querySelector('[data-card="temp"]')?.getAttribute('style')))
// 补16：占位指导——拖中虚线框（落档尺寸）+ 档位号角标
ok('resize guide placeholder visible', await page.evaluate(() => {
  const g = document.querySelector('.resize-guide')
  const t = document.querySelector('.resize-tip')
  return !!g && getComputedStyle(g).display !== 'none' && parseFloat(g.style.height || '0') > 0 && !!t && ['小', '大', '特大'].includes(t.textContent ?? '')
}), await page.evaluate(() => document.querySelector('.resize-tip')?.textContent))
await page.mouse.up()
await page.waitForTimeout(800)
ok('guide removed after drop', await page.evaluate(() => !document.querySelector('.resize-guide') && !document.querySelector('.resize-tip')))
ok('temp → tall tier', await page.evaluate(() => document.querySelector('[data-card="temp"]')?.closest('.grid-item')?.className.includes('size-tall')))
// 补15/16：定高——小卡与矮宽卡（大）同高，同档一致，不随内容变
ok('small height == big height', await page.evaluate(() => {
  const s = Math.round(document.querySelector('[data-card="power"]')?.getBoundingClientRect().height ?? 0)
  const b = Math.round(document.querySelector('[data-card="gpu"]')?.getBoundingClientRect().height ?? 0)
  return s === b && s > 0
}))
ok('fixed heights within tier', await page.evaluate(() => {
  const hs = ['power', 'fan', 'proc'].map((id) => Math.round(document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect().height ?? 0))
  return hs.every((h) => h === hs[0]) && hs[0] > 0
}), await page.evaluate(() => ['power', 'fan', 'proc'].map((id) => Math.round(document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect().height ?? 0)).join(',')))
ok('sub is single clipped line', await page.evaluate(() => [...document.querySelectorAll('.card-sub')].every((s) => getComputedStyle(s).whiteSpace === 'nowrap')))
// 松手后 FLIP 缩放动画：落档卡片带 transform transition
ok('flip scale transition after resize', await page.evaluate(() => {
  const it = document.querySelector('[data-card="temp"]')?.closest('.grid-item')
  return (it?.style.transition ?? '').includes('transform')
}))
const tallH = await page.evaluate(() => document.querySelector('[data-card="temp"]')?.getBoundingClientRect().height ?? 0)
const smallH = await page.evaluate(() => document.querySelector('[data-card="power"]')?.getBoundingClientRect().height ?? 0)
ok('tall ≈ 2× small height', tallH > smallH * 1.7, `${tallH} vs ${smallH}`)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
ok('size persists after reload', await page.evaluate(() => document.querySelector('[data-card="temp"]')?.closest('.grid-item')?.className.includes('size-tall')))
// 拖回左上 -220/-200 → 小档（tall 卡手柄可能在视口外，先滚进来）
await page.locator('[data-card="temp"] .card-resize').scrollIntoViewIfNeeded()
await page.waitForTimeout(200)
const h2 = await page.locator('[data-card="temp"] .card-resize').boundingBox()
await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2)
await page.mouse.down()
await page.mouse.move(h2.x - 220, h2.y - 200, { steps: 10 })
await page.mouse.up()
await page.waitForTimeout(800)
ok('temp → small again', await page.evaluate(() => document.querySelector('[data-card="temp"]')?.closest('.grid-item')?.className.includes('size-small')))
// 清理（确定性）
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card_sizes: {} }) }))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(1500)

console.log('== T-R2-18 日志保留天数设置（补15）==')
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(800)
ok('retention input present', await page.evaluate(() => [...document.querySelectorAll('.kv')].some((k) => k.textContent.includes('日志保留时长'))))
ok('retention default 7', await page.evaluate(() => fetch('/api/v1/config').then((r) => r.json()).then((c) => c.log_retention_days === 7)))
// 改成 3 天 → 持久化
await page.evaluate(() => {
  const row = [...document.querySelectorAll('.kv')].find((k) => k.textContent.includes('日志保留时长'))
  const input = row?.querySelector('input')
  if (!input) return
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, '3')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
})
await page.waitForTimeout(900)
ok('retention persisted = 3', await page.evaluate(() => fetch('/api/v1/config').then((r) => r.json()).then((c) => c.log_retention_days === 3)))
// 回 monitor + 恢复默认
await page.evaluate(() => { [...document.querySelectorAll('.icon-btn')].find((b) => b.title === 'About')?.click() })
await page.waitForTimeout(600)
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ log_retention_days: 7 }) }))

console.log('== T-R2-19 CPU 显示模式（补17/18：total/type 双图/core-type 双图/core-all 单图）==')
const cpuLinesIn = (scope) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} .spark-plot svg path`)].filter((p) => p.getAttribute('fill') === 'none').length, scope)
const cpuYAxis = () => page.evaluate(() => document.querySelector('[data-card="cpu"] .spark-yaxis')?.textContent ?? '')
const setMode = async (label) => {
  await page.hover('[data-card="cpu"]')
  // 菜单可能已开（上一步读文案时开着）——btn 是 toggle，只在关着时点
  const open = await page.evaluate(() => !!document.querySelector('.card-menu-pop'))
  if (!open) {
    await page.click('[data-card="cpu"] .card-menu-btn')
    await page.waitForTimeout(250)
  }
  await page.evaluate((lb) => { [...document.querySelectorAll('.card-menu-pop button')].find((b) => b.textContent.includes(lb))?.click() }, label)
  await page.waitForTimeout(1500)
}
await page.hover('[data-card="cpu"]')
await page.click('[data-card="cpu"] .card-menu-btn')
await page.waitForTimeout(250)
const cpuMenuTxt = await page.evaluate(() => document.querySelector('.card-menu-pop')?.textContent ?? '')
ok('cpu menu has 4 modes', cpuMenuTxt.includes('总利用率') && cpuMenuTxt.includes('分核心类型') && cpuMenuTxt.includes('逐核心·分类型') && cpuMenuTxt.includes('逐核心·全部'), cpuMenuTxt)
// 菜单毛玻璃：半透明底 + backdrop blur
ok('menu frosted glass', await page.evaluate(() => {
  const el = document.querySelector('.card-menu-pop')
  if (!el) return false
  const cs = getComputedStyle(el)
  return cs.backdropFilter !== 'none' || cs.webkitBackdropFilter !== 'none'
}))
const chartTops = () => page.evaluate(() => [...document.querySelectorAll('[data-card="cpu"] .card-charts .card-chart')].map((c) => Math.round(c.getBoundingClientRect().top)))
// type：两张独立图上下排，各 1 条线（P/E 均值）
await setMode('分核心类型')
ok('type mode: two charts stacked vertically', await page.evaluate(() => {
  const charts = [...document.querySelectorAll('[data-card="cpu"] .card-charts .card-chart')]
  return charts.length === 2 && charts[1].getBoundingClientRect().top > charts[0].getBoundingClientRect().top
}))
ok('type mode: 1 line per chart', (await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(1)')) === 1 && (await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(2)')) === 1)
ok('cpu y-axis fixed 0-100 (type)', /100/.test(await cpuYAxis()) && /0/.test(await cpuYAxis()), await cpuYAxis())
// 补19-3：底部不该再有莫名长条方块（逐核热力行已移除）
ok('no stray core strip at bottom', await page.evaluate(() => !document.querySelector('.core-strip')))
// 补19-1：矮宽档双图不溢出卡高（定高 202）
ok('type charts fit big card (no overflow)', await page.evaluate(() => {
  const card = document.querySelector('[data-card="cpu"]')
  const charts = card?.querySelector('.card-charts')
  if (!card || !charts) return false
  const cr = card.getBoundingClientRect()
  const hr = charts.getBoundingClientRect()
  return cr.height <= 204 && hr.bottom <= cr.bottom + 1
}), await page.evaluate(() => {
  const card = document.querySelector('[data-card="cpu"]')
  const c = card?.getBoundingClientRect()
  const h = card?.querySelector('.card-charts')?.getBoundingClientRect()
  return `card=${c?.height} chartsBottom=${h?.bottom} cardBottom=${c?.bottom}`
}))
// 补19-2：特大档双图随卡高自动变高占满
const cpuH = await page.locator('[data-card="cpu"] .card-resize').boundingBox()
await page.mouse.move(cpuH.x + cpuH.width / 2, cpuH.y + cpuH.height / 2)
await page.mouse.down()
await page.mouse.move(cpuH.x + 160, cpuH.y + 220, { steps: 8 })
await page.mouse.up()
await page.waitForTimeout(900)
ok('cpu resized to tall', await page.evaluate(() => document.querySelector('[data-card="cpu"]')?.closest('.grid-item')?.className.includes('size-tall')))
ok('type charts grow with tall card', await page.evaluate(() => {
  const card = document.querySelector('[data-card="cpu"]')
  const charts = card?.querySelector('.card-charts')
  if (!card || !charts) return false
  return card.getBoundingClientRect().height > 380 && charts.getBoundingClientRect().height > 250
}), await page.evaluate(() => {
  const card = document.querySelector('[data-card="cpu"]')
  const c = card?.getBoundingClientRect()
  const h = card?.querySelector('.card-charts')?.getBoundingClientRect()
  return `card=${c?.height} charts=${h?.height}`
}))
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card_sizes: {} }) }))
await page.waitForTimeout(1200)
// core-type：两张图上下排，P 图 12 线 + E 图 4 线
await setMode('逐核心·分类型')
const ctTops = await chartTops()
ok('core-type: two charts stacked', ctTops.length === 2 && ctTops[1] > ctTops[0], ctTops.join(','))
ok('core-type: P chart 12 lines', (await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(1)')) === 12, `lines=${await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(1)')}`)
ok('core-type: E chart 4 lines', (await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(2)')) === 4, `lines=${await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(2)')}`)
// core-all：16 张细图上下排不重叠，每图 1 线，无纵坐标列，卡高自适应
await setMode('逐核心·全部')
const caTops = await chartTops()
ok('core-all: 16 charts stacked vertically', caTops.length === 16 && caTops.every((t, i) => i === 0 || t > caTops[i - 1]), `n=${caTops.length}`)
ok('core-all: 1 line per chart', (await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(1)')) === 1 && (await cpuLinesIn('[data-card="cpu"] .card-charts .card-chart:nth-child(16)')) === 1)
ok('core-all: no per-row y-axis', await page.evaluate(() => document.querySelectorAll('[data-card="cpu"] .card-charts .spark-yaxis').length === 0))
ok('core-all: card height auto (>300px)', await page.evaluate(() => document.querySelector('[data-card="cpu"]')?.getBoundingClientRect().height > 300))
// 持久化：reload 后仍逐核心·全部
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
ok('core-all persists after reload', (await chartTops()).length === 16, `n=${(await chartTops()).length}`)
// 回 total（确定性）
await page.evaluate(() => fetch('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cpu_display_mode: 'total' }) }))
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)

console.log('== T-R2-15 无 JS 错误 ==')
const realErrors = errors.filter((e) => !e.includes('favicon') && !e.includes('net::ERR'))
ok('no page errors', realErrors.length === 0, realErrors.slice(0, 3).join(' | '))

console.log(`\nRESULT: ${pass} pass, ${fail} fail`)
await browser.close()
process.exit(fail > 0 ? 1 : 0)