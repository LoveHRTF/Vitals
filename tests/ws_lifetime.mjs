import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
const wsLogs = []
page.on('console', m => { const t=m.text(); if (t.includes('ws') || t.includes('WS') || t.includes('stream')) wsLogs.push(t.slice(0,120)) })
page.on('pageerror', e => wsLogs.push('PAGEERROR ' + String(e).slice(0,150)))
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
for (let i = 0; i < 9; i++) {
  await page.waitForTimeout(5000)
  const badge = await page.evaluate(() => document.querySelector('.live-badge')?.className)
  console.log(`t+${(i+1)*5}s badge="${badge}"`)
}
console.log('console logs:', wsLogs.slice(0, 10))
await browser.close()
