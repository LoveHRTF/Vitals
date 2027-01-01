// The local network switch (Settings page) and the phone / tablet layouts.
// The test instance binds only the loopback address: the switch's request is intercepted in the browser, so it never binds 0.0.0.0.
import assert from 'node:assert/strict'
import { settle, withUi } from './ui_fixture.mjs'

await withUi(async (page, { appKey }) => {
  console.log('LAN toggle in Settings')
  // null = pass the real config through; otherwise override the response as if the server were in that state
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
  await page.getByTitle('Settings', { exact: true }).click()
  const row = page.locator('[data-section="service"] .switch-row').filter({ hasText: 'Local network access' })
  const toggle = row.locator('.toggle')
  const pressed = value => page.waitForFunction(
    v => document.querySelector('[data-section="service"] .switch-row .toggle')?.getAttribute('aria-pressed') === v, value)
  // Read-only address fields (access URL, mDNS name); the fields in the token list are not counted
  const fields = () => page.locator('.copy-row input').evaluateAll(els => els.filter(el => !el.closest('.tokens')).map(el => el.value))
  await pressed('false')
  assert.equal(await page.locator('.switch-hint').count(), 0)
  assert.match((await fields())[0], /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal((await fields()).length, 1, 'mDNS name is only shown while LAN access is on')
  // No token exists until one is generated; in the list the value is masked
  assert.equal(await page.locator('[data-section="tokens"] .token-row').count(), 0)
  await page.locator('[data-section="tokens"]').getByText('Generate token', { exact: true }).click()
  await page.locator('[data-section="tokens"] .token-row').getByText('Hide', { exact: true }).click()
  assert.equal(await page.locator('[data-section="tokens"] .token-row').count(), 1)
  assert.doesNotMatch(await page.locator('[data-section="tokens"] .token-row input').first().inputValue(), /^[A-Za-z0-9_-]{20,}$/)
  // The switch comes first; the page has no "launch at login"
  assert.equal(await page.locator('[data-section="service"] .switch-row').first().textContent(), 'Local network access')
  assert.doesNotMatch(await page.locator('.about-grid').textContent(), /autostart|Launch at login/i)

  await toggle.click()
  await pressed('true')
  assert.deepEqual(posted, [{ lan_enabled: true }])
  assert.match(await page.locator('.switch-hint').textContent(), /not encrypted/)
  assert.match((await fields())[0], /^http:\/\/192\.0\.2\.10:\d+$/)
  assert.equal((await fields())[1], 'vitals.local')
  // Switching off from a page on this Mac asks for no confirmation
  let dialogs = 0
  page.on('dialog', d => { dialogs++; d.dismiss() })
  await toggle.click()
  await pressed('false')
  assert.deepEqual(posted[1], { lan_enabled: false })
  assert.equal(dialogs, 0)

  // --lan flag: in effect but not persisted, so the switch cannot turn it off
  lan = { lan_enabled: true, lan_persisted: false }
  await page.reload()
  await page.getByTitle('Settings', { exact: true }).click()
  await pressed('true')
  assert.ok(await toggle.isDisabled())
  assert.match(await page.locator('.switch-hint').textContent(), /--lan flag/)
  lan = null
  await page.unroute('**/api/v1/config')

  console.log('Phone layout')
  const browser = page.context().browser()
  const baseURL = new URL(page.url()).origin
  // A narrow window of the app (with the key), so the card menu and the settings page are there.
  const device = async (width, height) => {
    const ctx = await browser.newContext({ baseURL, viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const p = await ctx.newPage()
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    await p.goto('/?k=' + appKey)
    await p.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
    return { p, ctx, errors }
  }
  // The page does not scroll sideways and nothing in the main area sticks out of the viewport. Exceptions: tables and
  // the preset bar, which scroll sideways themselves, and single-line sub-rows, whose text an ellipsis cuts anyway.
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
    // Main-row readings do not wrap or overflow
    for (const id of ['cpu', 'power', 'temp']) {
      assert.ok(await p.locator(`[data-card="${id}"] .card-value`).evaluate(el => el.scrollWidth <= el.clientWidth), id + ' main row fits')
    }
    assert.ok(await p.locator('[data-card^="disk-"] .card-unit').first().evaluate(el => el.getClientRects().length === 1), 'disk capacity stays on one line')
    // Touch has no hover: the menu button is always visible; the resize handle and the pointer hint are hidden
    assert.ok(await p.locator('[data-card="cpu"] .card-menu-btn').evaluate(el => parseFloat(getComputedStyle(el).opacity) > 0.5))
    assert.equal(await p.locator('[data-card="cpu"] .card-resize').evaluate(el => getComputedStyle(el).display), 'none')
    await p.locator('[data-card="cpu"] .card-menu-btn').tap()
    await p.locator('.card-menu-pop').waitFor()
    await p.locator('[data-card="cpu"] .card-menu-btn').tap()
    // The time presets scroll sideways on one line; the settings button stays on the first row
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

    // The expanded view fills the screen; scrolled to the end, the close button is still in the viewport
    await p.locator('[data-card="cpu"] .card-title').tap()
    const modal = p.locator('.modal')
    await modal.locator('.u-over').first().waitFor()
    await settle(p) // the full-screen sheet slides up from below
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
