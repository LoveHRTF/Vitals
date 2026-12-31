// 每个测试独占临时数据目录和系统分配的回环端口，绝不回退到用户的 8787。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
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

// 等入场动画放完（卡片是带着位移和缩放进来的，量尺寸前要等它落定）。无限循环的动画不等。
export const settle = page => page.evaluate(() => Promise.all(document.getAnimations()
  .filter(a => a.effect?.getComputedTiming().endTime !== Infinity)
  .map(a => a.finished.catch(() => {}))).then(() => {}))

// 菜单是不是完整地压在最上面：菜单范围内取一排点，每个点最上层的元素都得是菜单自己（没有图表、卡片内容盖在上面），
// 而且整个菜单在视口里、没有被裁掉
export const menuOnTop = page => onTop(page, '.card-menu-pop')

// 同样的检查用在任何浮层上（图表的悬停提示框也是）。提示框不接收鼠标事件，取点之前先临时让它接收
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

// 起一个独立的测试服务（自己的数据目录、系统分配的回环端口）和浏览器，用完收掉。
// args 追加在启动参数后面（比如 --require-token）。
export async function withServer(args, run) {
  const home = await mkdtemp(join(tmpdir(), 'vitals-ui-'))
  const env = { ...process.env, VITALS_HOME: home, RUST_LOG: 'vitalsd=info' }
  let server, browser
  try {
    execFileSync(daemon, ['--seed-fixture', '1d'], { env, timeout: 30000 })
    server = spawn(daemon, ['--serve', '--bind', '127.0.0.1:0', ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    const baseURL = await start(server)
    browser = await chromium.launch()
    await run({ baseURL, browser, env, home, daemon })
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
  await withServer([], async ({ baseURL, browser }) => {
    const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('crash', () => errors.push('renderer crash'))
    page.on('pageerror', e => { errors.push(e.message); if (process.env.VITALS_TEST_DEBUG) console.log('PAGEERROR', e.message) })
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    const stream = page.waitForEvent('websocket', ws => ws.url().endsWith('/api/v1/stream'))
    await page.goto('/')
    const ws = await stream
    const nextFrame = async () => JSON.parse((await ws.waitForEvent('framereceived', { timeout: 10000 })).payload)
    const first = await nextFrame()
    const second = await nextFrame()
    assert.ok(second.ts_ms > first.ts_ms, 'WebSocket timestamps must advance')
    await page.locator('[data-card="cpu"] .spark-plot path').first().waitFor()
    await settle(page)
    await test(page)
    assert.deepEqual(errors, [], 'Browser errors: ' + errors.join('\n'))
  })
}
