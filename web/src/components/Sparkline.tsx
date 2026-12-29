// 手写 SVG sparkline（DESIGN §6：单序列面积图，线 2px，填充 12%，≤300 点，零依赖）
// hover：crosshair + tooltip（时间 + 数值）
import { useMemo, useRef, useState } from 'react'

export interface SparkPoint { t: number; v: number }

interface Props {
  points: SparkPoint[]
  color: string
  height?: number
  threshold?: number | null
  formatValue?: (v: number) => string
  formatTime?: (t: number) => string
  /** 历史模式的窗口边界 [from, to]：x 轴按窗口缩放，数据不足时缺失部分留空而非拉伸 */
  xDomain?: [number, number]
}

const W = 300

export function Sparkline({ points, color, height = 44, threshold = null, formatValue, formatTime, xDomain }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<{ x: number; y: number; p: SparkPoint } | null>(null)

  const { path, area, min, max } = useMemo(() => {
    const pts = points.filter((p) => p.v != null && isFinite(p.v))
    if (pts.length < 2) return { path: '', area: '', min: 0, max: 0 }
    let mn = Infinity, mx = -Infinity
    for (const p of pts) { if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v }
    if (threshold != null) { mn = Math.min(mn, threshold); mx = Math.max(mx, threshold) }
    if (mx - mn < 1e-9) { mn -= 0.5; mx += 0.5 }
    const t0 = xDomain ? xDomain[0] : pts[0].t
    const t1 = xDomain ? xDomain[1] : pts[pts.length - 1].t
    const span = Math.max(1, t1 - t0)
    const H = height
    const X = (t: number) => ((t - t0) / span) * W
    const Y = (v: number) => H - 3 - ((v - mn) / (mx - mn)) * (H - 6)
    let d = `M ${X(pts[0].t).toFixed(1)} ${Y(pts[0].v).toFixed(1)}`
    for (let i = 1; i < pts.length; i++) d += ` L ${X(pts[i].t).toFixed(1)} ${Y(pts[i].v).toFixed(1)}`
    const a = `${d} L ${X(t1).toFixed(1)} ${H} L ${X(t0).toFixed(1)} ${H} Z`
    return { path: d, area: a, min: mn, max: mx }
  }, [points, height, threshold, xDomain])

  const onMove = (e: React.MouseEvent) => {
    const el = plotRef.current
    if (!el || points.length < 2) return
    const rect = el.getBoundingClientRect()
    const fx = (e.clientX - rect.left) / rect.width
    const pts = points.filter((p) => p.v != null && isFinite(p.v))
    if (pts.length < 2) return
    const t0 = xDomain ? xDomain[0] : pts[0].t
    const t1 = xDomain ? xDomain[1] : pts[pts.length - 1].t
    const target = t0 + fx * (t1 - t0)
    // 最近点
    let best = pts[0]
    for (const p of pts) if (Math.abs(p.t - target) < Math.abs(best.t - target)) best = p
    const H = height
    const mn = min, mx = max
    const Y = (v: number) => H - 3 - ((v - mn) / Math.max(1e-9, mx - mn)) * (H - 6)
    setHover({ x: fx * rect.width, y: Y(best.v) * (rect.height / H), p: best })
  }

  const fmtV = formatValue ?? ((v: number) => (v == null ? '—' : v.toFixed(1)))
  const fmtT = formatTime ?? ((t: number) => new Date(t * 1000).toLocaleTimeString())

  const valid = points.filter((p) => p.v != null && isFinite(p.v))
  const t0 = xDomain ? xDomain[0] : (valid.length ? valid[0].t : 0)
  const t1 = xDomain ? xDomain[1] : (valid.length ? valid[valid.length - 1].t : 1)
  const hx = hover ? ((hover.p.t - t0) / Math.max(1, t1 - t0)) * W : 0

  return (
    <div ref={ref} className="spark" style={{ height }}>
      {path ? (
        <>
          {/* 简单纵坐标（用户反馈 2026-12-29）：上=窗口最大值，下=最小值 */}
          <div className="spark-yaxis">
            <span>{fmtV(max)}</span>
            <span>{fmtV(min)}</span>
          </div>
          <div ref={plotRef} className="spark-plot" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
            <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none">
              <path d={area} fill={color} opacity={0.12} />
              <path d={path} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
              {threshold != null && (
                <line
                  x1={0} x2={W}
                  y1={height - 3 - ((threshold - min) / Math.max(1e-9, max - min)) * (height - 6)}
                  y2={height - 3 - ((threshold - min) / Math.max(1e-9, max - min)) * (height - 6)}
                  stroke="var(--red)" strokeWidth={1} strokeDasharray="4 3" opacity={0.7} vectorEffect="non-scaling-stroke"
                />
              )}
              {hover && (
                <>
                  <line x1={hx} x2={hx} y1={0} y2={height} stroke="var(--text2)" strokeWidth={1} opacity={0.6} vectorEffect="non-scaling-stroke" />
                  <circle cx={hx} cy={hover.y} r={3} fill={color} />
                </>
              )}
            </svg>
            {hover && (
              <div className="spark-tooltip" style={{ left: hover.x + 12, top: Math.max(0, hover.y - 30) }}>
                <div className="t">{fmtT(hover.p.t)}</div>
                <div><b style={{ color }}>{fmtV(hover.p.v)}</b></div>
              </div>
            )}
          </div>
        </>
      ) : (
        <svg viewBox={`0 0 ${W} ${height}`}><line x1={0} y1={height / 2} x2={W} y2={height / 2} stroke="var(--border)" strokeWidth={1} /></svg>
      )}
    </div>
  )
}