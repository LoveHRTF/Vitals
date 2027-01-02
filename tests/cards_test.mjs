// The card lists of the three surfaces (Settings → Cards: dashboard / menu bar panel / floating window), and the
// floating window. The lists are independent. The dashboard list and the cards dragged on the dashboard are one order.
// Floating window (?gauge=1): one column of charts, by default power / frequency / temperature / CPU.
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
    // In a browser without Document Picture-in-Picture, a small window opens
    await page.evaluate(() => { delete window.documentPictureInPicture; Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true }) })
    const [popup] = await Promise.all([page.waitForEvent('popup'), buttons.first().click()])
    assert.equal(new URL(popup.url()).search, '', 'the floating window address has no parameter')
    await popup.waitForFunction(() => document.title.includes(' · ') && !document.title.startsWith('Vitals'))
    await popup.locator('.app.gauge [data-card="power"]').waitFor()
    await popup.close()
  }

  console.log('Three lists, their defaults')
  await openSettings()
  // The frequency row appears only after the sampler has its first reading (a second or two after the server starts)
  if (hasFreq) await row('main', 'freq').waitFor()
  assert.deepEqual(await page.locator('.card-list').evaluateAll(els => els.map(el => el.dataset.surface)), ['main', 'panel', 'gauge'])
  assert.deepEqual(await page.locator('.card-list-title').allTextContents(), ['Dashboard', 'Menu bar panel', 'Floating window'])
  {
    const main = await rows('main')
    const fixed = ['cpu', 'mem', 'gpu', 'power', 'temp', ...(hasFans ? ['fan'] : []), ...disks, 'net', 'proc', ...(hasFreq ? ['freq'] : [])]
    assert.deepEqual(main.filter(id => id !== 'battery'), fixed, 'the dashboard list is the built-in order, one row per disk')
    assert.deepEqual((await on('main')).filter(id => id !== 'battery'), fixed.filter(id => id !== 'freq'), 'everything but the frequency card is on')
    // In the panel and the floating window the disks share one card
    const panel = await rows('panel')
    assert.ok(panel.includes('disks') && !panel.some(id => id.startsWith('disk-')))
    assert.deepEqual((await on('panel')).includes('freq'), false)
    const gauge = await rows('gauge')
    const first = ['power', ...(hasFreq ? ['freq'] : []), 'temp', 'cpu']
    assert.deepEqual(gauge.slice(0, first.length), first, 'the floating window starts with power, frequency, temperature, CPU')
    assert.deepEqual(await on('gauge'), first, 'and shows only those')
    assert.ok(gauge.includes('disks') && gauge.includes('mem') && gauge.includes('net'))
  }
  for (const surface of ['main', 'panel', 'gauge']) {
    const first = list(surface).locator('.card-row').first()
    assert.equal(await first.locator('.card-row-grip').count(), 1)
    assert.equal(await first.locator('.toggle').count(), 1)
    assert.ok(await list(surface).evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${surface} list fits its column`)
  }

  console.log('Each list is independent')
  {
    // GPU off in the panel: only the panel's list changes
    const body = await saved(() => row('panel', 'gpu').locator('.toggle').click())
    assert.deepEqual(Object.keys(body).sort(), ['panel_hidden', 'panel_order'])
    assert.ok(body.panel_hidden.includes('gpu'))
    assert.equal(await row('panel', 'gpu').getAttribute('data-on'), 'false')
    assert.equal(await row('main', 'gpu').getAttribute('data-on'), 'true')
    const cfg = await config()
    assert.deepEqual([cfg.hidden_cards, cfg.card_order, cfg.gauge_order, cfg.gauge_hidden], [[], [], [], []], 'the other two lists are untouched')
  }
  {
    // Floating window: switch Memory on and drag it to the top
    await saved(() => row('gauge', 'mem').locator('.toggle').click())
    assert.equal(await row('gauge', 'mem').getAttribute('data-on'), 'true')
    await dragRow('gauge', 'mem', 'power')
    // Mid-drag: the row follows the pointer, the other rows make room, nothing is saved yet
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
    // Keyboard: arrow keys on the grip
    await row('panel', 'mem').locator('.card-row-grip').focus()
    const body = await saved(() => page.keyboard.press('ArrowUp'))
    assert.deepEqual(body.panel_order.slice(0, 2), ['mem', 'cpu'])
    assert.deepEqual((await rows('panel')).slice(0, 2), ['mem', 'cpu'])
    // The first row cannot go further up: nothing is saved
    await row('panel', 'mem').locator('.card-row-grip').focus()
    await page.keyboard.press('ArrowUp')
    await page.waitForTimeout(200)
    assert.deepEqual((await rows('panel')).slice(0, 2), ['mem', 'cpu'])
  }

  console.log('Dashboard list <-> dashboard, both ways')
  {
    // Network dragged to Memory's place in the list → Network comes before Memory on the dashboard
    await row('main', 'net').scrollIntoViewIfNeeded()
    await dragRow('main', 'net', 'mem')
    const body = await saved(() => page.mouse.up())
    assert.deepEqual(body.card_order.slice(0, 3), ['cpu', 'net', 'mem'])
    await openDashboard()
    assert.deepEqual((await cards()).slice(0, 3), ['cpu', 'net', 'mem'])
    // Temperature card dragged before the power card on the dashboard → the same order in the list; the hidden
    // frequency card keeps its place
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
    await page.waitForTimeout(450) // a click within 400 ms after a drag is swallowed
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
    // On the dashboard it is in the grid and can be sorted like any other card: move it to the top of the list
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
    await freq.scrollIntoViewIfNeeded()
    await freq.locator('.spark-line').first().waitFor()
    assert.match(await freq.locator('.card-value').textContent(), /\d\.\d\d\s*GHz/)
    assert.ok(await freq.locator('.spark-line').count() >= 1)
    const noGrip = await page.evaluate(() => [...document.querySelectorAll('.grid-item [data-card]')]
      .filter((card) => !card.querySelector('.card-resize')).map((card) => card.dataset.card))
    assert.deepEqual(noGrip, [], 'every card on the dashboard can be resized')
    await freq.locator('.card-resize').scrollIntoViewIfNeeded()
    const grip = await freq.locator('.card-resize').boundingBox()
    const item = await freq.boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + item.width * 0.9, grip.y + 4, { steps: 8 })
    await page.locator('.resize-guide').waitFor()
    await saved(() => page.mouse.up())
    assert.equal((await config()).card_sizes.freq, 1, 'dragging the grip to the right makes the frequency card wide')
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
    assert.deepEqual(await page.locator('.panel-foot .chip').allTextContents(), ['Open Vitals', 'Quit'])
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
        // The panel's layout: title row, reading row, then the chart
        rows: [...document.querySelectorAll('.grid-item .card')].map(card => {
          const [title, value, chart] = [box(card.querySelector('.card-head')), box(card.querySelector('.card-value')), box(card.querySelector('.spark, .card-charts'))]
          return { id: card.dataset.card, titleAbove: title.bottom <= value.top + 1, chartBelow: chart.top >= value.bottom - 1, chartHeight: Math.round(chart.height), inside: value.right <= box(card).right }
        }),
        readOnly: [...document.querySelectorAll('.card-menu, .card-resize')].filter(el => getComputedStyle(el).display !== 'none').length,
        foot: document.querySelectorAll('.panel-foot').length,
      }
    })
    assert.deepEqual(layout.classes, [true, 'app panel gauge'])
    assert.ok(layout.oneColumn && layout.stacked, `${theme}: cards are stacked in one column`)
    assert.ok(layout.heights.every(h => h >= 120 && h <= 150), `${theme}: compact cards (${layout.heights})`)
    assert.ok(layout.overflow <= 0, `${theme}: no horizontal overflow`)
    for (const r of layout.rows) {
      assert.ok(r.titleAbove && r.inside, `${theme}: ${r.id} title sits above the reading, as in the menu bar panel`)
      assert.ok(r.chartBelow && r.chartHeight >= 24, `${theme}: ${r.id} chart fills the rest of the card (${r.chartHeight}px)`)
    }
    assert.deepEqual([layout.readOnly, layout.foot], [0, 0])
    // Read-only: a click on a card does not expand it
    await page.locator('[data-card="power"]').click()
    assert.equal(await page.locator('.modal').count(), 0)
    // Top row: the Mac's name, back to the full window. CPU and memory are the cards below, so the
    // head no longer repeats them.
    const head = (await page.locator('.gauge-head .gauge-name').textContent()).trim()
    assert.ok(head.length > 0, 'the head names the Mac')
    assert.ok(!/CPU|MEM/.test(head), 'the head does not repeat the readings')
    assert.equal(await page.locator('.gauge-head .panel-summary').count(), 0)
    assert.equal(await page.locator('.gauge-head .gauge-full').getAttribute('aria-label'), 'Full window')
  }
  {
    // In a browser, "Full window" opens the dashboard in a new tab and closes the floating window
    const [full] = await Promise.all([page.context().waitForEvent('page'), page.locator('.gauge-full').click()])
    await full.locator('.topbar').waitFor()
    assert.equal(await full.locator('.app.gauge').count(), 0)
    await full.close()
    await page.goto('/')
    await page.locator('.topbar').waitFor()
  }

  console.log('Inside the app the buttons hand over to the native side')
  {
    const actions = []
    // In the app the native side intercepts these navigations and the page stays where it is. A 204 imitates that
    // (a browser also stays on the page after a 204).
    await page.route('**/__panel/**', route => { actions.push(new URL(route.request().url()).pathname); return route.fulfill({ status: 204 }) })
    await page.setViewportSize({ width: 1180, height: 820 })
    await page.goto('/?app=1')
    await page.locator('.topbar .gauge-btn').click()
    await page.waitForTimeout(200)
    assert.equal(await page.locator('.topbar').count(), 1, 'the page stays where it is')
    await page.goto('/?gauge=1&app=1')
    await page.locator('[data-card="power"] .spark-line').first().waitFor()
    // The floating window reports its content height to the native side (the window height follows the card count)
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
