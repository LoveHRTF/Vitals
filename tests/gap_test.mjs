// 缺数据的地方不连线：卡片小图（SVG）和展开图（uPlot canvas）在缺口处都要断开，缺口里什么都不画。
// 做法：把历史接口的回包抠掉中间三分之一（相当于那段时间 App 没在运行），再看画出来的东西。
import assert from 'node:assert/strict'
import { settle, withUi } from './ui_fixture.mjs'

await withUi(async page => {
  // 换到 1 小时窗口：缺口足够宽，位置好量
  let gap = null
  await page.route('**/api/v1/history*', async route => {
    const res = await route.fetch()
    const body = await res.json()
    const url = new URL(route.request().url())
    const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'))
    const lo = from + (to - from) / 3, hi = from + (to - from) * 2 / 3
    gap = { from, to, lo, hi }
    for (const name of Object.keys(body.series)) body.series[name] = body.series[name].filter(([t]) => t < lo || t > hi)
    await route.fulfill({ json: body })
  })
  await page.locator('.time-presets').getByText('1h', { exact: true }).click()
  await page.waitForFunction(() => {
    const d = document.querySelector('[data-card="cpu"] .spark-line')?.getAttribute('d') ?? ''
    return (d.match(/M/g) ?? []).length === 2
  })
  await settle(page)

  // 卡片小图：线分成两段；没有任何一笔横跨缺口（viewBox 宽 300，缺口是 100–200）
  const spark = await page.evaluate(() => {
    const line = document.querySelector('[data-card="cpu"] .spark-line').getAttribute('d')
    const area = document.querySelector('[data-card="cpu"] .spark-area').getAttribute('d')
    const xs = d => d.split(/(?=[ML])/).map(seg => ({ cmd: seg[0], x: Number(seg.trim().split(/\s+/)[1]) }))
    return { line: xs(line), areaMoves: (area.match(/M/g) ?? []).length, areaCloses: (area.match(/Z/g) ?? []).length }
  })
  assert.equal(spark.line.filter(p => p.cmd === 'M').length, 2, 'the card line is drawn as two separate runs')
  assert.equal(spark.line.filter(p => p.x > 104 && p.x < 196).length, 0, 'no point is drawn inside the gap')
  for (let i = 1; i < spark.line.length; i++) {
    const a = spark.line[i - 1], b = spark.line[i]
    if (b.cmd === 'L') assert.ok(!(a.x < 104 && b.x > 196), 'no stroke jumps across the gap')
  }
  assert.equal(spark.areaMoves, 2, 'the fill is two separate areas')
  assert.equal(spark.areaCloses, 2)

  // 展开图：缺口那一列没有任何线或填充的颜色，缺口两边有
  await page.locator('[data-card="cpu"] .card-value').click()
  await page.locator('.modal .u-over').first().waitFor()
  await settle(page)
  await page.waitForTimeout(400)
  const columns = await page.evaluate(() => {
    const over = document.querySelector('.modal .u-over').getBoundingClientRect()
    const canvas = document.querySelector('.modal .uplot canvas')
    const box = canvas.getBoundingClientRect()
    const scale = canvas.width / box.width
    const ctx = canvas.getContext('2d')
    // 一列里带颜色（绿色序列）的像素数
    const coloured = fraction => {
      const x = Math.round((over.left - box.left + over.width * fraction) * scale)
      const y0 = Math.round((over.top - box.top) * scale), h = Math.round(over.height * scale)
      const px = ctx.getImageData(x, y0, 1, h).data
      let n = 0
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 0 && px[i + 1] - px[i] > 60) n++
      return n
    }
    return { left: coloured(0.15), gapA: coloured(0.42), gapB: coloured(0.5), gapC: coloured(0.58), right: coloured(0.85) }
  })
  assert.ok(columns.left > 0 && columns.right > 0, `the expanded chart draws on both sides of the gap (${JSON.stringify(columns)})`)
  assert.deepEqual([columns.gapA, columns.gapB, columns.gapC], [0, 0, 0], `nothing is drawn inside the gap (${JSON.stringify(columns)})`)
  assert.ok(gap && gap.hi > gap.lo)
})

console.log('Gaps passed')
