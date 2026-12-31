// Menu bar panel (tray_popover in the settings): the same front end with ?panel=1. All cards are in one column and
// follow the current theme, with Open / Quit at the bottom. Cards cannot be dragged, resized or expanded.
// The switch is in Settings and is off by default.
import assert from 'node:assert/strict'
import { onTop, settle, withUi } from './ui_fixture.mjs'

await withUi(async page => {
  const config = async () => (await page.request.get('/api/v1/config')).json()
  assert.equal((await config()).tray_popover, false, 'the panel is off by default')

  await page.locator('.topbar .icon-btn').last().click()
  const row = page.locator('[data-section="appearance"] .switch-row').filter({ hasText: 'Menu bar panel' })
  await row.waitFor()
  const saved = page.waitForResponse(r => r.url().endsWith('/config') && r.request().method() === 'POST')
  await row.locator('.toggle').click()
  assert.deepEqual((await saved).request().postDataJSON(), { tray_popover: true })
  assert.equal((await config()).tray_popover, true)
  assert.equal(await row.locator('.toggle').getAttribute('aria-pressed'), 'true')
  // The web page has no place to change the theme (only the desktop app's menu does)
  assert.doesNotMatch(await page.locator('.main').textContent(), /Theme|Liquid Glass|Classic Metal|Skeuomorphic|界面风格|主题/)

  const actions = []
  const disks = (await (await page.request.get('/api/v1/snapshot')).json()).disk.devices.map(d => d.name)
  assert.ok(disks.length >= 1)
  for (const theme of ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink']) {
    // CPU in "per core, by type" mode: several charts stacked in one card, where the chart below is most likely to cover a tooltip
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
        // All disks share one card, one row per disk
        diskCards: document.querySelectorAll('[data-card="disks"]').length,
        diskRows: [...document.querySelectorAll('[data-card="disks"] .disk-row')].map(r => r.dataset.disk),
        perDisk: document.querySelectorAll('[data-card^="disk-"]').length,
        diskOverflow: [...document.querySelectorAll('.disk-line')].filter(l => l.scrollWidth > l.clientWidth + 0.5).length,
        // CPU's S / P / W / °C are on the same line as the big number: no item has its label and value stacked
        cpuStacked: [...document.querySelectorAll('[data-card="cpu"] .cluster-values > span, [data-card="cpu"] .inline-stats > span:not(.stats-dot)')]
          .filter(el => el.getBoundingClientRect().height > 24).length,
        cpuItems: document.querySelectorAll('[data-card="cpu"] .cluster-values > span').length,
      }
    })
    // Hover over a chart: the tooltip (time + readings) is fully on top, not covered by the chart or card below, and
    // stays inside the panel (the panel is narrow; near the right edge the tooltip flips to the left of the cursor)
    for (const chart of ['[data-card="cpu"] .card-chart:first-child .spark-plot', '[data-card="cpu"] .card-chart:last-child .spark-plot', '[data-card="mem"] .spark-plot', '[data-card="temp"] .spark-plot']) {
      const plot = page.locator(chart).first()
      await plot.scrollIntoViewIfNeeded()
      for (const at of [0.04, 0.5, 0.97]) {
        const box = await plot.boundingBox()
        // A scroll dismisses the tooltip (the point under the cursor changes), so move the mouse only after the scroll has stopped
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
    assert.deepEqual(got.chips, ['Open Vitals', 'Quit'])
    assert.match(got.summary, /^CPU \d+% · MEM [\d.]+ GB$/)
    assert.equal(await page.locator('.topbar').count(), 0)
    assert.equal(await page.locator('.card-menu-btn').first().isVisible(), false)
    assert.equal(await page.locator('.card-resize').first().isVisible(), false)

    // A click does not expand a card; a drag does not move it
    await page.locator('[data-card="cpu"] .card-value').click()
    assert.equal(await page.locator('.modal').count(), 0, `${theme}: cards do not expand in the panel`)
    const box = await page.locator('[data-card="cpu"]').boundingBox()
    await page.mouse.move(box.x + 60, box.y + 20)
    await page.mouse.down()
    await page.mouse.move(box.x + 90, box.y + 200, { steps: 6 })
    assert.equal(await page.locator('.grid-item.dragging').count(), 0, `${theme}: cards cannot be dragged in the panel`)
    await page.mouse.up()
  }

  // Open and Quit are each one navigation that the native shell intercepts (a route stands in for the shell here)
  await page.route('**/__panel/*', route => { actions.push(new URL(route.request().url()).pathname); return route.fulfill({ status: 204 }) })
  for (const chip of await page.locator('.panel-foot .chip').all()) await chip.click()
  await page.waitForFunction(() => true)
  assert.deepEqual(actions, ['/__panel/open', '/__panel/quit'])

  assert.ok((await page.request.post('/api/v1/config', { data: { language: 'zh' } })).ok())
  await page.goto('/?panel=1')
  await page.locator('.panel-foot .chip').first().waitFor()
  assert.deepEqual(await page.locator('.panel-foot .chip').allTextContents(), ['打开 Vitals', '退出'])
  console.log('Menu bar panel passed')
})
