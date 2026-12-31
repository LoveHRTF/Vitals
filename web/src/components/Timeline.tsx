import { tr } from '../i18n'
// 状态色带（DESIGN §6）：内存压力 / 电池充放电。只有几种取值的状态量画成折线就是一条平线，用色带一眼能看出什么时候变过。
// 电量曲线在上面的图里，这里不再重复画。
import { useEffect, useRef } from 'react'
import { api } from '../api'
import { palette } from '../theme'

export function Timeline({ kind, from, to }: { kind: 'pressure' | 'battery'; from: number; to: number }) {
  const cvRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let cancelled = false
    const span = to - from
    const step = Math.max(1, Math.floor(span / 600))
    const name = kind === 'pressure' ? 'mem.pressure' : 'batt.charging'
    api.history([name], from, to, step).then((r) => {
      if (cancelled) return
      const cv = cvRef.current
      if (!cv) return
      const dpr = window.devicePixelRatio || 1
      const cssW = cv.parentElement?.clientWidth ?? 800
      const cssH = 34
      cv.width = cssW * dpr
      cv.height = cssH * dpr
      cv.style.width = `${cssW}px`
      cv.style.height = `${cssH}px`
      const ctx = cv.getContext('2d')!
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, cssW, cssH)
      const colors = palette()
      // 每种状态的颜色和图例
      const states: [string, string][] = kind === 'pressure'
        ? [[tr('Normal', '正常'), colors.green], [tr('Warning', '警告'), colors.amber], [tr('Critical', '严重'), colors.red]]
        : [[tr('On battery', '用电池'), colors.green], [tr('Charging', '充电'), colors.blue]]
      const stateOf = (v: number) => (kind === 'pressure' ? (v >= 2 ? 2 : v >= 1 ? 1 : 0) : v >= 0.5 ? 1 : 0)
      const bandH = cssH - 14
      ctx.fillStyle = colors.track
      ctx.fillRect(0, 0, cssW, bandH)
      let prevT = from
      for (const [t, v] of r.series[name] ?? []) {
        const x1 = ((prevT - from) / span) * cssW
        const x2 = ((t - from) / span) * cssW
        ctx.fillStyle = states[stateOf(v)][1]
        ctx.globalAlpha = 0.75
        ctx.fillRect(x1, 0, Math.max(1, x2 - x1), bandH)
        ctx.globalAlpha = 1
        prevT = t
      }
      // 图例：各用自己的颜色，位置按文字宽度排
      ctx.font = '10px -apple-system, sans-serif'
      let x = 4
      for (const [text, color] of states) {
        ctx.fillStyle = color
        ctx.fillText(text, x, bandH + 11)
        x += ctx.measureText(text).width + 14
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [kind, from, to])

  return (
    <div className="timeline-wrap" style={{ marginTop: 16 }}>
      <div className="section-title">{kind === 'pressure' ? tr('Memory pressure', '内存压力') : tr('Charging', '充电状态')}</div>
      <canvas ref={cvRef} />
    </div>
  )
}
