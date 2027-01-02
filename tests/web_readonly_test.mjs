// The web version (a page in a browser, with no app key) is read-only: an Info page in place of Settings, no card
// resize grip, no drag to reorder, no card menu, and the settings routes of the server answer 403.
// A page opened with the key, as a window of the app is, can change settings.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { settle, withServer } from './ui_fixture.mjs'

await withServer([], async ({ baseURL, browser, env, daemon, appKey }) => {
  const call = (path, init = {}, key) => fetch(baseURL + path, { ...init, headers: { ...init.headers, ...(key ? { 'X-Vitals-App': key } : {}) } })
  const json = { 'Content-Type': 'application/json' }
  const open = async url => {
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(url)
    await page.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
    await page.locator('[data-card^="disk-"]').first().waitFor()
    await settle(page)
    return { page, context, errors }
  }
  const order = page => page.locator('.grid-item [data-card]').evaluateAll(els => els.map(el => el.dataset.card))
  // Drags the first card onto the third by its title.
  const drag = async page => {
    const shown = await order(page)
    const from = await page.locator(`[data-card="${shown[0]}"] .card-title`).boundingBox()
    const to = await page.locator(`[data-card="${shown[2]}"]`).boundingBox()
    await page.mouse.move(from.x + 10, from.y + 5)
    await page.mouse.down()
    await page.mouse.move(from.x + 60, from.y + 30, { steps: 5 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.waitForTimeout(300)
    await page.mouse.up()
    await page.waitForTimeout(600)
    return shown
  }

  console.log('A fresh install has no access token')
  assert.equal(execFileSync(daemon, ['--token'], { env, stdio: ['ignore', 'pipe', 'ignore'] }).toString(), '')
  assert.deepEqual(await (await call('/api/v1/tokens', {}, appKey)).json(), [])

  console.log('Settings routes without the key')
  const closed = [
    ['POST', '/api/v1/config', { theme: 'glass' }],
    ['GET', '/api/v1/tokens'],
    ['POST', '/api/v1/tokens', { name: 'x' }],
    ['DELETE', '/api/v1/tokens/abc'],
    ['POST', '/api/v1/tokens/abc/rotate', {}],
    ['POST', '/api/v1/power/sudo', { enable: false }],
    ['POST', '/api/v1/helper/install', {}],
  ]
  for (const [method, path, body] of closed) {
    const init = { method, ...(body ? { headers: json, body: JSON.stringify(body) } : {}) }
    const expected = path.endsWith('/rotate') ? 404 : 403
    assert.equal((await call(path, init)).status, expected, `${method} ${path} without the key`)
    if (expected === 403) assert.equal((await call(path, init, appKey.slice(0, -1) + (appKey.endsWith('A') ? 'B' : 'A'))).status, 403, `${method} ${path} with a wrong key`)
  }
  const before = await (await call('/api/v1/config')).json()
  assert.equal(before.theme, 'classic', 'the refused request changed nothing')
  for (const secret of ['token', 'tokens', 'app_key']) assert.equal(secret in before, false, `the config response has no ${secret}`)
  assert.doesNotMatch(JSON.stringify(before), /[A-Za-z0-9_-]{43}/, 'the config response carries no secret')
  for (const path of ['/api/v1/snapshot', '/api/v1/device', '/api/v1/collectors', '/api/v1/helper/status', '/api/v1/history?series=cpu.util&from=0&to=1', '/api/v1/annotations?from=0&to=1', '/metrics']) {
    assert.equal((await call(path)).status, 200, `${path} stays readable`)
  }

  console.log('Web page: Info in place of Settings')
  const web = await open('/')
  const device = {
    computer_name: 'Desk', product_name: 'MacBook Pro', chip: 'Apple M3 Max', gpu_cores: 40,
    core_types: [{ label: 'E', level: 1, count: 4 }, { label: 'P', level: 0, count: 12 }],
    memory_type: 'LPDDR5', memory_speed: '3200 MHz',
  }
  // Feed device fixtures through the HTTP fallback, without a live frame replacing them.
  await web.page.routeWebSocket('**/api/v1/stream*', () => {})
  await web.page.route('**/api/v1/snapshot*', async route => {
    const snapshot = await (await route.fetch()).json()
    Object.assign(snapshot.device, device)
    await route.fulfill({ json: snapshot })
  })
  await web.page.reload()
  await web.page.waitForFunction(() => document.title === 'Vitals · Desk · MacBook Pro')
  const title = id => web.page.locator(`[data-card="${id}"] .card-title`).textContent()
  assert.equal(await title('cpu'), 'CPU · Apple M3 Max · 12P + 4E')
  assert.equal(await title('gpu'), 'GPU · Apple M3 Max · 40 cores')
  assert.equal(await title('mem'), 'Unified memory · LPDDR5 (3200 MHz)')
  Object.assign(device, { computer_name: 'MacBook Pro', gpu_cores: null, memory_speed: '' })
  await web.page.waitForFunction(() => document.title === 'Vitals · MacBook Pro')
  assert.equal(await title('gpu'), 'GPU · Apple M3 Max')
  assert.equal(await title('mem'), 'Unified memory · LPDDR5')
  await web.page.unroute('**/api/v1/snapshot*')
  assert.equal(await web.page.locator('.card-resize').count(), 0)
  assert.equal(await web.page.locator('.card-menu-btn').count(), 0)
  assert.equal(await web.page.locator('.topbar .settings-btn').count(), 0)
  const requests = []
  web.page.on('request', r => { if (r.method() !== 'GET') requests.push(r.method() + ' ' + new URL(r.url()).pathname) })
  const shown = await drag(web.page)
  assert.deepEqual(await order(web.page), shown, 'dragging a card does not reorder')
  assert.deepEqual((await (await call('/api/v1/config')).json()).card_order, before.card_order)

  const infoButton = web.page.locator('.topbar .info-btn')
  assert.equal(await infoButton.getAttribute('title'), 'Info')
  assert.equal(await infoButton.getAttribute('aria-label'), 'Info')
  await infoButton.click()
  await web.page.locator('.about-grid .diag-row').first().waitFor()
  assert.deepEqual(await web.page.locator('.about-grid [data-section]').evaluateAll(els => els.map(el => el.dataset.section)), ['mac', 'diagnostics'])
  assert.deepEqual(await web.page.locator('.about-grid h3').allTextContents(), ['This Mac', 'Collector diagnostics'])
  const link = web.page.locator('.kv .about-link')
  assert.equal(await link.getAttribute('href'), 'https://github.com/LoveHRTF/Vitals')
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.match(await web.page.locator('.kv').last().textContent(), /GitHub/, 'the link is the last row')
  assert.equal(await web.page.locator('.about-grid button:not([data-serial] button), .about-grid input, .about-grid select, .about-grid a:not(.about-link)').count(), 0, 'nothing on the Info page changes anything')
  // The serial number is masked after its fourth character until Show is clicked
  const serial = web.page.locator('[data-serial]')
  const masked = (await serial.textContent()).replace('Show', '')
  assert.match(masked, /^.{4}•+$/)
  await serial.getByRole('button').click()
  const revealed = (await serial.textContent()).replace('Hide', '')
  assert.ok(!revealed.includes('•') && revealed.startsWith(masked.slice(0, 4)) && revealed.length === masked.length)
  await web.page.waitForTimeout(5500) // one refresh of the page's polling
  assert.deepEqual(requests, [], 'the web page sends no request that changes anything')
  assert.deepEqual(web.errors, [])
  await web.context.close()

  console.log('With the key: settings work')
  const app = await open('/?k=' + appKey)
  assert.equal(new URL(app.page.url()).search, '', 'the key is removed from the address bar')
  assert.ok(await app.page.locator('.card-resize').count() > 0)
  assert.equal(await app.page.locator('[data-card="cpu"] .card-menu-btn').count(), 1)
  assert.equal(await app.page.locator('.topbar .info-btn').count(), 0)
  await app.page.locator('.topbar .settings-btn').click()
  await app.page.locator('.about-grid').waitFor()
  const sections = await app.page.locator('.about-grid [data-section]').evaluateAll(els => els.map(el => el.dataset.section))
  for (const s of ['mac', 'appearance', 'service', 'tokens', 'cards', 'diagnostics']) assert.ok(sections.includes(s), `the app shows the ${s} section`)
  const tokens = app.page.locator('[data-section="tokens"]')
  await tokens.locator('.token-new input').fill('iPhone')
  await tokens.getByText('Generate token', { exact: true }).click()
  await tokens.locator('.token-row').first().waitFor()
  const listed = await (await call('/api/v1/tokens', {}, appKey)).json()
  assert.deepEqual(listed.map(t => t.name), ['iPhone'])
  assert.match(listed[0].token, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(execFileSync(daemon, ['--token'], { env }).toString().trim().split('\n'), [listed[0].token])
  // Still the app after a reload: the key stays with the window
  await app.page.reload()
  await app.page.locator('[data-card="cpu"] .card-menu-btn').waitFor()
  await app.page.locator('[data-card="cpu"] .card-menu-btn').click()
  await app.page.locator('.card-menu-pop').getByText('Per core', { exact: false }).first().click()
  await app.page.waitForFunction(async () => (await (await fetch('/api/v1/config')).json()).cpu_display_mode !== 'total')
  await settle(app.page)
  const moved = await drag(app.page)
  assert.notDeepEqual(await order(app.page), moved, 'the same drag reorders in the app')

  console.log('Sampling interval')
  await app.page.locator('.topbar .settings-btn').click()
  const service = app.page.locator('[data-section="service"]')
  await service.waitFor()
  const rows = await service.locator('.kv').evaluateAll(els => els.map(el => el.dataset.setting ?? ''))
  assert.equal(rows[rows.indexOf('sample-interval') + 1], 'retention', 'the sampling interval is the row above data retention')
  const choices = service.locator('[data-setting="sample-interval"] .seg button')
  assert.deepEqual(await choices.allTextContents(), ['1', '2', '5', '10'])
  assert.equal(await service.locator('[data-setting="sample-interval"] .seg button.active').textContent(), '1')
  const sampleTimes = async n => {
    const seen = []
    while (seen.length < n) {
      const { ts_ms } = await (await call('/api/v1/snapshot')).json()
      if (ts_ms !== seen.at(-1)) seen.push(ts_ms)
      await new Promise(done => setTimeout(done, 100))
    }
    return seen.slice(1).map((t, i) => t - seen[i])
  }
  await choices.nth(1).click()
  await service.locator('[data-setting="sample-interval"] .seg button.active').getByText('2', { exact: true }).waitFor()
  assert.equal((await (await call('/api/v1/config')).json()).sample_interval_s, 2)
  // The first step can be the shortened one at the change.
  for (const step of (await sampleTimes(4)).slice(1)) assert.ok(Math.abs(step - 2000) < 500, `samples are 2 s apart (${step} ms)`)
  const snapped = await call('/api/v1/config', { method: 'POST', headers: json, body: JSON.stringify({ sample_interval_s: 7 }) }, appKey)
  assert.equal((await snapped.json()).sample_interval_s, 5, 'only 1, 2, 5 and 10 are kept')
  assert.equal((await call('/api/v1/config', { method: 'POST', headers: json, body: JSON.stringify({ sample_interval_s: 1 }) })).status, 403)
  await call('/api/v1/config', { method: 'POST', headers: json, body: JSON.stringify({ sample_interval_s: 1 }) }, appKey)
  for (const step of (await sampleTimes(4)).slice(1)) assert.ok(Math.abs(step - 1000) < 500, `samples are 1 s apart again (${step} ms)`)
  await app.page.locator('.topbar .settings-btn').click()
  await app.page.locator('[data-card="cpu"]').waitFor()

  assert.equal((await call('/api/v1/config', { method: 'POST', headers: json, body: JSON.stringify({ theme: 'glass' }) }, appKey)).status, 200)
  assert.equal((await (await call('/api/v1/config')).json()).theme, 'glass')
  assert.deepEqual(app.errors, [])
  await app.context.close()

  // A page opened later in a browser follows what the app set, and still cannot change it
  const later = await open('/')
  assert.equal(await later.page.evaluate(() => document.documentElement.dataset.theme), 'glass')
  assert.equal(await later.page.locator('.card-resize, .card-menu-btn').count(), 0)
  await later.context.close()

  // At launch the app asks to install the helper while it is missing; a browser never asks
  {
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
    let installs = 0
    await context.route('**/api/v1/helper/status', route => route.fulfill({ json: { installed: false, socket: false } }))
    let finishAuthorization
    const pending = new Promise(resolve => { finishAuthorization = resolve })
    await context.route('**/api/v1/helper/install', async route => {
      installs++
      if (installs === 1) await pending
      return route.fulfill({ json: { ok: installs === 2, detail: '' } })
    })
    const inApp = await context.newPage()
    inApp.setDefaultTimeout(10000)
    await inApp.goto('/?app=1&k=' + appKey)
    const prompt = inApp.locator('[data-prompt="helper"]')
    await prompt.waitFor()
    await prompt.getByRole('button', { name: 'Not now' }).click()
    assert.equal(await prompt.count(), 0)
    await inApp.reload()
    await inApp.locator('[data-card="cpu"]').waitFor()
    assert.equal(await prompt.count(), 0, 'one prompt per launch')
    // A new window of the context stands for the next launch
    await inApp.evaluate(() => sessionStorage.removeItem('vitals.helperPrompt'))
    await inApp.reload()
    await prompt.getByRole('button', { name: 'Install' }).click()
    await prompt.waitFor({ state: 'detached' })
    const notice = inApp.locator('.helper-progress')
    await notice.getByRole('status').waitFor()
    await inApp.locator('.settings-btn').click()
    await inApp.locator('.about-grid').waitFor()
    assert.ok(await inApp.getByRole('button', { name: 'Installing helper…' }).isDisabled())
    assert.equal(installs, 1)
    finishAuthorization()
    await notice.getByRole('alert').waitFor()
    await notice.getByRole('button', { name: 'Retry' }).click()
    await notice.waitFor({ state: 'detached' })
    assert.equal(installs, 2)
    const inBrowser = await context.newPage()
    await inBrowser.goto('/')
    await inBrowser.locator('[data-card="cpu"]').waitFor()
    assert.equal(await inBrowser.locator('[data-prompt="helper"]').count(), 0)
    await context.close()
  }
})

console.log('Read-only web version passed')
