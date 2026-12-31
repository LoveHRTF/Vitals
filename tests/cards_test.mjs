// 三个界面各自的卡片清单，和悬浮窗。
//   · 设置 → 卡片 里有三张列表：主界面 / 菜单栏面板 / 悬浮窗。拖一行改那个界面的顺序，开关管显示；互不影响。
//   · 主界面的列表和主界面上直接拖卡片是同一份顺序：哪边改了另一边都跟着变。
//   · 悬浮窗（?gauge=1）：一列图，默认是功耗 / 频率 / 温度 / CPU；顶栏设置按钮旁边的按钮打开。
import assert from 'node:assert/strict'
import { settle, withUi } from './ui_fixture.mjs'

await withUi(async page => {
  const config = async () => (await page.request.get('/api/v1/config')).json()
  const post = async data => assert.ok((await page.request.post('/api/v1/config', { data })).ok())
  const saved = action => Promise.all([
    page.waitForResponse(r => r.url().endsWith('/config') && r.request().method() === 'POST' && r.ok()),
    action(),
  ]).then(([response]) => response.request().postDataJSON())
  const openSettings = async () => {
    if (await page.locator('[data-section="cards"]').count() === 0) await page.locator('.topbar .icon-btn').last().click()
    await page.locator('.card-lists .card-list').first().waitFor()
  }
  const openDashboard = async () => {
    if (await page.locator('[data-section="cards"]').count() > 0) await page.locator('.topbar .icon-btn').last().click()
    await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  }
  const list = surface => page.locator(`.card-list[data-surface="${surface}"]`)
  const row = (surface, id) => list(surface).locator(`[data-card-id="${id}"]`)
  const rows = surface => list(surface).locator('.card-row').evaluateAll(els => els.map(el => el.dataset.cardId))
  const on = surface => list(surface).locator('.card-row[data-on="true"]').evaluateAll(els => els.map(el => el.dataset.cardId))
  const cards = () => page.locator('.grid .grid-item .card').evaluateAll(els => els.map(el => el.dataset.card))
  // 拖列表里的一行到另一行的位置
  const dragRow = async (surface, from, to) => {
    const a = await row(surface, from).boundingBox()
    const b = await row(surface, to).boundingBox()
    await page.mouse.move(a.x + 80, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(a.x + 80, (a.y + b.y) / 2 + b.height / 2, { steps: 6 })
    await page.mouse.move(b.x + 80, b.y + b.height / 2, { steps: 6 })
  }

  const snapshot = await (await page.request.get('/api/v1/snapshot')).json()
  const hasFreq = snapshot.cpu.freq_p_mhz != null
  const hasFans = snapshot.fans.length > 0
  const disks = snapshot.disk.devices.map(d => `disk-${d.name}`)
  assert.ok(disks.length >= 1)

  console.log('Top bar button')
  {
    const buttons = page.locator('.topbar .icon-btn')
    assert.equal(await buttons.count(), 2, 'the floating-window button sits next to Settings')
    assert.equal(await buttons.first().getAttribute('aria-label'), 'Floating window')
    const [gauge, gear] = [await buttons.first().boundingBox(), await buttons.last().boundingBox()]
    assert.ok(gear.x - (gauge.x + gauge.width) < 16 && Math.abs(gauge.y - gear.y) < 2, 'the two buttons are side by side')
    // 浏览器里（没有“文档画中画”的）：开一个小窗
    await page.evaluate(() => { delete window.documentPictureInPicture; Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true }) })
    const [popup] = await Promise.all([page.waitForEvent('popup'), buttons.first().click()])
    await popup.waitForURL(/[?&]gauge=1/)
    await popup.locator('.app.gauge [data-card="power"]').waitFor()
    await popup.close()
  }

  console.log('Three lists, their defaults')
  await openSettings()
  // 频率要等采样器有了第一个读数才有（服务刚起来的头一两秒没有）
  if (hasFreq) await row('main', 'freq').waitFor()
  assert.deepEqual(await page.locator('.card-list').evaluateAll(els => els.map(el => el.dataset.surface)), ['main', 'panel', 'gauge'])
  assert.deepEqual(await page.locator('.card-list-title').allTextContents(), ['Dashboard', 'Menu bar panel', 'Floating window'])
  {
    const main = await rows('main')
    const fixed = ['cpu', 'mem', 'gpu', 'power', 'temp', ...(hasFans ? ['fan'] : []), ...disks, 'net', 'proc', ...(hasFreq ? ['freq'] : [])]
    assert.deepEqual(main.filter(id => id !== 'battery'), fixed, 'the dashboard list is the built-in order, one row per disk')
    assert.deepEqual((await on('main')).filter(id => id !== 'battery'), fixed.filter(id => id !== 'freq'), 'everything but the frequency card is on')
    // 面板和悬浮窗里硬盘是合在一张卡里的
    const panel = await rows('panel')
    assert.ok(panel.includes('disks') && !panel.some(id => id.startsWith('disk-')))
    assert.deepEqual((await on('panel')).includes('freq'), false)
    const gauge = await rows('gauge')
    const first = ['power', ...(hasFreq ? ['freq'] : []), 'temp', 'cpu']
    assert.deepEqual(gauge.slice(0, first.length), first, 'the floating window starts with power, frequency, temperature, CPU')
    assert.deepEqual(await on('gauge'), first, 'and shows only those')
    assert.ok(gauge.includes('disks') && gauge.includes('mem') && gauge.includes('net'))
  }
  // 行里：把手、名字、开关；名字不溢出
  for (const surface of ['main', 'panel', 'gauge']) {
    const first = list(surface).locator('.card-row').first()
    assert.equal(await first.locator('.card-row-grip').count(), 1)
    assert.equal(await first.locator('.toggle').count(), 1)
    assert.ok(await list(surface).evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${surface} list fits its column`)
  }

  console.log('Each list is independent')
  {
    // 面板里关掉 GPU：只动面板的清单
    const body = await saved(() => row('panel', 'gpu').locator('.toggle').click())
    assert.deepEqual(Object.keys(body).sort(), ['panel_hidden', 'panel_order'])
    assert.ok(body.panel_hidden.includes('gpu'))
    assert.equal(await row('panel', 'gpu').getAttribute('data-on'), 'false')
    assert.equal(await row('main', 'gpu').getAttribute('data-on'), 'true')
    const cfg = await config()
    assert.deepEqual([cfg.hidden_cards, cfg.card_order, cfg.gauge_order, cfg.gauge_hidden], [[], [], [], []], 'the other two lists are untouched')
  }
  {
    // 悬浮窗里把内存打开、拖到最前面
    await saved(() => row('gauge', 'mem').locator('.toggle').click())
    assert.equal(await row('gauge', 'mem').getAttribute('data-on'), 'true')
    await dragRow('gauge', 'mem', 'power')
    // 拖的过程中：这一行跟着指针，别的行让出位置，还没保存
    assert.ok(await row('gauge', 'mem').evaluate(el => el.classList.contains('dragging') && /translateY\(-\d/.test(el.style.transform)))
    assert.match(await row('gauge', 'power').evaluate(el => el.style.transform), /translateY\(\d/)
    const body = await saved(() => page.mouse.up())
    assert.equal(body.gauge_order[0], 'mem')
    assert.equal((await rows('gauge'))[0], 'mem')
    assert.equal(await page.locator('.card-row.dragging').count(), 0)
    assert.equal(await row('gauge', 'power').evaluate(el => el.style.transform), '', 'rows rest without a leftover offset')
    assert.equal((await rows('main'))[0], 'cpu', 'the dashboard list did not move')
    assert.equal((await rows('panel'))[0], 'cpu', 'nor did the panel list')
  }
  {
    // 键盘：把手上按方向键
    await row('panel', 'mem').locator('.card-row-grip').focus()
    const body = await saved(() => page.keyboard.press('ArrowUp'))
    assert.deepEqual(body.panel_order.slice(0, 2), ['mem', 'cpu'])
    assert.deepEqual((await rows('panel')).slice(0, 2), ['mem', 'cpu'])
    // 第一行再往上没有地方去：不保存
    await row('panel', 'mem').locator('.card-row-grip').focus()
    await page.keyboard.press('ArrowUp')
    await page.waitForTimeout(200)
    assert.deepEqual((await rows('panel')).slice(0, 2), ['mem', 'cpu'])
  }

  console.log('Dashboard list <-> dashboard, both ways')
  {
    // 列表里把“网络”拖到“内存”的位置 → 主界面上网络排到内存前面
    await row('main', 'net').scrollIntoViewIfNeeded()
    await dragRow('main', 'net', 'mem')
    const body = await saved(() => page.mouse.up())
    assert.deepEqual(body.card_order.slice(0, 3), ['cpu', 'net', 'mem'])
    await openDashboard()
    assert.deepEqual((await cards()).slice(0, 3), ['cpu', 'net', 'mem'])
    // 主界面上把温度卡拖到功耗卡前面 → 列表里温度也排到功耗前面；没显示的频率卡留在原位
    const temp = page.locator('[data-card="temp"]')
    await temp.scrollIntoViewIfNeeded()
    const [src, dst] = [await temp.boundingBox(), await page.locator('[data-card="power"]').boundingBox()]
    await page.mouse.move(src.x + 40, src.y + 16)
    await page.mouse.down()
    await page.mouse.move(src.x + 30, src.y + 20, { steps: 3 })
    await page.mouse.move(dst.x + 50, dst.y + 50, { steps: 12 })
    await page.waitForFunction(() => {
      const order = [...document.querySelectorAll('.grid [data-card]')].map(c => c.dataset.card)
      return order.indexOf('temp') === order.indexOf('power') - 1
    })
    const dropped = await saved(() => page.mouse.up())
    assert.ok(dropped.card_order.indexOf('temp') === dropped.card_order.indexOf('power') - 1)
    if (hasFreq) {
      assert.ok(dropped.hidden_cards.includes('freq'), 'a card that is off stays off after the dashboard is rearranged')
      assert.equal(dropped.card_order.at(-1), 'freq', 'and keeps its place in the list')
    }
    await page.locator('.grid-item.dragging').waitFor({ state: 'detached' })
    await settle(page)
    await page.waitForTimeout(450) // 拖完 400ms 内的点击会被吞掉
    const dashboard = await cards()
    await openSettings()
    assert.deepEqual((await on('main')), dashboard, 'the list shows the cards in the order they are on the dashboard')
    assert.equal((await rows('panel'))[0], 'mem', 'the panel list is still its own')
  }

  console.log('Extra metric cards join the lists')
  {
    await saved(() => page.locator('[data-series="cpu.load1"]').click())
    await row('main', 'custom-cpu.load1').waitFor()
    assert.equal(await row('main', 'custom-cpu.load1').getAttribute('data-on'), 'true')
    assert.equal(await row('panel', 'custom-cpu.load1').getAttribute('data-on'), 'true')
    assert.equal(await row('gauge', 'custom-cpu.load1').getAttribute('data-on'), 'false', 'new cards are off in the floating window')
    assert.match(await row('main', 'custom-cpu.load1').locator('.card-row-name').textContent(), /Load average/)
    // 主界面上它和别的卡片一样在格子里、能排序：拖到列表最前面
    await row('main', 'custom-cpu.load1').scrollIntoViewIfNeeded()
    await row('main', 'custom-cpu.load1').locator('.card-row-grip').focus()
    for (let i = (await rows('main')).indexOf('custom-cpu.load1'); i > 0; i--) await saved(() => page.keyboard.press('ArrowUp'))
    await openDashboard()
    assert.equal((await cards())[0], 'custom-cpu.load1')
    assert.ok(await page.locator('[data-card="custom-cpu.load1"]').evaluate(el => el.parentElement.classList.contains('grid-item')))
  }

  console.log('Frequency card')
  if (hasFreq) {
    await openSettings()
    await saved(() => row('main', 'freq').locator('.toggle').click())
    await openDashboard()
    const freq = page.locator('[data-card="freq"]')
    await freq.waitFor()
    assert.match(await freq.locator('.card-value').textContent(), /\d\.\d\d\s*GHz/)
    assert.ok(await freq.locator('.spark-line').count() >= 1)
    await freq.click()
    await page.locator('.modal').waitFor()
    assert.match(await page.locator('.modal').textContent(), /Frequency by core type/, 'the frequency card opens the CPU detail view')
    await page.locator('.modal .close-row .win-close').click()
    await page.locator('.modal').waitFor({ state: 'detached' })
  }

  console.log('Menu bar panel follows its own list')
  {
    await page.setViewportSize({ width: 372, height: 660 })
    await page.goto('/?panel=1')
    await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
    const shown = await cards()
    assert.deepEqual(shown.slice(0, 2), ['mem', 'cpu'])
    assert.ok(!shown.includes('gpu') && shown.includes('disks') && shown.includes('net'))
    assert.deepEqual(await page.locator('.panel-foot .chip').allTextContents(), ['Floating window', 'Open Vitals', 'Quit'])
  }

  console.log('Floating window')
  for (const theme of ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink']) {
    await post({ theme })
    await page.setViewportSize({ width: 340, height: 548 })
    await page.goto('/?gauge=1')
    await page.locator('[data-card="power"] .spark-line').first().waitFor()
    await settle(page)
    assert.deepEqual(await cards(), ['mem', 'power', ...(hasFreq ? ['freq'] : []), 'temp', 'cpu'], `${theme}: the floating window shows its own list in its own order`)
    const layout = await page.evaluate(() => {
      const box = el => el.getBoundingClientRect()
      const items = [...document.querySelectorAll('.grid-item')].map(box)
      return {
        classes: [document.documentElement.classList.contains('gauge'), document.querySelector('.app').className],
        oneColumn: items.every(r => Math.abs(r.left - items[0].left) < 1 && Math.abs(r.width - items[0].width) < 1),
        stacked: items.every((r, i) => i === 0 || r.top >= items[i - 1].bottom),
        heights: items.map(r => Math.round(r.height)),
        overflow: document.documentElement.scrollWidth - innerWidth,
        // 一行里：标题在左、读数在右，不叠在一起；下面是图
        rows: [...document.querySelectorAll('.grid-item .card')].map(card => {
          const [title, value, chart] = [box(card.querySelector('.card-head')), box(card.querySelector('.card-value')), box(card.querySelector('.spark, .card-charts'))]
          return { id: card.dataset.card, apart: title.right <= value.left + 1, sameRow: Math.abs((title.top + title.bottom) / 2 - (value.top + value.bottom) / 2) < 18, chartBelow: chart.top >= value.bottom - 1, chartHeight: Math.round(chart.height), inside: value.right <= box(card).right }
        }),
        readOnly: [...document.querySelectorAll('.card-menu, .card-resize')].filter(el => getComputedStyle(el).display !== 'none').length,
        foot: document.querySelectorAll('.panel-foot').length,
      }
    })
    assert.deepEqual(layout.classes, [true, 'app panel gauge'])
    assert.ok(layout.oneColumn && layout.stacked, `${theme}: cards are stacked in one column`)
    assert.ok(layout.heights.every(h => h >= 100 && h <= 130), `${theme}: compact cards (${layout.heights})`)
    assert.ok(layout.overflow <= 0, `${theme}: no horizontal overflow`)
    for (const r of layout.rows) {
      assert.ok(r.apart && r.sameRow && r.inside, `${theme}: ${r.id} title and reading share a row without overlapping`)
      assert.ok(r.chartBelow && r.chartHeight >= 40, `${theme}: ${r.id} chart fills the rest of the card (${r.chartHeight}px)`)
    }
    assert.deepEqual([layout.readOnly, layout.foot], [0, 0])
    // 只读：点卡片不展开
    await page.locator('[data-card="power"]').click()
    assert.equal(await page.locator('.modal').count(), 0)
    // 顶上一行：名字、一句话概况、回到完整界面
    assert.match(await page.locator('.gauge-head .panel-summary').textContent(), /CPU \d+% · MEM [\d.]+ GB/)
    assert.equal(await page.locator('.gauge-head .gauge-full').getAttribute('aria-label'), 'Full window')
  }
  {
    // 浏览器里“完整界面”回到主界面
    await Promise.all([page.waitForURL(url => !url.search.includes('gauge')), page.locator('.gauge-full').click()])
    await page.locator('.topbar').waitFor()
  }

  console.log('Inside the app the buttons hand over to the native side')
  {
    const actions = []
    // App 里这些导航被原生一侧拦下、页面留在原地；这里用 204 模拟（浏览器收到 204 也留在原地）
    await page.route('**/__panel/**', route => { actions.push(new URL(route.request().url()).pathname); return route.fulfill({ status: 204 }) })
    await page.setViewportSize({ width: 1180, height: 820 })
    await page.goto('/?app=1')
    await page.locator('.topbar .gauge-btn').click()
    await page.waitForTimeout(200)
    assert.equal(await page.locator('.topbar').count(), 1, 'the page stays where it is')
    await page.goto('/?gauge=1&app=1')
    await page.locator('[data-card="power"] .spark-line').first().waitFor()
    // 悬浮窗把内容高度报给原生一侧（窗口高度跟着卡片数走）
    await page.waitForTimeout(700)
    const wanted = await page.evaluate(() => {
      const main = document.querySelector('.app.gauge .main')
      const style = getComputedStyle(main)
      return Math.ceil(document.querySelector('.gauge-head').offsetHeight + main.querySelector('.grid').offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom))
    })
    await page.locator('.gauge-full').click()
    await page.waitForTimeout(200)
    assert.equal(actions[0], '/__panel/gauge')
    assert.ok(actions.includes(`/__panel/size/${wanted}`), `the floating window reports its content height (${wanted}; saw ${actions})`)
    assert.equal(actions.at(-1), '/__panel/full')
    await page.unroute('**/__panel/**')
  }
})
console.log('PASS')
