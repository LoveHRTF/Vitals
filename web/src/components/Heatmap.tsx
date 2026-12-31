import { tr } from '../i18n'
// Per-core CPU utilization on a canvas: one row per core, one column per time bucket.
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { palette } from '../theme'
import { coreGroups, coreLabel } from '../cores'
import { useStore } from '../store'

const COLS = 240

// Single-hue sequential ramp: #d1fae5 (light) → #065f46 (dark)
function ramp(t: number): string {
  const a = [209, 250, 229]
  const b = [6, 95, 70]
  const c = a.map((av, i) => Math.round(av + (b[i] - av) * t))
  return `rgb(${c[0]},${c[1]},${c[2]})`
}

export function Heatmap({ from, to }: { from: number; to: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [hoverInfo, setHoverInfo] = useState<string | null>(null)
  const [data, setData] = useState<number[][] | null>(null) // [core][col]
  const device = useStore((st) => st.snapshot?.device)
  const perCoreN = useStore((st) => st.snapshot?.cpu.per_core.length ?? 0)
  const groupKey = JSON.stringify(device?.core_types ?? device?.cores ?? null)
  const groups = useMemo(() => coreGroups(device, perCoreN), [groupKey, perCoreN]) // eslint-disable-line react-hooks/exhaustive-deps
  const nCores = perCoreN || groups.reduce((n, g) => n + g.count, 0)

  useEffect(() => {
    let cancelled = false
    const span = to - from
    const step = Math.max(1, Math.floor(span / COLS))
    const series = Array.from({ length: nCores }, (_, i) => `cpu.core.${i}`)
    api.history(series, from, to, step).then((r) => {
      if (cancelled) return
      // Align every series to the time buckets of core 0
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
    const colors = palette()
    ctx.font = '11px -apple-system, sans-serif'
    for (let c = 0; c < nCores; c++) {
      const y = 22 + c * rowH
      const label = coreLabel(groups, c)
      ctx.fillStyle = colors.text2
      ctx.fillText(label, 4, y + 12)
      for (let col = 0; col < COLS; col++) {
        const v = data[c][col]
        const x = labelW + col * cellW
        if (v == null || !isFinite(v)) {
          ctx.fillStyle = colors.track
        } else {
          ctx.fillStyle = ramp(Math.min(1, Math.max(0, v)))
        }
        ctx.fillRect(x, y, Math.ceil(cellW), rowH - 2)
      }
    }
    ctx.fillStyle = colors.text2
    // The tick count follows the width, because 7 labels overlap on a narrow screen.
    // The first and last are aligned to the edges so they stay on the canvas.
    const ticks = Math.max(2, Math.min(6, Math.floor(gridW / 110)))
    for (let i = 0; i <= ticks; i++) {
      const t = from + ((to - from) * i) / ticks
      const x = labelW + (gridW * i) / ticks
      const d = new Date(t * 1000)
      const s = to - from > 86400 ? `${d.getMonth() + 1}/${d.getDate()}` : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      ctx.textAlign = i === 0 ? 'left' : i === ticks ? 'right' : 'center'
      ctx.fillText(s, x, 12)
    }
    ctx.textAlign = 'left'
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
        {tr('Utilization by core', '逐核利用率')}
        {hoverInfo && <span style={{ color: 'var(--text2)', fontWeight: 400 }}>{hoverInfo}</span>}
      </div>
      <canvas ref={canvasRef} onMouseMove={onMove} onMouseLeave={() => setHoverInfo(null)} />
      <div className="hint">{tr('One row per core; darker means busier.', '一行一个核，颜色越深利用率越高。')}</div>
    </div>
  )
}