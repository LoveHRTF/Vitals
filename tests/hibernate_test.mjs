// Intercept the same sleep handoff as the Tauri plugin. Only the five numeric
// fields survive WebView destruction, even when the page has access to tokens.
import assert from 'node:assert/strict'
import { withUi, settle } from './ui_fixture.mjs'

await withUi(async page => {
  const actions = []
  await page.route('**/__panel/sleep/**', route => {
    actions.push(new URL(route.request().url()).pathname.split('/').pop())
    return route.fulfill({ status: 204 })
  })
  const sleep = () => page.evaluate(() => window.dispatchEvent(new Event('vitals-sleep')))
  await page.setViewportSize({ width: 970, height: 570 })
  await page.goto('/?app=1')
  await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  await settle(page)
  const lazy = () => page.evaluate(() => performance.getEntriesByType('resource')
    .map(r => new URL(r.name).pathname).filter(path => /\/(About|ExpandedChart)-.*\.js$/.test(path)))
  assert.deepEqual(await lazy(), [])
  await page.locator('.time-presets').getByText('1h', { exact: true }).click()
  // Changing the range refetches history and clears the charts until it lands. Wait for one to come
  // back, or the scroll below outruns the request and no chart is left to count.
  await page.locator('.spark-plot svg').first().waitFor()
  const main = page.locator('.app > .main')
  const top = await main.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop })
  assert.ok(top > 0)
  await page.waitForFunction(() => !document.querySelector('[data-card="cpu"] .spark svg'))
  // Cards that just entered the viewport draw their charts on the observer's next callback, so
  // wait for one instead of counting immediately.
  await page.locator('.spark-plot svg').first().waitFor()
  const slept = page.waitForRequest('**/__panel/sleep/**')
  await sleep()
  const state = new URL((await slept).url()).pathname.split('/').pop()
  assert.match(state, new RegExp('^0,' + top + ',3600,0,[01]$'))
  await page.goto('/?app=1&v=resume#' + state)
  await page.locator('.time-presets .active').filter({ hasText: '1h' }).waitFor()
  await page.waitForFunction(top => Math.abs(document.querySelector('.main').scrollTop - top) < 2, top)
  assert.equal(new URL(page.url()).hash, '')
  await main.evaluate(el => { el.scrollTop = 0 })
  await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  await page.locator('.settings-btn').click()
  const draft = page.locator('.token-new input')
  await draft.fill('unfinished')
  assert.equal((await lazy()).length, 1)
  await sleep()
  await page.waitForTimeout(200)
  assert.equal(actions.length, 1, 'pending input keeps the window alive')
  assert.equal(await draft.inputValue(), 'unfinished')
  await draft.fill('')
  const settings = page.waitForRequest('**/__panel/sleep/**')
  await sleep()
  assert.match((await settings).url(), /sleep\/1,\d+,3600,0,[01]$/)
})
console.log('Dashboard sleep, lazy loading and viewport charts passed')
