import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { splitAtGaps } from '../gaps'

export interface SparkPoint { t: number; v: number }

// Hover tooltip. Portaled to <body> and fixed to the viewport, so no card clips it and no
// neighbouring chart covers it (cards in the menu bar panel are narrow and short).
// It sits up and to the right of the pointer, flips left when there is no room, and stays in the viewport.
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
  /** Window bounds [from, to]: x is scaled to the window, so missing data leaves a blank instead of a stretched line */
  xDomain?: [number, number]
  /** Fixed y axis; by default it scales to the data */
  yDomain?: [number, number]
  /** Fixes the lower bound of the y axis: non-negative quantities (power, rpm, rates) start at 0, not at the data minimum */
  yFloor?: number
  /** When given, these series are drawn in place of points / color */
  multi?: SparkSeries[]
  /** Hides the y-axis column (thin per-core rows share one fixed 0–100 axis) */
  hideYAxis?: boolean
}

const W = 300

// Keep the chart box in layout, but only build SVGs within about one card
// row of the viewport. A single observer serves every graph in this window.
interface ObservedCard {
  near: boolean
  listeners: Set<(visible: boolean) => void>
}
const plots = new Map<Element, ObservedCard>()
let observer: IntersectionObserver | undefined

export function Sparkline(props: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    // Observe the card as a unit. The per-core list has its own scroll
    // container and all its rows should be ready as soon as the card is near.
    const card = el.closest('.card') ?? el
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        const item = plots.get(entry.target)
        if (!item) continue
        item.near = entry.isIntersecting
        item.listeners.forEach(update => update(item.near))
      }
    }, { root: el.closest('.main'), rootMargin: '320px 0px' })
    const item = plots.get(card) ?? { near: false, listeners: new Set<(visible: boolean) => void>() }
    if (!plots.has(card)) {
      plots.set(card, item)
      observer.observe(card)
    }
    item.listeners.add(setNear)
    setNear(item.near)
    return () => {
      item.listeners.delete(setNear)
      if (!item.listeners.size) {
        observer?.unobserve(card)
        plots.delete(card)
      }
      if (!plots.size) {
        observer?.disconnect()
        observer = undefined
      }
    }
  }, [])
  return <div ref={ref} className="spark" style={{ height: props.height ?? 44 }}>
    {near && <Plot {...props} />}
  </div>
}

function Plot({ points, color, height = 44, formatValue, formatTime, xDomain, yDomain, yFloor, multi, hideYAxis }: Props) {
  const plotRef = useRef<HTMLDivElement>(null)
  // Gradient of the area fill. The theme's CSS variables set the opacity at the top and the bottom.
  const gradientId = `spark${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [hover, setHover] = useState<{ x: number; y: number; px: number; py: number; t: number } | null>(null)

  // Keep the SVG paths stable during pointer movement and share their time scale with the tooltip.
  const series = useMemo<SparkSeries[]>(() => multi?.length ? multi : [{ points, color }], [multi, points, color])

  const { paths, min, max, start, duration } = useMemo(() => {
    let mn = Infinity, mx = -Infinity
    let t0 = xDomain ? xDomain[0] : Infinity
    let t1 = xDomain ? xDomain[1] : -Infinity
    for (const s of series) {
      for (const p of s.points) {
        if (!Number.isFinite(p.v)) continue
        mn = Math.min(mn, p.v)
        mx = Math.max(mx, p.v)
        if (!xDomain) {
          t0 = Math.min(t0, p.t)
          t1 = Math.max(t1, p.t)
        }
      }
    }
    if (!isFinite(mn)) { mn = 0; mx = 0 }
    if (yDomain) { mn = yDomain[0]; mx = yDomain[1] }
    if (yFloor != null) { mn = yFloor; if (mx < mn) mx = mn }
    if (mx - mn < 1e-9) {
      if (yFloor != null) { mx = mn > 0 ? mn * 1.25 : 1 } // flat data: extend upward only, so the axis stays non-negative
      else { mn -= 0.5; mx += 0.5 }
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
      // No line across missing data: each run between gaps gets its own line and area
      let d = '', area = ''
      for (const run of splitAtGaps(pts)) {
        let seg = `M ${X(run[0].t).toFixed(1)} ${Y(run[0].v).toFixed(1)}`
        // A lone point would be invisible: draw it as a dash half a unit long
        if (run.length === 1) seg += ` L ${(X(run[0].t) + 0.5).toFixed(1)} ${Y(run[0].v).toFixed(1)}`
        for (let i = 1; i < run.length; i++) seg += ` L ${X(run[i].t).toFixed(1)} ${Y(run[i].v).toFixed(1)}`
        d += (d ? ' ' : '') + seg
        if (filled) area += `${area ? ' ' : ''}${seg} L ${X(run[run.length - 1].t).toFixed(1)} ${H} L ${X(run[0].t).toFixed(1)} ${H} Z`
      }
      return { d, area, color: s.color, filled }
    })
    return { paths: out, min: mn, max: mx, start: t0, duration: span }
  }, [series, height, xDomain, yDomain, yFloor]) // eslint-disable-line react-hooks/exhaustive-deps

  const onMove = (e: React.MouseEvent) => {
    const el = plotRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const fx = (e.clientX - rect.left) / rect.width
    const target = start + fx * duration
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
  // The tooltip is fixed to the viewport: after a scroll the pointer is over another point, so hide it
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
        let best: SparkPoint | null = null
        for (const p of s.points) {
          if (Number.isFinite(p.v) && (!best || Math.abs(p.t - hover.t) < Math.abs(best.t - hover.t))) best = p
        }
        return { color: s.color, label: s.label, v: best?.v ?? null }
      })
    : []
  const hx = hover ? ((hover.t - start) / duration) * W : 0

  return (
    <>
      {hasData ? (
        <>
          {!hideYAxis && (
            <div className="spark-yaxis">
              <span>{fmtV(max)}</span>
              <span>{fmtV(min)}</span>
            </div>
          )}
          <div ref={plotRef} className="spark-plot" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
            <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none">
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
    </>
  )
}