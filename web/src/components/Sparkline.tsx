// 手写 SVG sparkline（DESIGN §6：单序列面积图，线 2px，填充 12%，≤300 点，零依赖）
// 补17：yDomain 固定纵轴（CPU 卡三模式 0–100%）；multi 多序列线（分类型/逐核心）。
// hover：crosshair + tooltip（时间 + 数值；多序列逐序列列值）。
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { splitAtGaps } from '../gaps'

export interface SparkPoint { t: number; v: number }

// 悬停提示框。画到 <body> 下（portal）、钉在视口上：它不属于任何卡片，所以不会被卡片裁掉，
// 也不会被下面的图表、旁边的卡片盖住（菜单栏面板里卡片又窄又矮，以前提示框一半被下一张图压着）。
// 默认在光标右上方；右边放不下就翻到左边，上下不出视口。
function SparkTip({ x, y, rows, children }: { x: number; y: number; rows: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = x + 12
    if (left + w > window.innerWidth - 6) left = x - 12 - w
    left = Math.max(6, Math.min(left, window.innerWidth - w - 6))
    const top = Math.max(6, Math.min(y - 30 - rows * 6, window.innerHeight - h - 6))
    el.style.left = `${Math.round(left)}px`
    el.style.top = `${Math.round(top)}px`
    el.style.visibility = 'visible'
  })
  return createPortal(
    <div ref={ref} className="spark-tooltip" style={{ left: 0, top: 0, visibility: 'hidden' }}>{children}</div>,
    document.body,
  )
}
export interface SparkSeries { points: SparkPoint[]; color: string; label?: string; dash?: number[] }

interface Props {
  points: SparkPoint[]
  color: string
  height?: number
  formatValue?: (v: number) => string
  formatTime?: (t: number) => string
  /** 历史模式的窗口边界 [from, to]：x 轴按窗口缩放，数据不足时缺失部分留空而非拉伸 */
  xDomain?: [number, number]
  /** 固定纵轴（CPU 卡模式 0–100%）；缺省按数据自动缩放 */
  yDomain?: [number, number]
  /** 纵轴下限**固定**为该值（用户反馈 2026-12-29：功耗/rpm/速率/进程数等非负量从 0 起轴；
   *  旧语义只防负刻度——idle 数据 min 0.3W 时轴仍从 0.3 开始） */
  yFloor?: number
  /** 多序列（补17）：提供时按线渲染（无面积填充），单序列走 points/color */
  multi?: SparkSeries[]
  /** 补18b：隐藏纵坐标列（逐核心·全部 的 16 行细图，轴固定 0–100 不逐行标） */
  hideYAxis?: boolean
}

const W = 300

export function Sparkline({ points, color, height = 44, formatValue, formatTime, xDomain, yDomain, yFloor, multi, hideYAxis }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  // 面积填充的渐变（上下两端的不透明度由界面风格的 CSS 变量给；默认风格两端相同 = 平涂）
  const gradientId = `spark${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [hover, setHover] = useState<{ x: number; y: number; px: number; py: number; t: number } | null>(null)

  const series: SparkSeries[] = multi && multi.length ? multi : [{ points, color }]

  const { paths, min, max } = useMemo(() => {
    let mn = Infinity, mx = -Infinity
    for (const s of series) {
      for (const p of s.points) { if (p.v == null || !isFinite(p.v)) continue; if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v }
    }
    if (!isFinite(mn)) { mn = 0; mx = 0 }
    if (yDomain) { mn = yDomain[0]; mx = yDomain[1] }
    // 用户反馈 2026-12-29：yFloor = 轴下限固定值（非负量从 0 起轴，不再随数据 min 上移）
    if (yFloor != null) { mn = yFloor; if (mx < mn) mx = mn }
    if (mx - mn < 1e-9) {
      if (yFloor != null) { mx = mn > 0 ? mn * 1.25 : 1 } // 全 0 数据：轴 0..1，不冒负数
      else { mn -= 0.5; mx += 0.5 }
    }
    let t0 = xDomain ? xDomain[0] : Infinity
    let t1 = xDomain ? xDomain[1] : -Infinity
    for (const s of series) {
      const valid = s.points.filter((p) => p.v != null && isFinite(p.v))
      if (!valid.length) continue
      if (!xDomain) {
        t0 = Math.min(t0, valid[0].t)
        t1 = Math.max(t1, valid[valid.length - 1].t)
      }
    }
    if (!isFinite(t0)) { t0 = 0; t1 = 1 }
    const span = Math.max(1, t1 - t0)
    const H = height
    const X = (t: number) => ((t - t0) / span) * W
    const Y = (v: number) => H - 3 - ((v - mn) / (mx - mn)) * (H - 6)
    const out = series.map((s, si) => {
      const pts = s.points.filter((p) => p.v != null && isFinite(p.v))
      if (pts.length < 2) return { d: '', area: '', color: s.color, filled: false }
      const filled = !multi || si === 0
      // 缺数据的那一段不连线：按采样间隔切成几段，每段各画各的线和面积
      let d = '', area = ''
      for (const run of splitAtGaps(pts)) {
        let seg = `M ${X(run[0].t).toFixed(1)} ${Y(run[0].v).toFixed(1)}`
        // 孤零零的一个点：画成半个单位长的短线，不然看不见
        if (run.length === 1) seg += ` L ${(X(run[0].t) + 0.5).toFixed(1)} ${Y(run[0].v).toFixed(1)}`
        for (let i = 1; i < run.length; i++) seg += ` L ${X(run[i].t).toFixed(1)} ${Y(run[i].v).toFixed(1)}`
        d += (d ? ' ' : '') + seg
        if (filled) area += `${area ? ' ' : ''}${seg} L ${X(run[run.length - 1].t).toFixed(1)} ${H} L ${X(run[0].t).toFixed(1)} ${H} Z`
      }
      return { d, area, color: s.color, filled }
    })
    return { paths: out, min: mn, max: mx }
  }, [series, height, xDomain, yDomain, yFloor]) // eslint-disable-line react-hooks/exhaustive-deps

  const onMove = (e: React.MouseEvent) => {
    const el = plotRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const fx = (e.clientX - rect.left) / rect.width
    let t0 = xDomain ? xDomain[0] : Infinity
    let t1 = xDomain ? xDomain[1] : -Infinity
    for (const s of series) {
      const valid = s.points.filter((p) => p.v != null && isFinite(p.v))
      if (!valid.length) continue
      if (!xDomain) { t0 = Math.min(t0, valid[0].t); t1 = Math.max(t1, valid[valid.length - 1].t) }
    }
    if (!isFinite(t0)) return
    const target = t0 + fx * Math.max(1, t1 - t0)
    // 全体序列点里找最近时间
    let best: SparkPoint | null = null
    for (const s of series) {
      for (const p of s.points) {
        if (p.v == null || !isFinite(p.v)) continue
        if (!best || Math.abs(p.t - target) < Math.abs(best.t - target)) best = p
      }
    }
    if (!best) return
    const H = height
    const Y = (v: number) => H - 3 - ((v - min) / Math.max(1e-9, max - min)) * (H - 6)
    const x = fx * rect.width
    const y = Y(best.v) * (rect.height / H)
    setHover({ x, y, px: rect.left + x, py: rect.top + y, t: best.t })
  }
  // 提示框钉在视口上：页面一滚，光标下面就不是原来那一点了，收起来
  const hovering = hover != null
  useEffect(() => {
    if (!hovering) return
    const hide = () => setHover(null)
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [hovering])

  const fmtV = formatValue ?? ((v: number) => (v == null ? '—' : v.toFixed(1)))
  const fmtT = formatTime ?? ((t: number) => new Date(t * 1000).toLocaleTimeString())

  const hasData = paths.some((p) => p.d)
  const hoverRows = hover
    ? series.map((s) => {
        const valid = s.points.filter((p) => p.v != null && isFinite(p.v))
        let best: SparkPoint | null = null
        for (const p of valid) if (!best || Math.abs(p.t - hover.t) < Math.abs(best.t - hover.t)) best = p
        return { color: s.color, label: s.label, v: best?.v ?? null }
      })
    : []
  const hx = hover
    ? (() => {
        let t0 = xDomain ? xDomain[0] : Infinity
        let t1 = xDomain ? xDomain[1] : -Infinity
        for (const s of series) {
          const valid = s.points.filter((p) => p.v != null && isFinite(p.v))
          if (!valid.length) continue
          if (!xDomain) { t0 = Math.min(t0, valid[0].t); t1 = Math.max(t1, valid[valid.length - 1].t) }
        }
        if (!isFinite(t0)) return 0
        return ((hover.t - t0) / Math.max(1, t1 - t0)) * W
      })()
    : 0

  return (
    <div ref={ref} className="spark" style={{ height }}>
      {hasData ? (
        <>
          {/* 简单纵坐标（用户反馈 2026-12-29）：上=窗口最大值，下=最小值 */}
          {!hideYAxis && (
            <div className="spark-yaxis">
              <span>{fmtV(max)}</span>
              <span>{fmtV(min)}</span>
            </div>
          )}
          <div ref={plotRef} className="spark-plot" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
            <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none">
              {/* 固定上限的图（yDomain：CPU/GPU 0–100 / 内存 0–总内存 / 电池 0–100）：
                  上下限实线 + 每 20% 虚线，secondary 色（用户反馈 2026-12-29） */}
              {yDomain && (
                <g>
                  {[0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => {
                    const y = height - 3 - f * (height - 6)
                    const edge = f === 0 || f === 1
                    return (
                      <line
                        key={f} x1={0} x2={W} y1={y} y2={y}
                        stroke="var(--text2)" strokeWidth={1}
                        opacity={edge ? 0.45 : 0.22}
                        strokeDasharray={edge ? undefined : '3 3'}
                        vectorEffect="non-scaling-stroke"
                      />
                    )
                  })}
                </g>
              )}
              {paths.map((p, i) => (
                <g key={i}>
                  {p.filled && (
                    <>
                      <defs>
                        <linearGradient id={`${gradientId}-${i}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0" style={{ stopColor: p.color, stopOpacity: 'var(--spark-fill-top, 0.12)' }} />
                          <stop offset="1" style={{ stopColor: p.color, stopOpacity: 'var(--spark-fill-bottom, 0.12)' }} />
                        </linearGradient>
                      </defs>
                      <path className="spark-area" d={p.area} fill={`url(#${gradientId}-${i})`} />
                    </>
                  )}
                  <path className="spark-line" d={p.d} fill="none" stroke={p.color} strokeDasharray={series[i].dash?.join(" ")} strokeWidth={multi ? 1.5 : 2} vectorEffect="non-scaling-stroke" />
                </g>
              ))}
              {hover && (
                <>
                  <line x1={hx} x2={hx} y1={0} y2={height} stroke="var(--text2)" strokeWidth={1} opacity={0.6} vectorEffect="non-scaling-stroke" />
                </>
              )}
            </svg>
            {hover && (
              <SparkTip x={hover.px} y={hover.py} rows={hoverRows.length}>
                <div className="t">{fmtT(hover.t)}</div>
                {hoverRows.map((r, i) => (
                  <div key={i}>
                    <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: 4, background: r.color, marginRight: 5 }} />
                    {r.label && <b style={{ color: 'var(--text2)', marginRight: 4 }}>{r.label}</b>}
                    <b style={{ color: r.color }}>{r.v != null ? fmtV(r.v) : '—'}</b>
                  </div>
                ))}
              </SparkTip>
            )}
          </div>
        </>
      ) : (
        <svg viewBox={`0 0 ${W} ${height}`}><line x1={0} y1={height / 2} x2={W} y2={height / 2} stroke="var(--border)" strokeWidth={1} /></svg>
      )}
    </div>
  )
}