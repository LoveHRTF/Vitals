// Sign-in flow and access tokens. A device that is not signed in sees only the login page (no cards, no data stream)
// and gets in with a token. Several tokens can exist, and each is deleted on its own. A deleted
// token stops working at once, and a page that uses it goes back to the login page.
// The server runs with --require-token, so local requests need a token too and the full "remote device" flow can run
// on the loopback address.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { settle, withServer } from './ui_fixture.mjs'

// A fresh install has no token, and under --require-token the API needs one to make one: the first comes from the command line.
const token = randomBytes(32).toString('base64url')
await withServer(['--require-token', '--token-value', token], async ({ baseURL, browser, env, daemon, appKey }) => {
  assert.deepEqual(execFileSync(daemon, ['--token'], { env }).toString().trim().split('\n'), [token])

  const api = (path, init = {}, t = token) => fetch(baseURL + path, { ...init, headers: { 'X-Vitals-App': appKey, ...init.headers, ...(t ? { Authorization: 'Bearer ' + t } : {}) } })
  const json = async (path, init, t) => { const r = await api(path, init, t); assert.ok(r.ok, `${path}: ${r.status}`); return r.json() }

  console.log('API without and with a token')
  for (const path of ['/api/v1/snapshot', '/api/v1/config', '/api/v1/tokens', '/api/v1/history?series=cpu.util&from=0&to=1', '/metrics']) {
    assert.equal((await api(path, {}, null)).status, 401, `${path} without a token`)
    assert.equal((await api(path, {}, 'x'.repeat(43))).status, 401, `${path} with a wrong token`)
  }
  assert.equal((await fetch(`${baseURL}/api/v1/snapshot?token=${token}`)).status, 200, '?token= works')
  assert.equal((await fetch(baseURL + '/api/v1/snapshot', { headers: { 'X-Vitals-Token': token } })).status, 200, 'X-Vitals-Token works')
  const anonymous = await (await api('/api/v1/auth', {}, null)).json()
  assert.deepEqual(Object.keys(anonymous).sort(), ['color_scheme', 'lan', 'language', 'local', 'ok', 'theme'], 'the public answer carries nothing else')
  assert.equal(anonymous.ok, false)
  assert.equal((await json('/api/v1/auth')).ok, true)
  const started = Date.now()
  assert.equal((await (await api('/api/v1/auth', {}, 'wrong')).json()).ok, false)
  assert.ok(Date.now() - started >= 350, 'a wrong guess is answered slowly')
  assert.equal('token' in await json('/api/v1/config'), false, 'the config response does not carry tokens')

  console.log('Login page')
  const context = await browser.newContext({ baseURL, viewport: { width: 1180, height: 760 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const requests = []
  page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) requests.push(u.pathname) })
  let sockets = 0
  page.on('websocket', () => sockets++)
  await page.goto('/?k=' + appKey)
  const login = page.locator('.login[data-state="login"]')
  await login.waitFor()
  await page.waitForTimeout(1500)
  assert.equal(await page.locator('.card, .topbar, .grid').count(), 0, 'no dashboard behind the login page')
  assert.deepEqual([...new Set(requests)], ['/api/v1/auth'], 'nothing but the login check is requested before signing in')
  assert.equal(sockets, 0, 'no data stream before signing in')
  const field = login.locator('#login-token')
  assert.equal(await field.getAttribute('type'), 'password')
  assert.equal(await field.evaluate(el => el === document.activeElement), true, 'the token field has focus')
  const submit = login.locator('.login-submit')
  assert.equal(await submit.isDisabled(), true, 'nothing to submit yet')
  assert.match(await login.textContent(), /Sign in.*Settings › Service and access/s)

  await field.fill('not-a-token')
  await submit.click()
  await login.locator('.login-error[role="alert"]').waitFor()
  assert.match(await login.locator('.login-error').textContent(), /not valid/)
  assert.equal(await page.locator('.card').count(), 0)
  await login.locator('.login-show').click()
  assert.equal(await field.getAttribute('type'), 'text')

  await field.fill('  ' + token + '\n')
  await field.press('Enter')
  await page.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
  await settle(page)
  assert.equal(await page.locator('.login').count(), 0)
  assert.ok(sockets >= 1, 'the data stream starts after signing in')
  assert.equal(await page.evaluate(() => localStorage.getItem('vitals.token')), token, 'remembered on this device')

  // Still signed in after a reload; no token stays in the address bar
  await page.reload()
  await page.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
  assert.equal(new URL(page.url()).search, '')

  console.log('Tokens in settings: generate, show, delete')
  await page.getByTitle('Settings', { exact: true }).click()
  const tokens = page.locator('[data-section="tokens"]')
  const rows = tokens.locator('.token-row')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 1)
  assert.equal(await rows.first().locator('.token-name').textContent(), 'Command line')
  assert.equal(await tokens.locator('[data-action="rotate"]').count(), 0)
  assert.equal(await tokens.locator('.token-new input').getAttribute('placeholder'), null)
  const shownValue = row => row.locator('.copy-row input').inputValue()
  assert.notEqual(await shownValue(rows.first()), token, 'tokens are masked until shown')
  assert.match(await shownValue(rows.first()), /•/)
  await rows.first().getByText('Show', { exact: true }).click()
  assert.equal(await shownValue(rows.first()), token)

  await tokens.locator('.token-new input').fill('iPhone')
  await tokens.getByText('Generate token', { exact: true }).click()
  await rows.nth(1).waitFor()
  assert.equal(await rows.nth(1).locator('.token-name').textContent(), 'iPhone')
  const phone = await shownValue(rows.nth(1))
  assert.match(phone, /^[A-Za-z0-9_-]{43}$/, 'a new token is shown in full once generated')
  assert.notEqual(phone, token)
  const listed = await json('/api/v1/tokens')
  assert.deepEqual(listed.map(t => t.name), ['Command line', 'iPhone'])
  assert.equal(listed[1].token, phone)
  assert.ok(listed[0].last_used > 0 && listed[1].last_used == null, 'last use is tracked per token')
  // Both tokens work at the same time
  assert.equal((await api('/api/v1/snapshot', {}, phone)).status, 200)
  assert.equal((await api('/api/v1/snapshot', {}, token)).status, 200)

  // A second device signs in with the iPhone token through a login link
  const other = await browser.newContext({ baseURL, viewport: { width: 390, height: 780 } })
  const phonePage = await other.newPage()
  phonePage.setDefaultTimeout(10000)
  await phonePage.goto('/?token=' + encodeURIComponent(phone))
  await phonePage.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
  assert.equal(new URL(phonePage.url()).search, '', 'the token is removed from the address bar')
  assert.equal(await phonePage.locator('.login').count(), 0)

  // Deletion takes two clicks. After it the secret fails, that device is back on the login page, and other tokens still work
  const del = rows.nth(1).locator('[data-action="delete"]')
  await del.click()
  assert.match(await del.textContent(), /Delete now\?/)
  assert.equal((await api('/api/v1/snapshot', {}, phone)).status, 200, 'one click does not delete')
  await del.click()
  await rows.nth(1).waitFor({ state: 'detached' })
  assert.deepEqual((await json('/api/v1/tokens')).map(t => t.name), ['Command line'])
  assert.equal((await api('/api/v1/snapshot', {}, phone)).status, 401, 'the secret stops working at once')
  assert.equal((await api('/api/v1/snapshot', {}, token)).status, 200, 'other tokens are untouched')
  await phonePage.locator('.login[data-state="login"]').waitFor()
  assert.match(await phonePage.locator('.login-error').textContent(), /no longer works/)
  assert.equal(await phonePage.locator('.card').count(), 0)
  assert.equal(await phonePage.evaluate(() => localStorage.getItem('vitals.token')), null)
  // The login page does not overflow at phone width
  assert.equal(await phonePage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true)
  // A token generated without a name
  await tokens.getByText('Generate token', { exact: true }).click()
  await rows.nth(1).waitFor()
  const again = await shownValue(rows.nth(1))
  assert.match(again, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(again, phone)
  await phonePage.locator('#login-token').fill(again)
  await phonePage.locator('.login-remember input').uncheck()
  await phonePage.locator('.login-submit').click()
  await phonePage.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
  assert.deepEqual(await phonePage.evaluate(() => [localStorage.getItem('vitals.token'), sessionStorage.getItem('vitals.token') != null]), [null, true],
    'without "stay signed in" the token lives only in this tab')

  await del.click()
  await del.click()
  await rows.nth(1).waitFor({ state: 'detached' })
  assert.equal((await api('/api/v1/snapshot', {}, again)).status, 401)
  await phonePage.locator('.login[data-state="login"]').waitFor()
  await other.close()

  console.log('Sign out')
  await page.locator('[data-action="sign-out"]').click()
  await login.waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('vitals.token')), null)
  assert.equal(await page.locator('.card, .about-grid').count(), 0)

  // The login page follows the theme and language of the desktop (known before sign-in)
  await json('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: 'skeuo', language: 'zh', color_scheme: 'light' }) })
  await page.reload()
  await login.waitFor()
  assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.scheme, document.documentElement.lang]), ['skeuo', 'light', 'zh-CN'])
  assert.match(await login.textContent(), /登录/)

  // The login page in every theme, light and dark, at desktop and phone width
  for (const theme of ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink']) {
    for (const color_scheme of ['light', 'dark']) {
      await json('/api/v1/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme, color_scheme }) })
      for (const [width, height] of [[1180, 760], [390, 700]]) {
        await page.setViewportSize({ width, height })
        await page.reload()
        await login.waitFor()
        await settle(page)
        const seen = await page.evaluate(() => {
          const box = sel => document.querySelector(sel).getBoundingClientRect()
          const inside = r => r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
          const field = document.querySelector('#login-token')
          const style = getComputedStyle(field)
          const luma = c => { const [r, g, b] = c.match(/[\d.]+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
          // Luminance of the background as seen: a translucent background is blended over every layer behind it (from <html> up)
          const behind = el => {
            const chain = []
            for (let node = el; node; node = node.parentElement) chain.unshift(node)
            let value = getComputedStyle(document.documentElement).colorScheme.includes('dark') ? 0 : 1
            for (const node of chain) {
              const [r, g, b, a = 1] = getComputedStyle(node).backgroundColor.match(/[\d.]+/g).map(Number)
              value = value * (1 - a) + ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * a
            }
            return value
          }
          return {
            theme: document.documentElement.dataset.theme,
            fits: ['.login-card', '#login-token', '.login-submit', '.login-remember'].every(sel => inside(box(sel))),
            sideways: document.documentElement.scrollWidth > innerWidth + 1,
            // The text in the field stands out from its background
            contrast: Math.abs(luma(style.color) - behind(field)),
            font: parseFloat(style.fontSize),
          }
        })
        const what = `${theme} ${color_scheme} @${width}`
        assert.equal(seen.theme, theme, what)
        assert.ok(seen.fits, `${what}: the login card and its controls are inside the viewport`)
        assert.equal(seen.sideways, false, `${what}: no sideways scroll`)
        assert.ok(seen.contrast > 0.35, `${what}: the token field is readable (contrast ${seen.contrast.toFixed(2)})`)
        if (width === 390) assert.ok(seen.font >= 16, `${what}: the field must not trigger iOS focus zoom`)
      }
    }
  }
  await page.setViewportSize({ width: 1180, height: 760 })

  // With no tokens at all, nobody can sign in (it does not mean that everybody can)
  const all = await json('/api/v1/tokens')
  await api('/api/v1/tokens/' + all[0].id, { method: 'DELETE' })
  assert.equal((await api('/api/v1/snapshot')).status, 401)
  assert.equal((await api('/api/v1/snapshot', {}, null)).status, 401)
  assert.equal((await api('/api/v1/snapshot', {}, '')).status, 401)

  assert.deepEqual(errors, [], 'Browser errors: ' + errors.join('\n'))
  await context.close()
})

console.log('Login and tokens passed')
