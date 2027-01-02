// Each test gets its own temporary data directory and an OS-assigned loopback port. It never falls back to the user's 8787.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright')
const daemon = fileURLToPath(new URL('../target/debug/vitalsd', import.meta.url))

async function start(server) {
  const lines = createInterface({ input: server.stdout })
  const timeout = setTimeout(() => lines.close(), 30000)
  try {
    for await (const line of lines) {
      const addr = line.match(/vitalsd listening on (127\.0\.0\.1:\d+)/)
      if (addr) return 'http://' + addr[1]
    }
    throw new Error('Test server failed to start')
  } finally {
    clearTimeout(timeout)
    lines.close()
    server.stdout.resume()
  }
}

// Waits for the entrance animations to end: cards arrive with an offset and a scale, so measure only after they settle.
// Animations that loop forever are skipped.
export const settle = page => page.evaluate(() => Promise.all(document.getAnimations()
  .filter(a => a.effect?.getComputedTiming().endTime !== Infinity)
  .map(a => a.finished.catch(() => {}))).then(() => {}))

// Whether the menu is fully on top: at a grid of points inside it the topmost element must be the menu itself (no chart
// or card content over it), and the whole menu must be inside the viewport, not clipped.
export const menuOnTop = page => onTop(page, '.card-menu-pop')

// The same check for any overlay (chart hover tooltips too). A tooltip takes no pointer events, so it is made to take
// them while the points are probed.
export const onTop = (page, selector) => page.evaluate(selector => {
  const pop = document.querySelector(selector)
  const events = pop.style.pointerEvents
  pop.style.pointerEvents = 'auto'
  const r = pop.getBoundingClientRect()
  const covered = []
  for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) {
    const x = r.left + r.width * i / 6, y = r.top + r.height * j / 6
    const top = document.elementFromPoint(x, y)
    if (!pop.contains(top)) covered.push(`${Math.round(x)},${Math.round(y)}: ${top?.className?.baseVal ?? top?.className ?? top?.tagName}`)
  }
  pop.style.pointerEvents = events
  const style = getComputedStyle(pop)
  const alpha = Number((style.backgroundColor.match(/[\d.]+/g) ?? [])[3] ?? 1)
  const blur = Number((/blur\(([\d.]+)px\)/.exec(style.backdropFilter || style.webkitBackdropFilter || '') ?? [])[1] ?? 0)
  return {
    covered,
    inView: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
    whole: pop.scrollWidth <= pop.clientWidth + 1 && pop.scrollHeight <= pop.clientHeight + 1,
    readable: alpha >= 0.85 || blur >= 20 || style.backgroundImage !== 'none',
    parent: pop.parentElement.tagName,
  }
}, selector)

// Starts a separate test server (own data directory, OS-assigned loopback port) and a browser, and stops both afterwards.
// `args` are appended to the server arguments (for example --require-token).
// The test stands in for the app: it gives the server an app key, and a page opened with ?k=<appKey> can change
// settings, as a window of the app can. A page opened without it is the web version.
export async function withServer(args, run) {
  const home = await mkdtemp(join(tmpdir(), 'vitals-ui-'))
  const appKey = randomBytes(32).toString('base64url')
  const env = { ...process.env, VITALS_HOME: home, RUST_LOG: 'vitalsd=info', VITALS_APP_KEY: appKey }
  let server, browser
  try {
    execFileSync(daemon, ['--seed-fixture', '1d'], { env, timeout: 30000 })
    server = spawn(daemon, ['--serve', '--bind', '127.0.0.1:0', ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    const baseURL = await start(server)
    browser = await chromium.launch()
    await run({ baseURL, browser, env, home, daemon, appKey })
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit')
      server.kill('SIGINT')
      const timer = setTimeout(() => server.kill('SIGKILL'), 3000)
      await stopped
      clearTimeout(timer)
    }
    await browser?.close()
    await rm(home, { recursive: true, force: true })
  }
}

export async function withUi(test) {
  await withServer([], async ({ baseURL, browser, appKey }) => {
    const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(10000)
    // A direct request in a test stands for the native side of the app (its menus), which sends the key.
    const post = page.request.post.bind(page.request)
    page.request.post = (url, options = {}) => post(url, { ...options, headers: { 'X-Vitals-App': appKey, ...options.headers } })
    const errors = []
    page.on('crash', () => errors.push('renderer crash'))
    page.on('pageerror', e => { errors.push(e.message); if (process.env.VITALS_TEST_DEBUG) console.log('PAGEERROR', e.message) })
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    const stream = page.waitForEvent('websocket', ws => new URL(ws.url()).pathname === '/api/v1/stream')
    // The key stays with the tab, so later page.goto('/') calls are still the app.
    await page.goto('/?k=' + appKey)
    const ws = await stream
    const nextFrame = async () => JSON.parse((await ws.waitForEvent('framereceived', { timeout: 10000 })).payload)
    const first = await nextFrame()
    const second = await nextFrame()
    assert.ok(second.ts_ms > first.ts_ms, 'WebSocket timestamps must advance')
    await page.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
    await settle(page)
    await test(page, { appKey, baseURL, browser })
    assert.deepEqual(errors, [], 'Browser errors: ' + errors.join('\n'))
  })
}
