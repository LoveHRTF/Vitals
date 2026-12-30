import { tr } from '../i18n'
// state timeline（DESIGN §6）：内存压力 / 电池充放电 彩色带。
import { useEffect, useRef } from 'react'
import { api } from '../api'

export function Timeline({ kind, from, to }: { kind: 'pressure' | 'battery'; from: number; to: number }) {
  const cvRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let cancelled = false
    const span = to - from
    const step = Math.max(1, Math.floor(span / 600))
    const series = kind === 'pressure' ? ['mem.pressure'] : ['batt.charging', 'batt.pct']
    api.history(series, from, to, step).then((r) => {
      if (cancelled) return
      const cv = cvRef.current
      if (!cv) return
      const dpr = window.devicePixelRatio || 1
      const cssW = cv.parentElement?.clientWidth ?? 800
      const cssH = kind === 'pressure' ? 34 : 60
      cv.width = cssW * dpr
      cv.height = cssH * dpr
      cv.style.width = `${cssW}px`
      cv.style.height = `${cssH}px`
      const ctx = cv.getContext('2d')!
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, cssW, cssH)
      const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
      ctx.fillStyle = isDark ? '#1c1e22' : '#eef0f2'
      ctx.fillRect(0, 0, cssW, cssH)

      if (kind === 'pressure') {
        const rows = r.series['mem.pressure'] ?? []
        const bandH = cssH - 14
        let prevT = from
        for (const [t, v] of rows) {
          const x1 = ((prevT - from) / span) * cssW
          const x2 = ((t - from) / span) * cssW
          ctx.fillStyle = v >= 2 ? '#ef4444' : v >= 1 ? '#d97706' : '#10b981'
          ctx.globalAlpha = 0.75
          ctx.fillRect(x1, 0, Math.max(1, x2 - x1), bandH)
          ctx.globalAlpha = 1
          prevT = t
        }
        ctx.fillStyle = isDark ? '#9aa0a6' : '#5f6368'
        ctx.font = '10px -apple-system, sans-serif'
        ctx.fillText('normal', 4, bandH + 10)
        ctx.fillStyle = '#d97706'; ctx.fillText('warn', 60, bandH + 10)
        ctx.fillStyle = '#ef4444'; ctx.fillText('critical', 100, bandH + 10)
      } else {
        // 充电带
        const chg = r.series['batt.charging'] ?? []
        const bandH = 16
        let prevT = from
        for (const [t, v] of chg) {
          const x1 = ((prevT - from) / span) * cssW
          const x2 = ((t - from) / span) * cssW
          ctx.fillStyle = v >= 0.5 ? '#3b82f6' : '#10b981'
          ctx.globalAlpha = 0.7
          ctx.fillRect(x1, 0, Math.max(1, x2 - x1), bandH)
          ctx.globalAlpha = 1
          prevT = t
        }
        // 电量线
        const pct = r.series['batt.pct'] ?? []
        if (pct.length > 1) {
          ctx.strokeStyle = '#10b981'
          ctx.lineWidth = 1.5
          ctx.beginPath()
          pct.forEach(([t, v], i) => {
            const x = ((t - from) / span) * cssW
            const y = bandH + 8 + (1 - v) * (cssH - bandH - 16)
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
          })
          ctx.stroke()
        }
        ctx.fillStyle = isDark ? '#9aa0a6' : '#5f6368'
        ctx.font = '10px -apple-system, sans-serif'
        ctx.fillText(tr('Charging (blue) / discharging (green) · Lower line shows charge %', '充电(蓝)/放电(绿) · 下线 = 电量%'), 4, cssH - 4)
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [kind, from, to])

  return (
    <div className="timeline-wrap" style={{ marginTop: 16 }}>
      <div className="section-title">{kind === 'pressure' ? tr('Memory pressure over time', '内存压力时间线') : tr('Charging history', '电池充放电时间线')}</div>
      <canvas ref={cvRef} />
    </div>
  )
}