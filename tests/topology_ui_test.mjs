// Whether the UI labels the core topology of each Apple Silicon generation correctly.
// Only one machine is at hand, so device.core_types in /api/v1/snapshot is replaced with the real layout of each
// generation. This checks that the front end does not assume "two core types, E first, each type contiguous".
import assert from 'node:assert/strict'
import { withUi } from './ui_fixture.mjs'

// segs: contiguous runs in CPU index order, each [label, core count, perflevel, utilisation of every core in the run]
const MACHINES = [
  { name: 'M1 (4P+4E)', segs: [['E', 4, 1, 0.2], ['P', 4, 0, 0.8]],
    clusters: ['P 80%', 'E 20%'], summary: '8 cores · 4 P + 4 E',
    labels: ['E0', 'E1', 'E2', 'E3', 'P0', 'P1', 'P2', 'P3'] },
  // Each die has its own run of E cores: CPUs 0–1 and 10–11 are E, 2–9 and 12–19 are P
  { name: 'M1 Ultra (16P+4E, E split per die)', segs: [['E', 2, 1, 0.2], ['P', 8, 0, 0.8], ['E', 2, 1, 0.4], ['P', 8, 0, 0.6]],
    clusters: ['P 70%', 'E 30%'], summary: '20 cores · 16 P + 4 E',
    labels: ['E0', 'E1', 'P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'E2', 'E3', 'P8', 'P9', 'P10', 'P11', 'P12', 'P13', 'P14', 'P15'] },
  { name: 'M5 (4S+6E)', segs: [['E', 6, 1, 0.1], ['S', 4, 0, 0.9]],
    clusters: ['S 90%', 'E 10%'], summary: '10 cores · 4 S + 6 E',
    labels: ['E0', 'E1', 'E2', 'E3', 'E4', 'E5', 'S0', 'S1', 'S2', 'S3'] },
  // Performance cores first, Super cores last, no E cores
  { name: 'M5 Max (6S+12P)', segs: [['P', 12, 1, 0.5], ['S', 6, 0, 0.9]],
    clusters: ['S 90%', 'P 50%'], summary: '18 cores · 6 S + 12 P',
    labels: [...Array.from({ length: 12 }, (_, i) => 'P' + i), ...Array.from({ length: 6 }, (_, i) => 'S' + i)] },
  // Three levels, and the indices are not in performance order: E 0–5, S 6–7, P 8–11
  { name: 'M6 (2S+4P+6E)', segs: [['E', 6, 2, 0.1], ['S', 2, 0, 0.9], ['P', 4, 1, 0.5]],
    clusters: ['S 90%', 'P 50%', 'E 10%'], summary: '12 cores · 2 S + 4 P + 6 E',
    labels: ['E0', 'E1', 'E2', 'E3', 'E4', 'E5', 'S0', 'S1', 'P0', 'P1', 'P2', 'P3'], freq: 'S 4.20 GHz / P 3.10 GHz / E 1.50 GHz' },
]
const NAMES = { P: 'Performance', E: 'Efficiency', S: 'Super' }

await withUi(async page => {
  const real = await (await page.request.get('/api/v1/snapshot')).json()
  let machine = MACHINES[0]
  let hardware = null // { fans, battery }: overrides the fans / battery in the snapshot
  await page.routeWebSocket('**/api/v1/stream*', () => {})
  await page.route('**/api/v1/snapshot*', async route => {
    const data = structuredClone(real)
    data.device.chip = 'Apple ' + machine.name.split(' (')[0]
    data.device.core_types = machine.segs.map(([label, count, level]) => ({ label, name: NAMES[label], count, level }))
    data.cpu.per_core = machine.segs.flatMap(([, count, , util]) => Array(count).fill(util))
    Object.assign(data.cpu, { freq_p_mhz: 4200, freq_e_mhz: 3100, freq_l2_mhz: machine.freq ? 1500 : null })
    if (hardware) Object.assign(data, hardware)
    await route.fulfill({ json: data })
  })
  const cpu = page.locator('[data-card="cpu"]')
  const setMode = async mode => assert.ok((await page.request.post('/api/v1/config', { data: { cpu_display_mode: mode } })).ok())

  for (machine of MACHINES) {
    console.log(machine.name)
    const n = machine.labels.length

    // Main row: one item per core type, fastest first; utilisation = mean over all cores of that type (across runs)
    await setMode('total')
    await page.reload()
    await cpu.locator('.cluster-values > span').first().waitFor()
    const clusters = await cpu.locator('.cluster-values > span').allTextContents()
    assert.deepEqual(clusters, machine.clusters, machine.name + ': cluster summary')
    if (machine.freq) assert.ok((await cpu.locator('.card-sub').textContent()).includes(machine.freq), machine.name + ': three cluster frequencies')

    // By core type: one chart per type, and no extra chart when a type is split into two runs
    await setMode('type')
    await page.reload()
    await cpu.locator('.card-chart-label').first().waitFor()
    const byLevel = [...new Map(machine.segs.map(s => [s[2], s[0]])).entries()].sort((a, b) => a[0] - b[0])
    const count = label => machine.segs.filter(s => s[0] === label).reduce((sum, s) => sum + s[1], 0)
    const layout = byLevel.map(([, label]) => count(label) + label).join(' + ')
    assert.equal(await cpu.locator('.card-title').textContent(), `CPU · Apple ${machine.name.split(' (')[0]} · ${layout}`)
    assert.deepEqual(await cpu.locator('.card-chart-label').allTextContents(), byLevel.map(([, label]) => `${label} ×${count(label)}`), machine.name + ': per-type charts')

    // Per core, all: in CPU index order; the label is the index within the type (continuous across runs, no duplicates)
    await setMode('core-all')
    await page.reload()
    await page.waitForFunction(n => document.querySelectorAll('[data-card="cpu"] .card-chart-label').length === n, n)
    assert.deepEqual(await cpu.locator('.card-chart-label').allTextContents(), machine.labels, machine.name + ': per-core labels')
    assert.equal(new Set(machine.labels).size, n)

    await page.getByTitle('Settings', { exact: true }).click()
    await page.getByText(machine.summary, { exact: true }).waitFor()
    await page.getByTitle('Settings', { exact: true }).click()
  }
  await setMode('total')

  console.log('Fanless / battery-less machines show no fan / battery card')
  const battery = { pct: 0.8, charging: false, present: true, cycle_count: 12, temperature_c: 30, health_pct: 99, rate_w: -8, time_min: 300 }
  const fan = { name: 'Fan 0', rpm: 1200 }
  const cardIds = () => page.locator('[data-card]').evaluateAll(cs => cs.map(c => c.dataset.card))
  const chips = async () => {
    await page.getByTitle('Settings', { exact: true }).click()
    await page.locator('.chip').first().waitFor()
    const out = await page.locator('.chip[data-series]').evaluateAll(cs => cs.map(c => c.dataset.series))
    await page.getByTitle('Settings', { exact: true }).click()
    return out
  }
  // Fan and battery series are selected as custom cards: without the hardware there must be no card
  assert.ok((await page.request.post('/api/v1/config', { data: { custom_series: ['fan.rpm', 'batt.pct'] } })).ok())
  for (const [name, hw, expectFan, expectBatt] of [
    ['MacBook Air: battery, no fans', { fans: [], battery }, false, true],
    ['Mac mini: one fan, no battery', { fans: [fan], battery: null }, true, false],
    ['MacBook Pro: fans and battery', { fans: [fan, { ...fan, name: 'Fan 1' }], battery }, true, true],
  ]) {
    hardware = hw
    await page.reload()
    await cpu.waitFor()
    await page.locator('[data-card="proc"]').waitFor()
    // Extra metric cards appear only after the config arrives
    if (expectFan || expectBatt) await page.locator('[data-card^="custom-"]').first().waitFor()
    else await page.waitForTimeout(600)
    const ids = await cardIds()
    assert.equal(ids.includes('fan'), expectFan, name + ': fan card')
    assert.equal(ids.includes('battery'), expectBatt, name + ': battery card')
    const titles = await page.locator('.card-title').allTextContents()
    assert.equal(ids.includes('custom-fan.rpm'), expectFan, name + ': custom fan card')
    assert.equal(ids.includes('custom-batt.pct'), expectBatt, name + ': custom battery card')
    assert.equal(titles.includes('Fan 1 speed'), expectFan, name + ': the extra card is named, not labelled with a series id')
    const options = await chips()
    assert.equal(options.includes('fan.rpm'), expectFan, name + ': fan metric option')
    assert.equal(options.includes('batt.pct'), expectBatt, name + ': battery metric option')
    assert.ok(options.includes('cpu.util'))
    // One option per fan; the metric of the third core level is listed only on machines with three core types
    assert.equal(options.includes('fan.1.rpm'), hw.fans.length > 1, name + ': one option per fan')
    assert.equal(options.includes('cpu.l2_residency'), machine.segs.some(([, , level]) => level === 2))
  }
  assert.ok((await page.request.post('/api/v1/config', { data: { custom_series: [] } })).ok())
})
console.log('Core topology UI passed')
