import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 720 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const read = () => page.evaluate(() => document.querySelector('[data-card="cpu"] .card-value')?.textContent)
let changes = 0, prev = await read()
const t0 = Date.now()
for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); const v = await read(); if (v !== prev) { changes++; prev = v } }
console.log(`idle: ${changes} changes in 4s (cpu values)`)
console.log('build:', await page.evaluate(async () => (await fetch('/api/v1/config?token=7a7d6addf17e659cc75d5a36')).json().then(d=>d.build)))
await browser.close()
