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

export async function withUi(test) {
  const home = await mkdtemp(join(tmpdir(), 'vitals-ui-'))
  const env = { ...process.env, VITALS_HOME: home, RUST_LOG: 'vitalsd=info' }
  let server, browser
  try {
    execFileSync(daemon, ['--seed-fixture', '1d'], { env, timeout: 30000 })
    server = spawn(daemon, ['--serve', '--bind', '127.0.0.1:0'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    const baseURL = await start(server)
    browser = await chromium.launch()
    const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('crash', () => errors.push('renderer crash'))
    page.on('pageerror', e => errors.push(e.message))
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
