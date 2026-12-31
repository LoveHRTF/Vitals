// 两轮点击巡游。要求每次点击实际切换页面、打开弹窗或写入测试数据库。
import assert from 'node:assert/strict'
import { withUi } from './ui_fixture.mjs'

await withUi(async page => {
  const modal = page.locator('.modal')
  const plot = modal.locator('.u-over').first()
  const open = async id => {
    await page.locator(`[data-card="${id}"] .card-title`).click()
    await modal.locator('h2').waitFor()
    if (!id.startsWith('disk-')) assert.doesNotMatch(await modal.locator('h2').innerText(), /[\p{Script=Han}]/u)
    if (id === 'mem' || id === 'battery') await modal.locator('.timeline-wrap canvas').waitFor()
  }
  const close = async () => {
    await modal.locator('.close-row .win-close').click()
    await modal.waitFor({ state: 'detached' })
  }
  const preset = async label => {
    const presets = page.locator('.time-presets')
    await presets.getByText(label, { exact: true }).click()
    assert.equal(await presets.locator('.active').textContent(), label)
  }

  for (let lap = 1; lap <= 2; lap++) {
    const ids = await page.locator('[data-card]').evaluateAll(cs => cs.map(c => c.dataset.card))
    console.log('Tour', lap, ids.join(', '))
    assert.ok(ids.includes('cpu') && ids.includes('mem') && ids.includes('proc'))
    for (const id of ids) {
      await open(id)
      await close()
    }
    for (const label of ['5m', '15m', '1h', '6h', '24h', '7d', '30d', '24h']) {
      await preset(label)
    }
    await open('cpu')
    // 展开视图里只有一处说明图上怎么操作，热力图不再有自己的范围切换
    assert.equal(await modal.locator('.pointer-hint').count(), 1)
    assert.equal(await modal.getByText(/Show 7d|Compare previous/).count(), 0)
    // 图表先建空图，历史数据和注释到了再重建一次；重建会丢掉拖到一半的选区。
    // 等第一张图有数据、且同一个绘图节点稳定了一小会儿再去拖。
    await page.waitForFunction(() => {
      const m = document.querySelector('.modal')
      const over = m?.querySelector('.u-over')
      if (!over || !/\d/.test(m.querySelector('.legend-row')?.textContent ?? '')) return false
      if (window.__over !== over) { window.__over = over; window.__since = performance.now(); return false }
      return performance.now() - window.__since > 500
    }, null, { polling: 100 })
    await plot.scrollIntoViewIfNeeded()
    const box = await plot.boundingBox()
    const y = box.y + box.height / 2
    const range = () => modal.locator('.modal-sub').textContent()
    const before = await range()
    await page.mouse.move(box.x + box.width * 0.2, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, y, { steps: 8 })
    await page.mouse.up()
    await page.waitForFunction(old => document.querySelector('.modal-sub')?.textContent !== old, before)
    await plot.dblclick()
    await plot.click({ modifiers: ['Meta'] })
    const text = 'tour-' + lap
    await page.locator('.prompt-box input').fill(text)
    const saved = page.waitForResponse(r => r.url().endsWith('/annotations') && r.request().method() === 'POST')
    await page.locator('.prompt-box .primary').click()
    assert.ok((await saved).ok())
    await page.locator('.prompt-box').waitFor({ state: 'detached' })
    await close()
    await preset('5m')

    const about = page.getByTitle('About', { exact: true })
    await about.click()
    await page.locator('.about-grid').waitFor()
    // 模拟剪贴板，避免覆盖开发机正在使用的内容。
    await page.evaluate(() => {
      navigator.clipboard.writeText = async text => { window.copied = text }
    })
    await page.locator('.copy-row button').first().click()
    assert.ok((await page.evaluate(() => window.copied))?.startsWith('http'))
    await about.click()
    await page.locator('[data-card="cpu"]').waitFor()
  }
})
console.log('Click tour passed')
