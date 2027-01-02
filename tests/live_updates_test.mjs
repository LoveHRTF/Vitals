// A healthy live stream supplies the readings and extends five-minute charts.
// Legacy API clients still get their original snapshot history and frame format.
import assert from 'node:assert/strict'
import { withUi } from './ui_fixture.mjs'

await withUi(async page => {
  const read = async url => (await page.request.get('/api/v1/' + url)).json()
  const full = await read('snapshot')
  const lean = await read('snapshot?history=0')
  assert.ok(full.history.series['cpu.util'].length)
  assert.equal(lean.history, null)
  assert.ok(lean.selfmon.footprint_mb > 0 && lean.selfmon.rss_mb > 0)
  const [legacy, live] = await page.evaluate(() => Promise.all(['', '?live=1'].map(query =>
    new Promise((resolve, reject) => {
      const socket = new WebSocket('ws://' + location.host + '/api/v1/stream' + query)
      const timer = setTimeout(() => { socket.close(); reject(new Error('stream timeout')) }, 8000)
      socket.onmessage = e => {
        clearTimeout(timer)
        socket.close()
        resolve(JSON.parse(e.data))
      }
    })
  )))
  assert.ok(legacy.cpu && !('device' in legacy) && !('history' in legacy))
  assert.ok(live.device && live.config_rev && live.collectors.length)
  assert.equal(live.history, null)

  const line = page.locator('[data-card="cpu"] .spark-line').first()
  const before = await line.getAttribute('d')
  const requests = []
  page.on('request', r => {
    const path = new URL(r.url()).pathname
    if (['/api/v1/snapshot', '/api/v1/history'].includes(path)) requests.push(path)
  })
  await page.waitForTimeout(4200)
  assert.notEqual(await line.getAttribute('d'), before)
  assert.deepEqual(requests, [], 'no redundant polling during stable streaming')

  // A connected socket that stops sending messages must not freeze the dashboard.
  await page.routeWebSocket('**/api/v1/stream*', () => {})
  await page.reload()
  await line.waitFor()
  const initial = await line.getAttribute('d')
  const response = await page.waitForResponse(r => r.url().includes('/api/v1/snapshot?history=0'))
  assert.equal((await response.json()).history, null)
  await page.waitForFunction(d => document.querySelector('[data-card="cpu"] .spark-line')?.getAttribute('d') !== d, initial)
})
console.log('Live updates, legacy API and HTTP fallback passed')
