// Missing data is not joined up: the card sparkline (SVG) and the expanded chart (uPlot canvas) both break at a gap and
// draw nothing in it. The middle third of the history response is cut out (as if the app was not running then).
import assert from 'node:assert/strict'
import { settle, withUi } from './ui_fixture.mjs'

await withUi(async page => {
  // The one-day fixture has a two-hour sleep gap. Compare both export formats across
  // that gap with a scalar and a per-core series, whose timestamps can differ.
  const now = Math.floor(Date.now() / 1000)
  const query = `series=cpu.util,cpu.core.0&from=${now - 8 * 3600}&to=${now - 3600}&step=61`
  const path = '/api/v1/export?' + query
  const { series } = await (await page.request.get(path + '&format=json')).json()
  const csv = await (await page.request.get(path + '&format=csv')).text()
  const [header, ...rows] = csv.trimEnd().split('\n')
  assert.equal(header, 'ts,cpu.core.0,cpu.util')
  const exported = [new Map(series['cpu.core.0']), new Map(series['cpu.util'])]
  const times = [...new Set(exported.flatMap(col => [...col.keys()]))].sort((a, b) => a - b)
  assert.ok(times.some((t, i) => i && t - times[i - 1] > 3600))
  assert.deepEqual(rows.map(row => row.split(',').map(v => v === '' ? null : Number(v))),
    times.map(t => [t, ...exported.map(col => col.get(t) ?? null)]))

  // 1-hour window: the gap is wide enough to locate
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

  // Card sparkline: two runs, and no stroke crosses the gap (the viewBox is 300 wide, the gap is 100–200)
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

  // Expanded chart: the columns in the gap have no line or fill colour; the columns on both sides do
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
    // Number of coloured (green series) pixels in one column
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
