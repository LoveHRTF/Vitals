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
  assert.equal(await web.page.locator('.card-resize').count(), 0)
  assert.equal(await web.page.locator('.card-menu-btn').count(), 0)
  assert.equal(await web.page.locator('.topbar .settings-btn').count(), 0)
  const requests = []
  web.page.on('request', r => { if (r.method() !== 'GET') requests.push(r.method() + ' ' + new URL(r.url()).pathname) })
  const shown = await drag(web.page)
  assert.deepEqual(await order(web.page), shown, 'dragging a card does not reorder')
  assert.deepEqual((await (await call('/api/v1/config')).json()).card_order, before.card_order)

  await web.page.locator('.topbar .info-btn').click()
  await web.page.locator('.about-grid .diag-row').first().waitFor()
  assert.deepEqual(await web.page.locator('.about-grid [data-section]').evaluateAll(els => els.map(el => el.dataset.section)), ['mac', 'diagnostics'])
  assert.deepEqual(await web.page.locator('.about-grid h3').allTextContents(), ['This Mac', 'Collector diagnostics'])
  const link = web.page.locator('.kv .about-link')
  assert.equal(await link.getAttribute('href'), 'https://github.com/LoveHRTF/Vitals')
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.match(await web.page.locator('.kv').last().textContent(), /GitHub/, 'the link is the last row')
  assert.equal(await web.page.locator('.about-grid button, .about-grid input, .about-grid select, .about-grid a:not(.about-link)').count(), 0, 'nothing on the Info page changes anything')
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
  assert.equal((await call('/api/v1/config', { method: 'POST', headers: json, body: JSON.stringify({ theme: 'glass' }) }, appKey)).status, 200)
  assert.equal((await (await call('/api/v1/config')).json()).theme, 'glass')
  assert.deepEqual(app.errors, [])
  await app.context.close()

  // A page opened later in a browser follows what the app set, and still cannot change it
  const later = await open('/')
  assert.equal(await later.page.evaluate(() => document.documentElement.dataset.theme), 'glass')
  assert.equal(await later.page.locator('.card-resize, .card-menu-btn').count(), 0)
  await later.context.close()
})

console.log('Read-only web version passed')
