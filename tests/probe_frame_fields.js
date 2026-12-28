import { chromium } from 'playwright'
const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(1500)
const frames = await page.evaluate(() => new Promise((resolve) => {
  const ws = new WebSocket('ws://127.0.0.1:8787/api/v1/stream')
  const out = []
  ws.onmessage = (ev) => {
    const f = JSON.parse(ev.data)
    out.push({
      ts: f.ts_ms,
      cpu_util: f.cpu?.util,
      cpu_pkgW: f.cpu?.package_w,
      cpu_temp: f.cpu?.temp_c,
      gpu_power: f.gpu?.power_w,
      ane_power: f.ane?.power_w,
      mem_used: f.mem?.used_gb,
      disk_r: f.disk?.read_mbs,
      net_rx: f.net ? Object.values(f.net).reduce((s,i)=>s+i.rx_mbs,0) : null,
    })
    if (out.length >= 5) { ws.close(); resolve(out) }
  }
  setTimeout(() => { ws.close(); resolve(out) }, 8000)
}))
for (const f of frames) {
  console.log(`ts=${f.ts} util=${(f.cpu_util*100).toFixed(1)}% pkgW=${f.cpu_pkgW?.toFixed?.(2)} temp=${f.cpu_temp?.toFixed?.(1)} gpuW=${f.gpu_power?.toFixed?.(2)} mem=${f.mem_used?.toFixed?.(1)} diskR=${f.disk_r?.toFixed?.(2)} netRx=${f.net_rx?.toFixed?.(2)}`)
}
await browser.close()
