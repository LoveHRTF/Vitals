import { tr } from '../i18n'
// {tr('CPU utilization by core', '逐核 CPU 利用率热力图')}（DESIGN §6：单色相 sequential 渐变，绿 ramp 浅→深）
// canvas 渲染：{tr('Rows: cores', '行 = 核')} (按服务端 core_types 的顺序与标签），列 = 时间桶。
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { coreGroups, coreLabel } from '../cores'
import { useStore } from '../store'

const COLS = 240

// 绿 ramp：浅 #d1fae5 → 深 #065f46（dataviz sequential 单色相）
function ramp(t: number): string {
  // t: 0..1 → 插值 (209,250,229) → (6,95,70)
  const a = [209, 250, 229]
  const b = [6, 95, 70]
  const c = a.map((av, i) => Math.round(av + (b[i] - av) * t))
  return `rgb(${c[0]},${c[1]},${c[2]})`
}

export function Heatmap({ from, to }: { from: number; to: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [hoverInfo, setHoverInfo] = useState<string | null>(null)
  const [rangeLabel, setRangeLabel] = useState<'24h' | '7d'>('24h')
  const [data, setData] = useState<number[][] | null>(null) // [core][col]
  // 核数与标签来自本机实际拓扑（以前写死 16 核、前 4 个是 E 核）
  const device = useStore((st) => st.snapshot?.device)
  const perCoreN = useStore((st) => st.snapshot?.cpu.per_core.length ?? 0)
  const groupKey = JSON.stringify(device?.core_types ?? device?.cores ?? null)
  const groups = useMemo(() => coreGroups(device, perCoreN), [groupKey, perCoreN]) // eslint-disable-line react-hooks/exhaustive-deps
  const nCores = perCoreN || groups.reduce((n, g) => n + g.count, 0)

  // 拉逐核序列
  useEffect(() => {
    let cancelled = false
    const span = to - from
    // 目标桶宽：240 列
    const step = Math.max(1, Math.floor(span / COLS))
    const series = Array.from({ length: nCores }, (_, i) => `cpu.core.${i}`)
    api.history(series, from, to, step).then((r) => {
      if (cancelled) return
      // 各序列对齐到相同时间桶
      const cols: number[][] = Array.from({ length: nCores }, () => [])
      const baseTs = (r.series['cpu.core.0'] ?? []).map(([t]) => t)
      for (let c = 0; c < nCores; c++) {
        const m = new Map((r.series[`cpu.core.${c}`] ?? []).map(([t, v]) => [t, v]))
        for (const t of baseTs) cols[c].push(m.get(t) ?? NaN)
      }
      setData(cols)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [from, to, nCores])

  // 渲染
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv || !data) return
    const dpr = window.devicePixelRatio || 1
    const cssW = cv.parentElement?.clientWidth ?? 800
    const rowH = 18
    const labelW = 52
    const cssH = nCores * rowH + 26
    cv.width = cssW * dpr
    cv.height = cssH * dpr
    cv.style.width = `${cssW}px`
    cv.style.height = `${cssH}px`
    const ctx = cv.getContext('2d')!
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, cssW, cssH)
    const gridW = cssW - labelW
    const cellW = gridW / COLS
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    ctx.font = '11px -apple-system, sans-serif'
    for (let c = 0; c < nCores; c++) {
      const y = 22 + c * rowH
      // 行标签：E-first 映射（实测 M3 Max: 0-3 = E）
      const label = coreLabel(groups, c)
      ctx.fillStyle = isDark ? '#9aa0a6' : '#5f6368'
      ctx.fillText(label, 4, y + 12)
      for (let col = 0; col < COLS; col++) {
        const v = data[c][col]
        const x = labelW + col * cellW
        if (v == null || !isFinite(v)) {
          ctx.fillStyle = isDark ? '#1c1e22' : '#eef0f2'
        } else {
          ctx.fillStyle = ramp(Math.min(1, Math.max(0, v)))
        }
        ctx.fillRect(x, y, Math.ceil(cellW), rowH - 2)
      }
    }
    // 时间轴刻度
    ctx.fillStyle = isDark ? '#9aa0a6' : '#5f6368'
    const ticks = 6
    for (let i = 0; i <= ticks; i++) {
      const t = from + ((to - from) * i) / ticks
      const x = labelW + (gridW * i) / ticks
      const d = new Date(t * 1000)
      const s = to - from > 86400 ? `${d.getMonth() + 1}/${d.getDate()}` : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      ctx.fillText(s, x - 14, 12)
    }
  }, [data, from, to, nCores, groups])

  const onMove = (e: React.MouseEvent) => {
    const cv = canvasRef.current
    if (!cv || !data) return
    const rect = cv.getBoundingClientRect()
    const labelW = 52
    const x = e.clientX - rect.left - labelW
    const y = e.clientY - rect.top - 22
    const col = Math.floor((x / (rect.width - labelW)) * COLS)
    const row = Math.floor(y / 18)
    if (col < 0 || col >= COLS || row < 0 || row >= nCores) { setHoverInfo(null); return }
    const v = data[row][col]
    const label = coreLabel(groups, row)
    setHoverInfo(`${label} · ${v != null && isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—'}`)
  }

  return (
    <div className="heatmap-wrap" style={{ marginTop: 16 }}>
      <div className="section-title" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        {tr('CPU utilization by core', '逐核 CPU 利用率热力图')}
        <button className="icon-btn" style={{ width: 'auto', padding: '2px 8px', fontSize: 11 }}
          onClick={() => setRangeLabel((l) => (l === '24h' ? '7d' : '24h'))}>
          {rangeLabel === '24h' ? tr('Show 7d', '切 7d') : tr('Show 24h', '切 24h')}
        </button>
        {hoverInfo && <span style={{ color: 'var(--text2)', fontWeight: 400 }}>{hoverInfo}</span>}
      </div>
      <canvas ref={canvasRef} onMouseMove={onMove} onMouseLeave={() => setHoverInfo(null)} />
      <div className="hint">{tr('Rows: cores', '行 = 核')} ({groups.map((g) => `${g.label}×${g.count}`).join(' · ')}) · {tr('Columns: time intervals · Darker green means higher utilization', '列 = 时间桶 · 绿越深利用率越高')}</div>
    </div>
  )
}