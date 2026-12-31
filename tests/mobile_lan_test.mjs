// 局域网开关（About 页）与手机 / 平板布局。
// 测试实例只绑回环地址：开关的请求在浏览器侧拦截，不让它真的去绑 0.0.0.0。
import assert from 'node:assert/strict'
import { settle, withUi } from './ui_fixture.mjs'

await withUi(async page => {
  console.log('LAN toggle in About')
  // null = 透传真实配置；否则覆盖返回值，模拟服务端处于该状态
  let lan = null
  const posted = []
  await page.route('**/api/v1/config', async route => {
    const req = route.request()
    if (req.method() === 'POST') {
      const body = req.postDataJSON()
      if (!('lan_enabled' in body)) return route.continue()
      posted.push(body)
      lan = { lan_enabled: body.lan_enabled, lan_persisted: body.lan_enabled }
    }
    const res = await route.fetch({ method: 'GET', postData: undefined })
    const cfg = await res.json()
    if (lan?.lan_enabled) Object.assign(cfg, lan, { lan_url: 'http://192.0.2.10:' + cfg.port, mdns_name: 'vitals.local' })
    await route.fulfill({ json: cfg })
  })
  await page.getByTitle('About', { exact: true }).click()
  const row = page.locator('[data-section="service"] .switch-row').filter({ hasText: 'Local network access' })
  const toggle = row.locator('.toggle')
  const pressed = value => page.waitForFunction(
    v => document.querySelector('[data-section="service"] .switch-row .toggle')?.getAttribute('aria-pressed') === v, value)
  // 地址类的只读框（访问地址、mDNS 名字）；token 列表里的框另算
  const fields = () => page.locator('.copy-row input').evaluateAll(els => els.filter(el => !el.closest('.tokens')).map(el => el.value))
  await pressed('false')
  assert.equal(await page.locator('.switch-hint').count(), 0)
  assert.match((await fields())[0], /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal((await fields()).length, 1, 'mDNS name is only shown while LAN access is on')
  // token 不再是一个孤零零的只读框：是一张列表，默认有一个，值不直接露出来
  assert.equal(await page.locator('[data-section="tokens"] .token-row').count(), 1)
  assert.doesNotMatch(await page.locator('[data-section="tokens"] .token-row input').first().inputValue(), /^[A-Za-z0-9_-]{20,}$/)
  // 开关排在第一位：页面上没有“开机自启”，托盘菜单里的两项也不回来
  assert.equal(await page.locator('[data-section="service"] .switch-row').first().textContent(), 'Local network access')
  assert.doesNotMatch(await page.locator('.about-grid').textContent(), /autostart|Launch at login/i)

  await toggle.click()
  await pressed('true')
  assert.deepEqual(posted, [{ lan_enabled: true }])
  assert.match(await page.locator('.switch-hint').textContent(), /not encrypted/)
  assert.match((await fields())[0], /^http:\/\/192\.0\.2\.10:\d+$/)
  assert.equal((await fields())[1], 'vitals.local')
  // 本机页面关闭时不弹确认框
  let dialogs = 0
  page.on('dialog', d => { dialogs++; d.dismiss() })
  await toggle.click()
  await pressed('false')
  assert.deepEqual(posted[1], { lan_enabled: false })
  assert.equal(dialogs, 0)

  // --lan 启动参数：生效但没持久化，开关关不掉它
  lan = { lan_enabled: true, lan_persisted: false }
  await page.reload()
  await page.getByTitle('About', { exact: true }).click()
  await pressed('true')
  assert.ok(await toggle.isDisabled())
  assert.match(await page.locator('.switch-hint').textContent(), /--lan flag/)
  lan = null
  await page.unroute('**/api/v1/config')

  console.log('Phone layout')
  const browser = page.context().browser()
  const baseURL = new URL(page.url()).origin
  const device = async (width, height) => {
    const ctx = await browser.newContext({ baseURL, viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const p = await ctx.newPage()
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    await p.goto('/')
    await p.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
    return { p, ctx, errors }
  }
  // 页面不横向滚动，主区里也没有伸出视口的元素（允许自带横向滚动的表格 / 预设条，
  // 以及单行截断的副行——它里面的文字本来就被省略号裁掉）
  const fits = (p, what) => p.evaluate(() => {
    const out = [...document.querySelectorAll('.topbar, .topbar > *, .main *, .modal > *')]
      .filter(el => !el.closest('.time-presets, .proc-table-wrap, .smart-attributes, pre, svg') && !el.parentElement.closest('.card-sub, .card-title'))
      .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) })
      .map(el => el.tagName + '.' + el.className)
    return { doc: document.documentElement.scrollWidth, win: innerWidth, out: out.slice(0, 5) }
  }).then(r => assert.deepEqual([r.doc <= r.win, r.out], [true, []], what + ' must fit the viewport'))
  const columns = p => p.locator('.grid-item').evaluateAll(els => new Set(els.map(el => Math.round(el.getBoundingClientRect().left))).size)

  for (const width of [390, 320]) {
    const { p, ctx, errors } = await device(width, width === 390 ? 844 : 568)
    assert.equal(await columns(p), 1, 'phone portrait is a single column')
    const widths = await p.locator('.grid-item').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().width)))
    assert.equal(new Set(widths).size, 1, 'every card tier has the same width in one column')
    await fits(p, `monitor @${width}`)
    // 主行读数不折行、不溢出
    for (const id of ['cpu', 'power', 'temp']) {
      assert.ok(await p.locator(`[data-card="${id}"] .card-value`).evaluate(el => el.scrollWidth <= el.clientWidth), id + ' main row fits')
    }
    assert.ok(await p.locator('[data-card^="disk-"] .card-unit').first().evaluate(el => el.getClientRects().length === 1), 'disk capacity stays on one line')
    // 触屏没有悬停：菜单入口常显，缩放手柄与鼠标提示收起
    assert.ok(await p.locator('[data-card="cpu"] .card-menu-btn').evaluate(el => parseFloat(getComputedStyle(el).opacity) > 0.5))
    assert.equal(await p.locator('[data-card="cpu"] .card-resize').evaluate(el => getComputedStyle(el).display), 'none')
    await p.locator('[data-card="cpu"] .card-menu-btn').tap()
    await p.locator('.card-menu-pop').waitFor()
    await p.locator('[data-card="cpu"] .card-menu-btn').tap()
    // 时间预设单行横向滑动，设置按钮留在首行
    const bar = await p.evaluate(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect()
      const presets = document.querySelector('.time-presets')
      return { rows: new Set([...presets.children].map(b => Math.round(b.getBoundingClientRect().top))).size,
        gearTop: rect('.topbar > .icon-btn:not(.gauge-btn)').top, brandBottom: rect('.brand').bottom, presetsTop: rect('.time-presets').top }
    })
    assert.equal(bar.rows, 1)
    assert.ok(bar.gearTop < bar.brandBottom && bar.presetsTop >= bar.brandBottom)
    await p.locator('.time-presets').getByText('1h', { exact: true }).tap()
    await p.locator('.time-presets .active', { hasText: '1h' }).waitFor()
    await p.locator('.time-presets').getByText('5m', { exact: true }).tap()

    // 展开视图占满屏幕；滚到底关闭按钮仍在视口内
    await p.locator('[data-card="cpu"] .card-title').tap()
    const modal = p.locator('.modal')
    await modal.locator('.u-over').first().waitFor()
    await settle(p) // 全屏面板是从下面滑上来的
    assert.deepEqual(await modal.evaluate(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }), [0, 0, width, width === 390 ? 844 : 568])
    await fits(p, `modal @${width}`)
    assert.equal(await modal.locator('.pointer-hint').evaluateAll(els => els.filter(el => getComputedStyle(el).display !== 'none').length), 0)
    await modal.evaluate(el => el.scrollTo(0, el.scrollHeight))
    const closeBtn = modal.locator('.close-row .win-close')
    assert.ok(await closeBtn.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight }))
    await closeBtn.tap()
    await modal.waitFor({ state: 'detached' })
    await p.locator('[data-card="proc"] .card-title').tap()
    await modal.locator('.proc-table').waitFor()
    await fits(p, `process table @${width}`)
    await closeBtn.tap()

    await p.locator('.topbar > .icon-btn:not(.gauge-btn)').tap()
    await p.locator('.about-grid .diag-row').first().waitFor()
    await fits(p, `about @${width}`)
    assert.equal(await p.locator('.diag-row').evaluateAll(els => new Set(els.map(el => Math.round(el.getBoundingClientRect().left))).size), 1)
    assert.ok(await p.locator('.diag-row .ddetail').evaluateAll(els => els.every(el => el.getBoundingClientRect().width > 100)), 'diagnostic text keeps a readable width')
    assert.ok(await p.locator('.about-grid input').evaluateAll(els => els.every(el => parseFloat(getComputedStyle(el).fontSize) >= 16)), 'inputs must not trigger iOS focus zoom')
    assert.deepEqual(errors, [])
    await ctx.close()
  }

  console.log('Phone landscape and tablet')
  const land = await device(844, 390)
  assert.equal(await columns(land.p), 2)
  await fits(land.p, 'monitor landscape')
  await land.p.locator('[data-card="cpu"] .card-title').tap()
  await land.p.locator('.modal .u-over').first().waitFor()
  await settle(land.p)
  assert.deepEqual(await land.p.locator('.modal').evaluate(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }), [0, 0, 844, 390])
  assert.deepEqual(land.errors, [])
  await land.ctx.close()
  const tablet = await device(768, 1024)
  assert.equal(await columns(tablet.p), 2)
  await fits(tablet.p, 'monitor tablet')
  await tablet.p.locator('.topbar > .icon-btn:not(.gauge-btn)').tap()
  await tablet.p.locator('.about-grid .diag-row').first().waitFor()
  await fits(tablet.p, 'about tablet')
  assert.deepEqual(tablet.errors, [])
  await tablet.ctx.close()
})
console.log('LAN toggle and mobile layout passed')
