// 菜单栏面板（设置里的 tray_popover）：同一个前端加 ?panel=1。所有卡片排成一列、跟着当前风格，
// 底部是“打开 / 退出”；卡片不能拖、不能改大小、点了不展开。开关在设置页里，默认关。
import assert from 'node:assert/strict'
import { onTop, settle, withUi } from './ui_fixture.mjs'

await withUi(async page => {
  const config = async () => (await page.request.get('/api/v1/config')).json()
  assert.equal((await config()).tray_popover, false, 'the panel is off by default')

  // 设置页里的开关
  await page.locator('.topbar .icon-btn').last().click()
  const row = page.locator('[data-section="appearance"] .switch-row').filter({ hasText: 'Menu bar panel' })
  await row.waitFor()
  const saved = page.waitForResponse(r => r.url().endsWith('/config') && r.request().method() === 'POST')
  await row.locator('.toggle').click()
  assert.deepEqual((await saved).request().postDataJSON(), { tray_popover: true })
  assert.equal((await config()).tray_popover, true)
  assert.equal(await row.locator('.toggle').getAttribute('aria-pressed'), 'true')
  // 网页上没有换界面风格的地方（只能在桌面 App 的菜单里换）
  assert.doesNotMatch(await page.locator('.main').textContent(), /Theme|Liquid Glass|Classic Metal|Skeuomorphic|界面风格|主题/)

  const actions = []
  const disks = (await (await page.request.get('/api/v1/snapshot')).json()).disk.devices.map(d => d.name)
  assert.ok(disks.length >= 1)
  for (const theme of ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink']) {
    // CPU 用“逐核心·分类型”：一张卡里上下几张图，提示框最容易被下面那张盖住
    assert.ok((await page.request.post('/api/v1/config', { data: { theme, cpu_display_mode: 'core-type' } })).ok())
    await page.setViewportSize({ width: 372, height: 660 })
    await page.goto('/?panel=1')
    await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
    await settle(page)
    const got = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.grid-item')].map(el => el.getBoundingClientRect())
      const foot = document.querySelector('.panel-foot').getBoundingClientRect()
      return {
        theme: document.documentElement.dataset.theme,
        panel: document.documentElement.classList.contains('panel'),
        transparent: getComputedStyle(document.body).backgroundColor,
        count: cards.length,
        lefts: new Set(cards.map(r => Math.round(r.left))).size,
        stacked: cards.every((r, i) => i === 0 || r.top >= cards[i - 1].bottom),
        fits: cards.every(r => r.left >= 0 && r.right <= innerWidth) && document.documentElement.scrollWidth <= innerWidth,
        overflow: [...document.querySelectorAll('.card .card-value')].filter(v => v.scrollWidth > v.clientWidth + 0.5).length,
        footInView: foot.bottom <= innerHeight + 0.5 && foot.top > innerHeight - 80,
        topbar: document.querySelectorAll('.topbar, .card-menu-btn:not([style*="none"])').length,
        chips: [...document.querySelectorAll('.panel-foot .chip')].map(c => c.textContent),
        summary: document.querySelector('.panel-summary').textContent,
        // 所有硬盘合在一张卡里，一块盘一行
        diskCards: document.querySelectorAll('[data-card="disks"]').length,
        diskRows: [...document.querySelectorAll('[data-card="disks"] .disk-row')].map(r => r.dataset.disk),
        perDisk: document.querySelectorAll('[data-card^="disk-"]').length,
        diskOverflow: [...document.querySelectorAll('.disk-line')].filter(l => l.scrollWidth > l.clientWidth + 0.5).length,
        // CPU 的 S / P / W / °C 和大数字在同一行：每一项的标签和数值没有上下叠
        cpuStacked: [...document.querySelectorAll('[data-card="cpu"] .cluster-values > span, [data-card="cpu"] .inline-stats > span:not(.stats-dot)')]
          .filter(el => el.getBoundingClientRect().height > 24).length,
        cpuItems: document.querySelectorAll('[data-card="cpu"] .cluster-values > span').length,
      }
    })
    // 鼠标放到图上：提示框（时间 + 各项读数）完整地压在最上面——不被下面那张图、下一张卡盖住，
    // 也不伸出面板（面板很窄，靠右时翻到光标左边）
    for (const chart of ['[data-card="cpu"] .card-chart:first-child .spark-plot', '[data-card="cpu"] .card-chart:last-child .spark-plot', '[data-card="mem"] .spark-plot', '[data-card="temp"] .spark-plot']) {
      const plot = page.locator(chart).first()
      await plot.scrollIntoViewIfNeeded()
      for (const at of [0.04, 0.5, 0.97]) {
        const box = await plot.boundingBox()
        // 滚动会收起提示框（滚完光标下面就不是原来那一点了），所以等滚动停了再把鼠标移过去
        await page.waitForTimeout(120)
        await page.mouse.move(box.x + box.width * at, box.y + box.height / 2 - 1)
        await page.mouse.move(box.x + box.width * at, box.y + box.height / 2)
        const tip = page.locator('.spark-tooltip')
        await tip.waitFor({ timeout: 4000 }).catch(e => { throw new Error(`${theme}: no tooltip over ${chart} at ${at}: ${e.message.split('\n')[0]}`) })
        await page.waitForFunction(() => document.querySelector('.spark-tooltip')?.style.visibility === 'visible')
        await settle(page)
        assert.deepEqual(await onTop(page, '.spark-tooltip'), { covered: [], inView: true, whole: true, readable: true, parent: 'BODY' }, `${theme}: tooltip over ${chart} at ${at}`)
        assert.match(await tip.textContent(), /\d/, 'the tooltip shows readings')
      }
    }
    await page.mouse.move(2, 2)
    await page.locator('.spark-tooltip').waitFor({ state: 'detached' })
    assert.equal(got.theme, theme, `${theme}: the panel follows the theme`)
    assert.equal(got.panel, true)
    assert.equal(got.transparent, 'rgba(0, 0, 0, 0)', `${theme}: the page behind the rounded panel is transparent`)
    assert.ok(got.count >= 8, `${theme}: all cards are listed`)
    assert.equal(got.lefts, 1, `${theme}: one column`)
    assert.ok(got.stacked && got.fits, `${theme}: cards are stacked and fit the panel`)
    assert.equal(got.overflow, 0, `${theme}: no reading overflows`)
    assert.equal(got.diskCards, 1, `${theme}: one card for all disks`)
    assert.deepEqual(got.diskRows, disks, `${theme}: one row per disk`)
    assert.equal(got.perDisk, 0, `${theme}: no per-disk cards in the panel`)
    assert.equal(got.diskOverflow, 0, `${theme}: disk rows fit`)
    assert.ok(got.cpuItems >= 2 && got.cpuStacked === 0, `${theme}: CPU readings sit on one line`)
    assert.ok(got.footInView, `${theme}: Open / Quit stay at the bottom`)
    assert.deepEqual(got.chips, ['Floating window', 'Open Vitals', 'Quit'])
    assert.match(got.summary, /^CPU \d+% · MEM [\d.]+ GB$/)
    assert.equal(await page.locator('.topbar').count(), 0)
    assert.equal(await page.locator('.card-menu-btn').first().isVisible(), false)
    assert.equal(await page.locator('.card-resize').first().isVisible(), false)

    // 点卡片不展开；拖卡片不动
    await page.locator('[data-card="cpu"] .card-value').click()
    assert.equal(await page.locator('.modal').count(), 0, `${theme}: cards do not expand in the panel`)
    const box = await page.locator('[data-card="cpu"]').boundingBox()
    await page.mouse.move(box.x + 60, box.y + 20)
    await page.mouse.down()
    await page.mouse.move(box.x + 90, box.y + 200, { steps: 6 })
    assert.equal(await page.locator('.grid-item.dragging').count(), 0, `${theme}: cards cannot be dragged in the panel`)
    await page.mouse.up()
  }

  // “悬浮窗 / 打开 / 退出”各是一次导航，原生外壳拦下来执行（这里用路由代替外壳）
  await page.route('**/__panel/*', route => { actions.push(new URL(route.request().url()).pathname); return route.fulfill({ status: 204 }) })
  for (const chip of await page.locator('.panel-foot .chip').all()) await chip.click()
  await page.waitForFunction(() => true)
  assert.deepEqual(actions, ['/__panel/gauge', '/__panel/open', '/__panel/quit'])

  // 中文
  assert.ok((await page.request.post('/api/v1/config', { data: { language: 'zh' } })).ok())
  await page.goto('/?panel=1')
  await page.locator('.panel-foot .chip').first().waitFor()
  assert.deepEqual(await page.locator('.panel-foot .chip').allTextContents(), ['悬浮窗', '打开 Vitals', '退出'])
  console.log('Menu bar panel passed')
})
