// Checks the cards against real readings from this machine. Config, annotations and history are written only to the
// temporary test instance.
import assert from 'node:assert/strict'
import { settle, withUi, menuOnTop } from './ui_fixture.mjs'

await withUi(async page => {
  const card = id => page.locator(`[data-card="${id}"]`)
  // Right after a range change the charts fetch again, and that takes longer on a busy machine. Wait for a chart to draw
  // before counting its elements
  const countOf = async (locator, want, what) => {
    for (let i = 0; i < 50 && await locator.count() !== want; i++) await page.waitForTimeout(100)
    assert.equal(await locator.count(), want, what)
  }
  const ids = () => page.locator('[data-card]').evaluateAll(cs => cs.map(c => c.dataset.card))
  const sub = id => card(id).locator('.card-sub').textContent()
  const about = page.getByTitle('设置', { exact: true })
  const menu = async id => {
    await card(id).hover()
    await card(id).locator('.card-menu-btn').click()
    const pop = page.locator('.card-menu-pop')
    await pop.waitFor()
    await settle(page)
    // The menu is on top of the charts and the card content: not covered, and not clipped by the card (it is rendered under <body>)
    assert.deepEqual(await menuOnTop(page), { covered: [], inView: true, whole: true, readable: true, parent: 'BODY' }, `${id}: card menu is on top`)
    return pop
  }
  const save = async action => {
    const response = page.waitForResponse(r => r.url().endsWith('/config') && r.request().method() === 'POST')
    await action()
    assert.ok((await response).ok())
  }
  const get = async path => {
    const res = await page.request.get('/api/v1/' + path)
    assert.ok(res.ok(), path)
    return res.json()
  }
  const reload = async () => {
    await page.reload()
    await card('cpu').locator('.spark-plot path').first().waitFor()
    await settle(page)
  }
  const modal = page.locator('.modal')
  const close = () => modal.locator('.close-row .win-close').click()
  const cpu = card('cpu')
  const temp = card('temp')
  const tier = (id, size) => page.locator(`.grid-item.size-${size} [data-card="${id}"]`)

  console.log('English defaults, time range and language switching')
  assert.equal((await get('config')).language, 'en')
  assert.equal(await page.locator('.time-presets .active').textContent(), '5m')
  assert.equal(await page.getByText('Live', {exact:true}).count(), 0)
  assert.deepEqual(await page.locator('.topbar .icon-btn').evaluateAll(bs => bs.map(b => b.title)), ['Floating window', 'Settings'])
  assert.equal((await page.request.get('/api/v1/hub/hosts')).status(), 404)
  assert.match(await card('mem').locator('.card-title').textContent(), /^Unified memory(?: · .+)?$/)
  await cpu.locator('.card-title').click()
  const link = new URL(await modal.getByText('Export JSON').getAttribute('href'), page.url())
  assert.equal(Number(link.searchParams.get('to')) - Number(link.searchParams.get('from')), 300)
  assert.ok((await page.request.post('/api/v1/config', { data: {language: 'zh'} })).ok())
  await page.evaluate(() => window.dispatchEvent(new Event('vitals-config')))
  await page.locator('html[lang="zh-CN"]').waitFor()
  await modal.getByText('导出 JSON').waitFor()
  await modal.getByText('利用率', {exact:true}).waitFor()
  await close()
  assert.equal(await page.locator('.time-presets .active').textContent(), '5m')
  // Custom: a click selects it. The button is highlighted, the inputs appear and take focus, and the range is fixed at
  // the moment of the click
  await page.locator('.time-presets button').last().click()
  assert.equal(await page.locator('.time-presets .active').textContent(), '自定义')
  assert.equal(await page.locator('.time-presets .active').count(), 1)
  await page.locator('.custom-range input').first().waitFor()
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.custom-range input')), true)
  const frozen = await page.locator('.custom-range input').first().inputValue()
  await page.locator('.custom-range input').first().fill('2026-12-29T10:00')
  assert.equal(await page.locator('.time-presets .active').textContent(), '自定义')
  assert.notEqual(await page.locator('.custom-range input').first().inputValue(), frozen)
  await page.locator('.time-presets button').first().click()
  assert.equal(await page.locator('.time-presets .active').textContent(), '5m')
  assert.equal(await page.locator('.custom-range').count(), 0)
  await reload()
  assert.match(await card('mem').locator('.card-title').textContent(), /^统一内存(?: · .+)?$/)
  console.log('Current data, hardware and layout')
  const line = cpu.locator('.spark-plot path[fill="none"]').first()
  const initial = await line.getAttribute('d')
  await page.waitForFunction(d => {
    const current = document.querySelector('[data-card="cpu"] .spark-plot path[fill="none"]')?.getAttribute('d')
    return current && current !== d
  }, initial)
  const s = await get('snapshot')
  const disks = s.disk.devices
  assert.ok(disks.length > 0)
  const expected = ['cpu', 'mem', 'gpu', 'power', 'temp', ...(s.fans.length ? ['fan'] : []),
    ...disks.map(d => 'disk-' + d.name), 'net', ...(s.battery ? ['battery'] : []), 'proc']
  assert.deepEqual(await ids(), expected)
  assert.deepEqual(await page.locator('.topbar .icon-btn').evaluateAll(bs => bs.map(b => b.title)), ['悬浮窗', '设置'])
  assert.equal(await page.locator('.live-badge, .core-strip').count(), 0)
  assert.doesNotMatch(await page.locator('body').textContent(), /需 powermetrics|未授权SSID|台式机/)
  assert.ok(await page.locator('.time-presets').isVisible())
  const gpu = await card('gpu').boundingBox()
  for (const id of ['cpu', 'mem', 'gpu']) {
    assert.ok(await tier(id, 'big').isVisible())
    assert.equal((await card(id).boundingBox()).width, gpu.width)
  }
  assert.ok(gpu.width > 500)
  // Main cards use the disk's type scale even when the card spans two columns.
  const mismatches = await page.evaluate(() => {
    const disk = document.querySelector('[data-card^="disk-"]')
    const errors = []
    for (const [ref, selectors] of [
      ['.card-title', '.card-title'], ['.card-value', '.card-value, .reading-number'],
      ['.card-unit', '.card-unit, .reading-unit'], ['.card-sub', '.card-sub'],
      ['.card-value-meta', '.cluster-values, .inline-stats, .reading-label, .airflow-values'],
    ]) {
      const source = disk.querySelector(ref)
      if (!source) continue
      const expected = getComputedStyle(source).fontSize
      for (const el of document.querySelectorAll(selectors)) {
        if (getComputedStyle(el).fontSize !== expected) errors.push([el.closest('.card').dataset.card, el.className, expected, getComputedStyle(el).fontSize])
      }
    }
    return errors
  })
  assert.deepEqual(mismatches, [])
  for (const id of ['power', 'temp', 'proc', ...(s.fans.length ? ['fan'] : [])]) {
    const box = await card(id).boundingBox()
    assert.equal(box.height, gpu.height)
    if (['power', 'temp'].includes(id)) assert.equal(box.y, gpu.y)
  }
  assert.ok(await page.locator('.card-sub').evaluateAll(els => els.every(el => getComputedStyle(el).whiteSpace === 'nowrap')))
  assert.doesNotMatch(await sub('cpu'), /load/i)
  assert.doesNotMatch(await sub('cpu'), /^\d+\.\d+ ·/, 'no load figure')
  if (s.cpu.freq_p_mhz != null) assert.match(await sub('cpu'), /\d+\.\d+ GHz/)
  if (s.cpu.proc_count) assert.match(await sub('cpu'), /\d+ 进程 \/ \d+ 线程/)
  assert.ok(await card('mem').locator('.mem-bar > span').count() >= 3)
  console.log('Single-row readings and temperature details')
  const checkReadings = async (id, labels) => {
    const row = card(id).locator('.card-value')
    if (id === 'temp') {
      assert.ok(!/°C|\(/.test(await card(id).locator('.card-title').textContent()), 'temperature title must not carry a unit')
      assert.deepEqual(await row.locator('.reading-unit').allTextContents(), (await row.locator('.reading-number').allTextContents()).filter(t => !t.includes('—')).map(() => '°C'))
    }
    assert.deepEqual(await row.locator('.reading-label').allTextContents(), labels)
    assert.equal(await row.locator('.reading-sep').count(), 0, 'no separator dot between readings')
    assert.ok(!(await row.locator('.readings').textContent()).includes('·'))
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth), id + ' must not overflow')
    assert.ok(await row.evaluate(el => {
      const cells = [...el.querySelectorAll('.reading-number')]
      const bottom = cells[0].getBoundingClientRect().bottom
      return cells.every(c => c.textContent && c.scrollWidth <= c.clientWidth + 1 &&
        Math.abs(c.getBoundingClientRect().bottom - bottom) < 1)
    }), id + ' readings must fit on one line')
  }
  const clusters = cpu.locator('.cluster-values > span')
  const types = [...s.device.core_types].sort((a, b) => a.level - b.level)
  assert.equal(await clusters.count(), types.length)
  for (const [i, type] of types.entries()) {
    assert.match(await clusters.nth(i).textContent(), new RegExp(type.label + ' [0-9]+%'))
  }
  assert.doesNotMatch(await sub('cpu'), /集群| W|°C/)
  assert.equal(await sub('gpu'), '')
  assert.doesNotMatch(await sub('temp'), /CPU|GPU|NAND|盘温|风道/)
  const checkSecondary = async id => {
    const row = card(id).locator('.card-value')
    assert.ok(await row.evaluate(el => {
      const meta = el.lastElementChild
      if (!meta?.matches('.inline-stats, .airflow-values')) return false
      if (meta.matches('.inline-stats')) {
        const spans = [...meta.querySelectorAll('span')]
        const top = spans[0].getBoundingClientRect().top
        if (!spans.every(span => {
          const rect = span.getBoundingClientRect()
          return rect.width > 0 && Math.abs(rect.top - top) < 1
        })) return false
      }
      if (meta.matches('.airflow-values')) {
        const labels = [...meta.querySelectorAll('.airflow-label')]
        const top = labels[0].getBoundingClientRect().top
        if (!labels.every(label => {
          const name = label.getBoundingClientRect()
          const value = label.nextElementSibling.getBoundingClientRect()
          return name.top === top && value.top === top && value.left >= name.right
        })) return false
      }
      const style = getComputedStyle(meta)
      return el.scrollWidth <= el.clientWidth && style.fontSize === '13px' &&
        style.color === getComputedStyle(el.nextElementSibling).color &&
        Math.abs(meta.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom) < 8
    }), id + ' secondary readings must fit at the end of the main row')
  }
  const checkPower = async label => {
    // The unit follows the main reading (as on the CPU and memory cards); it is not in the title
    const title = await card('power').locator('.card-title').textContent()
    assert.ok(title.includes(label))
    assert.ok(!/\(W\)|°C/.test(title), 'power title must not carry a unit: ' + title)
    assert.equal(await card('power').locator('.card-value > .card-unit').textContent(), 'W')
    const row = card('power').locator('.card-value')
    assert.deepEqual(await row.locator('.power-values > span > span:first-child').allTextContents(), ['CPU', 'GPU', 'ANE'])
    assert.ok(await row.evaluate(el => {
      const meta = el.querySelector('.cluster-values')
      return el.scrollWidth <= el.clientWidth && getComputedStyle(meta).color !== getComputedStyle(el).color &&
        parseFloat(getComputedStyle(meta).fontSize) < parseFloat(getComputedStyle(el).fontSize)
    }), 'secondary power readings must fit')
  }
  assert.equal(await sub('power'), '')
  if (s.fans.length) assert.equal(await sub('fan'), '')
  for (const width of [905, 1180, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const soc = s.cpu.board_w == null && (s.cpu.package_w != null || s.gpu.power_w != null)
    await checkPower(soc ? 'SoC' : '整机')
    await checkReadings('temp', ['CPU', 'GPU'])
    if (s.cpu.package_w != null || s.cpu.temp_c != null) await checkSecondary('cpu')
    if (s.gpu.power_w != null || s.gpu.temp_c != null) await checkSecondary('gpu')
    if (s.temps.some(t => t.group === 'airflow')) await checkSecondary('temp')
    if (s.fans.length) await checkReadings('fan', s.fans.map(f => f.name))
    assert.ok(await cpu.locator('.card-value').evaluate(row => {
      const meta = row.querySelector('.cluster-values')
      return row.scrollWidth <= row.clientWidth && meta.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom &&
        parseFloat(getComputedStyle(meta).fontSize) < parseFloat(getComputedStyle(row).fontSize)
    }))
  }
  // One-column cards must keep the same inline units and separator as the wide cards.
  await page.request.post('/api/v1/config', { data: { card_sizes: { gpu: 0, cpu: 0 } } })
  await reload()
  await tier('gpu', 'small').waitFor()
  for (const id of ['cpu', 'gpu']) {
    if (await card(id).locator('.inline-stats').count()) await checkSecondary(id)
  }
  await page.request.post('/api/v1/config', { data: { card_sizes: {} } })
  await reload()
  if (s.fans.length) {
    const paths = card('fan').locator('.spark-plot path[fill="none"][d]:not([d=""])')
    assert.equal(await paths.count(), s.fans.length)
    assert.equal(new Set(await paths.evaluateAll(els => els.map(el => el.getAttribute('stroke')))).size, s.fans.length)
    await card('fan').click()
    await modal.locator('.uplot-wrap canvas').first().waitFor()
    assert.deepEqual(await modal.locator('.legend-row > span > b:first-child').allTextContents(), s.fans.map(f => f.name))
    const url = await modal.getByText('导出 JSON').getAttribute('href')
    const { series } = await (await page.request.get(url)).json()
    for (const fan of s.fans) {
      const name = 'fan.' + fan.name.split(' ')[1] + '.rpm'
      assert.ok(s.history.series[name].some(Number.isFinite))
      assert.ok(series[name].some(([, value]) => Number.isFinite(value)))
    }
    await close()
    await page.locator('.time-presets').getByText('5m', { exact: true }).click()
  }
  if (s.battery?.health_pct != null) assert.match(await sub('battery'), /健康 \d+%/)
  for (const id of ['cpu', 'mem', ...(s.gpu.util != null ? ['gpu'] : []), ...(s.battery?.pct != null ? ['battery'] : [])]) {
    // In the first seconds after the server starts the GPU does not have two valid points yet: wait for the chart
    const labels = await card(id).locator('.spark-yaxis:has(span)').evaluate(axis =>
      [...axis.querySelectorAll('span')].map(span => span.textContent))
    assert.deepEqual(labels, id === 'mem' ? [s.mem.total_gb.toFixed(1) + ' GB', '0.0 GB'] : ['100%', '0%'], id)
    await countOf(card(id).locator('svg g line'), 6, id + ': grid lines')
    await countOf(card(id).locator('svg g line[stroke-dasharray]'), 4, id + ': dashed grid lines')
  }
  if (s.gpu.util != null) {
    await card('gpu').click()
    const usage = modal.locator('.chart-block').first()
    await usage.locator('canvas').waitFor()
    await usage.locator('.legend-row').getByText(/%/).first().waitFor()
    const stats = (await usage.locator('.legend-row').textContent()).match(/[0-9.]+%/g)
    assert.equal(stats.length, 3)
    assert.ok(stats.every(v => parseFloat(v) <= 100))
    await close()
    await page.locator('.time-presets').getByText('5m', { exact: true }).click()
  }
  if (s.cpu.temp_c != null) {
    await countOf(temp.locator('.spark-plot path[fill="none"]'), s.gpu.temp_c != null ? 2 : 1, 'temperature lines')
  }

  console.log('Network, processes, exports and per-disk SMART')
  const net = await sub('net')
  assert.match(net, /↑ 发送/)
  if (s.wifi) assert.match(net, /Wi-Fi/)
  if (s.tcp_established) assert.match(net, /TCP \d+/)
  assert.ok((net.match(/en\d+/g) || []).length <= 3)
  await card('net').click()
  if (Object.keys(s.net).length) {
    await modal.locator('.proc-table tbody tr').first().waitFor()
    assert.match(await modal.textContent(), /各网络接口/)
  } else await modal.getByText('暂无接口数据').waitFor()
  await close()
  await card('proc').click()
  await modal.locator('.proc-table tbody tr').first().waitFor()
  for (const format of ['CSV', 'JSON']) {
    const url = await modal.getByText('导出 ' + format).getAttribute('href')
    const res = await page.request.get(url)
    assert.ok(res.ok())
    if (format === 'CSV') assert.match(await res.text(), /^ts,.*cpu\.util/)
    else assert.ok((await res.json()).series['cpu.util'].length)
  }
  await close()
  // SMART and capacity arrive asynchronously: check the fields that the snapshot has, and allow enclosures without SMART.
  const snapshot = await get('snapshot')
  // Wait until the front end has the same metadata as the API, so the check does not land between two polls.
  await page.waitForFunction(devices => devices.every(d => {
    const el = document.querySelector(`[data-card="disk-${d.name}"]`)
    return el && (!d.display_name || el.querySelector('.card-title').textContent.includes(d.display_name))
      && (d.free_gb == null || el.querySelector('.card-value').textContent.includes('可用'))
  }), snapshot.disk.devices)
  for (const d of snapshot.disk.devices) {
    const c = card('disk-' + d.name)
    const ssd = snapshot.ssds.find(x => x.bsd === d.name)
    const title = await c.locator('.card-title').textContent()
    const parts = title.split(' · ')
    assert.equal(parts.filter(x => x === d.name).length, 1)
    if (d.display_name) assert.ok(parts.includes(d.display_name), title)
    if (d.external) assert.equal(parts.at(-1), '外置')
    if (ssd?.model) assert.ok(parts.includes(ssd.model), title)
    const value = await c.locator('.card-value').textContent()
    if (d.size_gb) assert.match(value, /GB|TB/)
    if (d.free_gb != null) assert.match(value, /可用/)
    if (ssd?.life_pct != null) assert.match(value, /健康 \d+%/)
    if (ssd?.temp_c != null) assert.match(value, /°C/)
    const detail = await c.locator('.card-sub').textContent()
    assert.match(detail, /↓.*↑/)
    if (ssd?.tb_written != null) assert.match(detail, /已写 .* TB/)
    await c.locator('.card-title').click()
    await modal.getByText('容量（' + d.name + '）').waitFor()
    await modal.locator('.uplot-wrap canvas').first().waitFor()
    if (ssd) {
      assert.equal(ssd.report, undefined)
      const report = await get('smart/' + d.name)
      const details = modal.locator('.smart-details')
      await details.locator('summary').waitFor()
      assert.ok((await details.locator('.section-title').first().textContent()).includes(d.name))
      assert.equal(await details.locator('tbody tr').count(), report.ata_smart_attributes?.table?.length ?? 0)
      if (report.nvme_smart_health_information_log) await details.getByText('NVMe 健康日志').waitFor()
      await details.locator('summary').click()
      assert.deepEqual(JSON.parse(await details.locator('pre').innerText()), report)
    } else await modal.getByText(/暂无 SMART 数据/).waitFor()
    await close()
  }

  console.log('Settings, persistence and custom cards')
  await about.click()
  const settings = page.locator('.about-grid')
  assert.doesNotMatch(await settings.textContent(), /温度阈值|Webhook|Bark|ntfy|静默|事件列表/)
  await settings.getByText(/特权助手/).first().waitFor()
  const helper = await get('helper/status')
  for (const key of ['socket', 'installed']) assert.equal(typeof helper[key], 'boolean')
  const days = settings.locator('.kv').filter({ hasText: '日志保留时长' }).locator('input')
  const checkDays = async value => {
    await page.waitForFunction(() => document.querySelector('.about-grid input[min="1"]')?.value)
    assert.equal(await days.inputValue(), value)
  }
  await checkDays('7')
  await days.fill('3')
  await save(() => days.blur())
  assert.equal((await get('config')).log_retention_days, 3)
  const toggle = name => save(() => settings.locator('.switch-row').filter({ hasText: name }).locator('.toggle').click())
  // Settings sections: appearance and menu bar have their own section, apart from "Service and access". Switch names are
  // nouns, not sentences
  const section = name => settings.locator(`[data-section="${name}"]`)
  assert.deepEqual(await section('appearance').locator('.switch-row > span:first-child').allTextContents(), ['明暗跟随系统', 'Dock 图标', '菜单栏读数', '菜单栏面板'])
  assert.deepEqual(await section('service').locator('.switch-row > span:first-child').allTextContents(), ['局域网访问'])
  for (const name of ['appearance', 'service']) assert.doesNotMatch(await section(name).textContent(), /顶栏|工具栏|托盘|时间控件/)
  // "This Mac" does not list Time Machine backups or USB devices
  assert.doesNotMatch(await section('mac').textContent(), /Time Machine|USB|备份/)
  await toggle('菜单栏读数')
  await save(() => settings.locator('[data-series="cpu.load1"]').click())
  await reload()
  await card('custom-cpu.load1').waitFor()
  // The time control has no switch: it is always shown
  await page.locator('.time-presets').waitFor()
  await about.click()
  await checkDays('3')
  assert.equal(await settings.locator('.switch-row').filter({ hasText: '菜单栏读数' }).locator('.toggle').getAttribute('aria-pressed'), 'true')
  await save(() => settings.locator('[data-series="cpu.load1"]').click())
  await about.click()
  await page.locator('.time-presets').waitFor()
  assert.equal(await card('custom-cpu.load1').count(), 0)

  console.log('Card management, drag, resize')
  // Cards have no "hide" item: only the CPU card has a menu (display mode), and the others have no menu button
  assert.equal(await temp.locator('.card-menu').count(), 0)
  assert.doesNotMatch(await (await menu('cpu')).textContent(), /隐藏|上移|下移/)
  await page.mouse.click(5, 300)
  // The Dashboard list under Settings → Cards switches cards on and off (cards_test covers the three lists)
  await about.click()
  const rows = section('cards').locator('[data-surface="main"] .card-row')
  const chip = id => section('cards').locator(`[data-surface="main"] [data-card-id="${id}"] .toggle`)
  assert.ok(await rows.count() >= 7, 'every dashboard card is listed')
  assert.equal(await chip('temp').getAttribute('aria-pressed'), 'true')
  await save(() => chip('temp').click())
  assert.ok((await get('config')).hidden_cards.includes('temp'))
  assert.equal(await chip('temp').getAttribute('aria-pressed'), 'false')
  await about.click()
  await card('cpu').waitFor()
  assert.equal(await temp.count(), 0)
  assert.equal(await page.getByText(/张卡已隐藏|全部恢复/).count(), 0)
  await about.click()
  await save(() => chip('temp').click())
  assert.ok(!(await get('config')).hidden_cards.includes('temp'))
  await about.click()
  await tier('temp', 'small').waitFor()
  // Two adjacent fixed cards: with several external disks attached, a drag could otherwise start outside the viewport.
  await temp.scrollIntoViewIfNeeded()
  await settle(page)
  const src = await temp.boundingBox()
  const dst = await card('power').boundingBox()
  // Record where every card appears on each frame. A card that makes way may only slide, never jump (even when a second
  // swap starts before the first has finished), and must not replay its entrance animation (opacity stays 1)
  await page.evaluate(() => {
    const seen = new Map()
    window.__motion = { speed: 0, faded: [], stop: false }
    const tick = now => {
      for (const card of document.querySelectorAll('.grid-item:not(.dragging) > [data-card]')) {
        const r = card.getBoundingClientRect()
        const last = seen.get(card)
        // On release the dragged card drops from the hand into its slot; it is not a card that "makes way"
        if (last && last.dragging === false && now > last.now) window.__motion.speed = Math.max(window.__motion.speed, Math.hypot(r.left - last.x, r.top - last.y) / (now - last.now))
        if (Number(getComputedStyle(card).opacity) < 0.99) window.__motion.faded.push(card.dataset.card)
        seen.set(card, { x: r.left, y: r.top, now, dragging: false })
      }
      for (const card of document.querySelectorAll('.grid-item.dragging > [data-card]')) seen.delete(card)
      if (!window.__motion.stop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.mouse.move(src.x + 40, src.y + 16)
  await page.mouse.down()
  await page.mouse.move(src.x + 80, src.y + 16, { steps: 5 })
  // The card lifts and follows the cursor; its old slot stays as the drop target
  await page.locator('.grid-item.dragging > .card[style*="translate"]').waitFor()
  const before = await ids()
  assert.ok(before.indexOf('temp') > before.indexOf('power'))
  await page.mouse.move(dst.x + 50, dst.y + 50, { steps: 8 })
  // Cursor over the power card: before release the two cards have already swapped, and the power card slides out of the way
  await page.waitForFunction(() => {
    const order = [...document.querySelectorAll('[data-card]')].map(c => c.dataset.card)
    return order.indexOf('temp') === order.indexOf('power') - 1
  })
  // Making way is a spring animation (Web Animations), not a jump
  await page.waitForFunction(() => document.querySelector('[data-card="power"]').closest('.grid-item').getAnimations().some(a => a.id === 'reflow'))
  // The lifted card follows to the cursor with a little inertia (it does not jump with the grid) and straightens at rest
  await page.waitForFunction(([x, y]) => {
    const card = document.querySelector('[data-card="temp"]')
    const r = card.getBoundingClientRect()
    return Math.abs(r.left + 40 - x) < 8 && Math.abs(r.top + 16 - y) < 8 && /rotate\(-?0\.[01]\ddeg\)/.test(card.style.transform)
  }, [dst.x + 50, dst.y + 50])
  await page.waitForFunction(() => !document.querySelector('[data-card="power"]').closest('.grid-item').getAnimations().some(a => a.id === 'reflow'))
  assert.equal(await card('power').evaluate(el => getComputedStyle(el.closest('.grid-item')).transform), 'none', 'cards rest exactly in their slots after making way')
  // Swap back and forth twice more before the cards settle: each move continues from where the card is at that moment
  for (const x of [src.x + 60, dst.x + 50, src.x + 60, dst.x + 50]) {
    await page.mouse.move(x, dst.y + 50, { steps: 6 })
    await page.waitForTimeout(120)
  }
  await page.waitForFunction(() => {
    const order = [...document.querySelectorAll('[data-card]')].map(c => c.dataset.card)
    return order.indexOf('temp') === order.indexOf('power') - 1
  })
  await save(() => page.mouse.up())
  // Release: the card springs into its slot (no jump) and no offset is left behind
  assert.ok(await temp.evaluate(el => el.getAnimations().some(a => a.id === 'land')), 'the dropped card springs into its slot')
  await page.waitForFunction(() => document.querySelector('[data-card="temp"]').getAnimations().every(a => a.id !== 'land'))
  assert.deepEqual(await temp.evaluate(el => [el.style.transform, getComputedStyle(el).transform, el.closest('.grid-item').style.zIndex]), ['', 'none', ''])
  await settle(page)
  {
    const motion = await page.evaluate(() => { window.__motion.stop = true; return window.__motion })
    // A spring peaks at about 2 px/ms; a jump of one card slot (≥ 280 px in one frame) is 15 px/ms or more
    assert.ok(motion.speed > 0.2 && motion.speed < 7, `cards slide out of the way without jumping (peak ${motion.speed.toFixed(2)} px/ms)`)
    assert.deepEqual(motion.faded, [], 'no card replays its entrance animation while making way')
  }
  await page.locator('.grid-item.dragging').waitFor({ state: 'detached' })
  const order = await ids()
  assert.equal(order.indexOf('temp'), order.indexOf('power') - 1)
  assert.deepEqual((await get('config')).card_order.filter(id => id === 'temp' || id === 'power'), ['temp', 'power'])
  // Esc cancels: the order goes back and nothing is saved
  {
    const from = await temp.boundingBox()
    const to = await card('gpu').boundingBox()
    await page.mouse.move(from.x + 40, from.y + 16)
    await page.mouse.down()
    await page.mouse.move(from.x + 70, from.y + 16, { steps: 4 })
    await page.locator('.grid-item.dragging').waitFor()
    await page.mouse.move(to.x + 60, to.y + 60, { steps: 8 })
    await page.waitForFunction(() => {
      const order = [...document.querySelectorAll('[data-card]')].map(c => c.dataset.card)
      return order.indexOf('temp') < order.indexOf('gpu') + 1 && order.indexOf('temp') !== order.indexOf('power') - 1
    })
    await page.keyboard.press('Escape')
    await page.locator('.grid-item.dragging').waitFor({ state: 'detached' })
    await page.mouse.up()
    assert.deepEqual(await ids(), order)
    await page.waitForTimeout(450) // a click shortly after a drag ends is swallowed
  }
  await reload()
  assert.deepEqual(await ids(), order)
  const resize = async (delta, size) => {
    const handle = temp.locator('.card-resize')
    await handle.scrollIntoViewIfNeeded()
    const h = await handle.boundingBox()
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await page.mouse.down()
    await page.mouse.move(h.x + delta, h.y + delta, { steps: 8 })
    await page.locator('.resize-guide').waitFor()
    assert.match(await page.locator('.resize-tip').textContent(), /小|大|特大/)
    const preview = await temp.evaluate(el => parseFloat(el.style.height))
    assert.ok(preview >= 200 && preview < 420)
    await save(() => page.mouse.up())
    await tier('temp', size).waitFor()
    assert.equal(await page.locator('.resize-guide, .resize-tip').count(), 0)
  }
  await resize(160, 'tall')
  // A size change is a spring animation too: from the hand-held size to the tier size
  await page.waitForFunction(() => document.querySelector('[data-card="temp"]').closest('.grid-item').getAnimations().some(a => a.id === 'reflow'))
  assert.equal(await temp.evaluate(el => el.style.width + el.style.height), '', 'the hand-held size is released once the new size applies')
  await reload()
  await tier('temp', 'tall').waitFor()
  // On reload the layout uses a FLIP scale transition: wait for the rendered height to settle.
  await page.waitForFunction(h => document.querySelector('[data-card="temp"]')?.getBoundingClientRect().height > h * 1.7, gpu.height)
  if (s.temps.some(t => t.group === 'airflow')) {
    await checkSecondary('temp')
    assert.match(await temp.locator('.airflow-values').innerText(), /[前后]风道 \d+\.\d/)
  }
  await resize(-220, 'small')
  await reload() // checks that the size persists, and leaves the 400 ms click guard that follows a drag
  await tier('temp', 'small').waitFor()

  console.log('CPU modes', s.device.core_types)
  const groups = s.device.core_types.filter(g => g.count > 0).sort((a, b) => a.level - b.level)
  const n = s.cpu.per_core.length
  assert.equal(groups.reduce((sum, g) => sum + g.count, 0), n)
  const setMode = async label => {
    const pop = await menu('cpu')
    // Menu items are names only, with no explanation in brackets
    assert.deepEqual((await pop.locator('button').allTextContents()).map(t => t.replace('✓', '')), ['总利用率', '分核心类型', '逐核心·分类型', '逐核心·全部'])
    assert.notEqual(await pop.evaluate(el => getComputedStyle(el).backdropFilter), 'none')
    await save(() => pop.getByText(label, { exact: false }).click())
  }
  // The charts are always stacked, at single and double height alike; only the height of each chart differs
  const checkCharts = async counts => {
    await page.waitForFunction(counts => {
      const charts = [...document.querySelectorAll('[data-card="cpu"] .card-chart')]
      const box = c => c.getBoundingClientRect()
      return charts.length === counts.length && charts.every((c, i) =>
        c.querySelectorAll('.spark-plot path[fill="none"][d]:not([d=""])').length === counts[i] &&
        (!i || (box(c).top >= box(charts[i - 1]).bottom - 1 && Math.abs(box(c).left - box(charts[0]).left) < 1 && Math.abs(box(c).width - box(charts[0]).width) < 1)))
    }, counts)
  }
  const axes = () => cpu.locator('.spark-yaxis').evaluateAll(els => els.filter(el => el.getBoundingClientRect().width > 0).length)
  const setSize = async size => {
    assert.ok((await page.request.post('/api/v1/config', { data: { card_sizes: { cpu: size } } })).ok())
    await page.evaluate(() => window.dispatchEvent(new Event('vitals-config')))
  }
  // "By core type" and "per core, by type" also work at single height, with the same layout as at double height:
  // stacked, each chart with its own y-axis, only shorter
  const fitsCard = () => page.evaluate(() => {
    const v = document.querySelector('[data-card="cpu"] .card-charts')
    const labels = [...v.querySelectorAll('.spark-yaxis span')].map(el => el.getBoundingClientRect()).filter(r => r.width > 0)
    const clash = labels.some((a, i) => labels.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom - 1 && b.top < a.bottom - 1))
    return [v.scrollWidth <= v.clientWidth + 1, v.scrollHeight <= v.clientHeight + 1, clash]
  })
  await setMode('分核心类型')
  await tier('cpu', 'big').waitFor()
  await checkCharts(groups.map(() => 1))
  assert.equal((await cpu.boundingBox()).height, gpu.height, 'by core type keeps the single height')
  assert.equal(await axes(), groups.length, 'every chart keeps its own axis at single height')
  assert.deepEqual(await fitsCard(), [true, true, false], 'stacked charts fit the single-height card and their axis labels do not collide')
  await setMode('逐核心·分类型')
  await tier('cpu', 'big').waitFor()
  await checkCharts(groups.map(g => g.count))
  assert.equal((await cpu.boundingBox()).height, gpu.height)
  assert.deepEqual(await fitsCard(), [true, true, false])
  const shortChart = (await cpu.locator('.card-chart').first().boundingBox()).height
  // Double height: the same layout with taller charts
  await setSize(2)
  await tier('cpu', 'tall').waitFor()
  await checkCharts(groups.map(g => g.count))
  await page.waitForFunction(h => document.querySelector('[data-card="cpu"] .card-chart').getBoundingClientRect().height > h * 2, shortChart)
  await page.waitForFunction(() => document.querySelector('[data-card="cpu"] .card-charts').getBoundingClientRect().height > 250)
  assert.equal(await axes(), groups.length)
  await setSize(1)
  await tier('cpu', 'big').waitFor()
  // "Per core, all": one row per core, fixed double height
  await setMode('逐核心·全部')
  await tier('cpu', 'tall').waitFor()
  await checkCharts(Array(n).fill(1))
  assert.equal(await cpu.locator('.spark-yaxis').count(), 0)
  await page.waitForFunction(h => document.querySelector('[data-card="cpu"]').getBoundingClientRect().height > h * 1.9, gpu.height)
  assert.equal(await cpu.locator('.card-charts.compact').evaluate(el => getComputedStyle(el).overflowY), 'auto')
  await reload()
  await checkCharts(Array(n).fill(1))
  await setMode('总利用率')
  await tier('cpu', 'big').waitFor()
  await cpu.locator('.card-charts').waitFor({ state: 'detached' })

  // The narrowest four-column layout, with three clusters at full load, four fans and some sensors missing.
  await page.routeWebSocket('**/api/v1/stream*', () => {})
  await page.route('**/api/v1/history?*', async route => {
    const response = await route.fetch()
    const data = await response.json()
    const now = Math.floor(Date.now() / 1000)
    data.series['gpu.util'] = []
    data.series['gpu.power_w'] = [[now - 1, 50], [now, 100.1]]
    await route.fulfill({json: data})
  })
  await page.route('**/api/v1/snapshot*', async route => {
    const data = structuredClone(s)
    data.device.core_types = ['E', 'P', 'S'].map((label, i) => ({ label, count: 6, level: 2 - i }))
    Object.assign(data.cpu, { per_core: Array(18).fill(1), util: 1, board_w: null, package_w: 111.3, temp_c: 100 })
    data.temps = ['TaFL', 'TaFR', 'TaRL'].map((key, i) => ({ name: 'SMC ' + key, group: 'airflow', temp_c: 40 + i }))
    Object.assign(data.gpu, { temp_c: null, power_w: 100.1, util: null })
    data.history.series['gpu.util'] = [null, null]
    data.history.series['gpu.power_w'] = [50, 100.1]
    data.ane.power_w = null
    data.fans = Array.from({ length: 4 }, (_, i) => ({ name: 'Fan ' + i, rpm: i ? 5522 : 0 }))
    await route.fulfill({ json: data })
  })
  assert.ok((await page.request.post('/api/v1/config', { data: { card_sizes: { cpu: 0 } } })).ok())
  await page.setViewportSize({ width: 901, height: 900 })
  await page.reload()
  await tier('cpu', 'small').waitFor()
  await clusters.nth(2).waitFor()
  for (const id of ['cpu', 'gpu', 'temp']) await checkSecondary(id)
  assert.equal(await cpu.locator('.inline-stats').textContent(), '111.3 W · 100 °C')
  assert.equal(await card('gpu').locator('.inline-stats').textContent(), '100.1 W')
  assert.equal(await temp.locator('.airflow-values').textContent(), '前风道 40.5 · 后风道 42.0')
  assert.match(await temp.locator('.airflow-values').getAttribute('title'), /左前 40.0°C · 右前 41.0°C · 左后 42.0°C/)
  await checkReadings('fan', ['Fan 0', 'Fan 1', 'Fan 2', 'Fan 3'])
  await checkPower('SoC')
  await card('gpu').locator('.spark-yaxis').filter({hasText:/W/}).waitFor()
  assert.match(await card('gpu').locator('.spark-yaxis').textContent(), /W/)
  assert.equal(await card('gpu').locator('svg g line').count(), 0)
  assert.match(await card('power').locator('.card-value').textContent(), /^211\.4/)
  assert.deepEqual(await card('power').locator('.power-values > span > span:last-child').allTextContents(), ['111', '100', '—'])
  assert.match(await temp.locator('.reading-number').last().textContent(), /—$/)
})
console.log('UI integration passed')
