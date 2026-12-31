// 用真实的本机采集值核对卡片；配置、注释和历史仅写入临时测试实例。
import assert from 'node:assert/strict'
import { settle, withUi, menuOnTop } from './ui_fixture.mjs'

await withUi(async page => {
  const card = id => page.locator(`[data-card="${id}"]`)
  // 换时间范围后的一瞬间图表会重新取数；机器忙的时候这一瞬间更长。数图上的元素前先等它画出来
  const countOf = async (locator, want, what) => {
    for (let i = 0; i < 50 && await locator.count() !== want; i++) await page.waitForTimeout(100)
    assert.equal(await locator.count(), want, what)
  }
  const ids = () => page.locator('[data-card]').evaluateAll(cs => cs.map(c => c.dataset.card))
  const sub = id => card(id).locator('.card-sub').textContent()
  const about = page.getByTitle('关于', { exact: true })
  const menu = async id => {
    await card(id).hover()
    await card(id).locator('.card-menu-btn').click()
    const pop = page.locator('.card-menu-pop')
    await pop.waitFor()
    await settle(page)
    // 菜单压在图表和卡片内容上面，不被盖住、不被卡片裁掉（它画在 <body> 下面）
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
  // 顶栏右边两个按钮：悬浮窗、设置
  assert.deepEqual(await page.locator('.topbar .icon-btn').evaluateAll(bs => bs.map(b => b.title)), ['Floating window (always on top)', 'About'])
  assert.equal((await page.request.get('/api/v1/hub/hosts')).status(), 404)
  assert.equal(await card('mem').locator('.card-title').textContent(), 'Unified memory')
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
  // 自定义：点了就是选中——按钮高亮、输入框出现并拿到焦点，时间范围固定在点的那一刻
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
  assert.equal(await card('mem').locator('.card-title').textContent(), '统一内存')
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
  assert.deepEqual(await page.locator('.topbar .icon-btn').evaluateAll(bs => bs.map(b => b.title)), ['悬浮窗（始终在最前面）', '关于'])
  assert.equal(await page.locator('.live-badge, .core-strip').count(), 0)
  assert.doesNotMatch(await page.locator('body').textContent(), /需 powermetrics|未授权SSID|台式机/)
  assert.ok(await page.locator('.time-presets').isVisible())
  const gpu = await card('gpu').boundingBox()
  for (const id of ['cpu', 'mem', 'gpu']) {
    assert.ok(await tier(id, 'big').isVisible())
    assert.equal((await card(id).boundingBox()).width, gpu.width)
  }
  assert.ok(gpu.width > 500)
  for (const id of ['power', 'temp', 'proc', ...(s.fans.length ? ['fan'] : [])]) {
    const box = await card(id).boundingBox()
    assert.equal(box.height, gpu.height)
    if (['power', 'temp'].includes(id)) assert.equal(box.y, gpu.y)
  }
  assert.ok(await page.locator('.card-sub').evaluateAll(els => els.every(el => getComputedStyle(el).whiteSpace === 'nowrap')))
  assert.match(await sub('cpu'), /load \d/)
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
    assert.match(await clusters.nth(i).textContent(), new RegExp(type.label + ' 集群 [0-9]+%'))
  }
  assert.doesNotMatch(await sub('cpu'), /集群| W|°C/)
  assert.equal(await sub('gpu'), '')
  assert.doesNotMatch(await sub('temp'), /CPU|GPU|NAND|盘温|风道/)
  const checkSecondary = async id => {
    const row = card(id).locator('.card-value')
    assert.ok(await row.evaluate(el => {
      const meta = el.lastElementChild
      if (!meta?.matches('.inline-stats, .airflow-values')) return false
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
      return el.scrollWidth <= el.clientWidth && style.fontSize === '12px' &&
        style.color === getComputedStyle(el.nextElementSibling).color &&
        Math.abs(meta.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom) < 8
    }), id + ' secondary readings must fit at the end of the main row')
  }
  const checkPower = async label => {
    // 单位跟在主读数后面（和 CPU / 内存卡一样），不写在标题里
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
    // 服务刚启动的头两三秒 GPU 还没有两个有效点（第一轮采样不再记成 0），等图出来再量
    await card(id).locator('.spark-yaxis span').first().waitFor()
    const labels = await card(id).locator('.spark-yaxis span').allTextContents()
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
  // SMART 和容量异步到达，按快照检查已有字段，允许没有 SMART 的硬盘盒。
  const snapshot = await get('snapshot')
  // 等待前端收到与 API 一致的元数据，避免卡在两次轮询之间。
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
  // 设置页的分区：外观与菜单栏独立成一块，不再混在“服务与访问”里；开关的名字是名词，不是整句
  const section = name => settings.locator(`[data-section="${name}"]`)
  assert.deepEqual(await section('appearance').locator('.switch-row > span:first-child').allTextContents(), ['明暗跟随系统', 'Dock 图标', '菜单栏读数', '菜单栏面板'])
  assert.deepEqual(await section('service').locator('.switch-row > span:first-child').allTextContents(), ['局域网访问'])
  for (const name of ['appearance', 'service']) assert.doesNotMatch(await section(name).textContent(), /顶栏|工具栏|托盘|时间控件/)
  // “本机配置”里不再列 Time Machine 备份和 USB 设备
  assert.doesNotMatch(await section('mac').textContent(), /Time Machine|USB|备份/)
  await toggle('菜单栏读数')
  await save(() => settings.locator('[data-series="cpu.load1"]').click())
  await reload()
  await card('custom-cpu.load1').waitFor()
  // 时间控件没有开关了，始终显示
  await page.locator('.time-presets').waitFor()
  await about.click()
  await checkDays('3')
  assert.equal(await settings.locator('.switch-row').filter({ hasText: '菜单栏读数' }).locator('.toggle').getAttribute('aria-pressed'), 'true')
  await save(() => settings.locator('[data-series="cpu.load1"]').click())
  await about.click()
  await page.locator('.time-presets').waitFor()
  assert.equal(await card('custom-cpu.load1').count(), 0)

  console.log('Card management, drag, resize')
  // 卡片上没有“隐藏”了：只有 CPU 卡有菜单（显示模式），其余卡片没有菜单按钮
  assert.equal(await temp.locator('.card-menu').count(), 0)
  assert.doesNotMatch(await (await menu('cpu')).textContent(), /隐藏|上移|下移/)
  await page.mouse.click(5, 300)
  // 显示哪些卡片在设置页“卡片”的“主界面”列表里开关（三张列表的细节在 cards_test）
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
  // 用相邻的两张固定卡，避免接入多块外置盘时拖动起点落在视口外。
  await temp.scrollIntoViewIfNeeded()
  await settle(page)
  const src = await temp.boundingBox()
  const dst = await card('power').boundingBox()
  // 全程逐帧记下每张卡看上去的位置：让位的卡片只能滑，不能跳（哪怕上一次让位还没走完又换了一次），
  // 也不能重播进场动画（透明度始终是 1）
  await page.evaluate(() => {
    const seen = new Map()
    window.__motion = { speed: 0, faded: [], stop: false }
    const tick = now => {
      for (const card of document.querySelectorAll('.grid-item:not(.dragging) > [data-card]')) {
        const r = card.getBoundingClientRect()
        const last = seen.get(card)
        // 松手那一下被拖的卡片从手里落回格子，不算“让位的卡片”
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
  // 卡片浮起来跟着光标，原来的格子留下当落点
  await page.locator('.grid-item.dragging > .card[style*="translate"]').waitFor()
  const before = await ids()
  assert.ok(before.indexOf('temp') > before.indexOf('power'))
  await page.mouse.move(dst.x + 50, dst.y + 50, { steps: 8 })
  // 光标到了功耗卡上：还没松手，两张卡就已经换了位置，功耗卡滑着让位
  await page.waitForFunction(() => {
    const order = [...document.querySelectorAll('[data-card]')].map(c => c.dataset.card)
    return order.indexOf('temp') === order.indexOf('power') - 1
  })
  // 让位用的是弹簧动画（Web Animations），不是瞬移
  await page.waitForFunction(() => document.querySelector('[data-card="power"]').closest('.grid-item').getAnimations().some(a => a.id === 'reflow'))
  // 浮起的卡片带一点惯性地跟到光标下（没有跟着格子跳走），停稳后回正
  await page.waitForFunction(([x, y]) => {
    const card = document.querySelector('[data-card="temp"]')
    const r = card.getBoundingClientRect()
    return Math.abs(r.left + 40 - x) < 8 && Math.abs(r.top + 16 - y) < 8 && /rotate\(-?0\.[01]\ddeg\)/.test(card.style.transform)
  }, [dst.x + 50, dst.y + 50])
  await page.waitForFunction(() => !document.querySelector('[data-card="power"]').closest('.grid-item').getAnimations().some(a => a.id === 'reflow'))
  assert.equal(await card('power').evaluate(el => getComputedStyle(el.closest('.grid-item')).transform), 'none', 'cards rest exactly in their slots after making way')
  // 让位还没走完就来回再换两次：每次都从卡片此刻的位置接着走
  for (const x of [src.x + 60, dst.x + 50, src.x + 60, dst.x + 50]) {
    await page.mouse.move(x, dst.y + 50, { steps: 6 })
    await page.waitForTimeout(120)
  }
  await page.waitForFunction(() => {
    const order = [...document.querySelectorAll('[data-card]')].map(c => c.dataset.card)
    return order.indexOf('temp') === order.indexOf('power') - 1
  })
  await save(() => page.mouse.up())
  // 松手：卡片用弹簧落进格子（不是瞬移），落定后没有残留的位移
  assert.ok(await temp.evaluate(el => el.getAnimations().some(a => a.id === 'land')), 'the dropped card springs into its slot')
  await page.waitForFunction(() => document.querySelector('[data-card="temp"]').getAnimations().every(a => a.id !== 'land'))
  assert.deepEqual(await temp.evaluate(el => [el.style.transform, getComputedStyle(el).transform, el.closest('.grid-item').style.zIndex]), ['', 'none', ''])
  await settle(page)
  {
    const motion = await page.evaluate(() => { window.__motion.stop = true; return window.__motion })
    // 弹簧最快时大约 2 px/ms；瞬移一个卡位（≥ 280 px / 一帧）会是 15 px/ms 以上
    assert.ok(motion.speed > 0.2 && motion.speed < 7, `cards slide out of the way without jumping (peak ${motion.speed.toFixed(2)} px/ms)`)
    assert.deepEqual(motion.faded, [], 'no card replays its entrance animation while making way')
  }
  await page.locator('.grid-item.dragging').waitFor({ state: 'detached' })
  const order = await ids()
  assert.equal(order.indexOf('temp'), order.indexOf('power') - 1)
  assert.deepEqual((await get('config')).card_order.filter(id => id === 'temp' || id === 'power'), ['temp', 'power'])
  // Esc 取消：顺序退回，不保存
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
    await page.waitForTimeout(450) // 拖放结束后短时间内的点击会被吞掉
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
  // 换档也是弹簧动画：从手里的尺寸弹到档位尺寸
  await page.waitForFunction(() => document.querySelector('[data-card="temp"]').closest('.grid-item').getAnimations().some(a => a.id === 'reflow'))
  assert.equal(await temp.evaluate(el => el.style.width + el.style.height), '', 'the hand-held size is released once the new size applies')
  await reload()
  await tier('temp', 'tall').waitFor()
  // 重载时布局用 FLIP 缩放过渡，等待实际渲染高度落定。
  await page.waitForFunction(h => document.querySelector('[data-card="temp"]')?.getBoundingClientRect().height > h * 1.7, gpu.height)
  if (s.temps.some(t => t.group === 'airflow')) {
    await checkSecondary('temp')
    assert.match(await temp.locator('.airflow-values').innerText(), /[前后]风道 \d+\.\d/)
  }
  await resize(-220, 'small')
  await reload() // 重新验证落档持久化，同时离开拖拽后的 400ms 防误触窗口
  await tier('temp', 'small').waitFor()

  console.log('CPU modes', s.device.core_types)
  const groups = s.device.core_types.filter(g => g.count > 0).sort((a, b) => a.level - b.level)
  const n = s.cpu.per_core.length
  assert.equal(groups.reduce((sum, g) => sum + g.count, 0), n)
  const setMode = async label => {
    const pop = await menu('cpu')
    // 菜单项只有名字，不带括号里的说明
    assert.deepEqual((await pop.locator('button').allTextContents()).map(t => t.replace('✓', '')), ['总利用率', '分核心类型', '逐核心·分类型', '逐核心·全部'])
    assert.notEqual(await pop.evaluate(el => getComputedStyle(el).backdropFilter), 'none')
    await save(() => pop.getByText(label, { exact: false }).click())
  }
  // 几张图始终上下排（单倍高、双倍高都一样，只是每张图的高度不同）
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
  // 分核心类型 / 逐核心·分类型：单倍高也能用，版面和双倍高时一样——上下排、每张图各带纵坐标，只是矮一些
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
  // 拉成双倍高：同一个版面，每张图变高
  await setSize(2)
  await tier('cpu', 'tall').waitFor()
  await checkCharts(groups.map(g => g.count))
  await page.waitForFunction(h => document.querySelector('[data-card="cpu"] .card-chart').getBoundingClientRect().height > h * 2, shortChart)
  await page.waitForFunction(() => document.querySelector('[data-card="cpu"] .card-charts').getBoundingClientRect().height > 250)
  assert.equal(await axes(), groups.length)
  await setSize(1)
  await tier('cpu', 'big').waitFor()
  // 逐核心·全部：一核一行，固定双倍高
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

  // 最窄的四列布局。模拟三种集群同时满载、四只风扇与部分传感器缺失。
  await page.routeWebSocket('**/api/v1/stream', () => {})
  await page.route('**/api/v1/history?*', async route => {
    const response = await route.fetch()
    const data = await response.json()
    const now = Math.floor(Date.now() / 1000)
    data.series['gpu.util'] = []
    data.series['gpu.power_w'] = [[now - 1, 50], [now, 100.1]]
    await route.fulfill({json: data})
  })
  await page.route('**/api/v1/snapshot', async route => {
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
