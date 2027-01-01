import { tr } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CAN_EDIT } from '../appKey'
import { Sparkline, type SparkPoint, type SparkSeries } from './Sparkline'

export interface CardProps {
  id: string
  title: string
  icon: ReactNode
  value: ReactNode        // null shows "—"
  unit?: string
  /** Shown at the end of the value row */
  valueMeta?: ReactNode
  sub?: ReactNode
  /** Fixed-height row between sub and the sparkline (the memory breakdown bar) */
  extra?: ReactNode
  points?: SparkPoint[]
  color: string
  /** Red state color for a fault the device itself reports (critical memory pressure, a failed SMART self-test). Not an alert: no threshold, no notification. */
  danger?: boolean
  big?: boolean
  formatValue?: (v: number) => string
  xDomain?: [number, number]
  onClick?: () => void
  onMenu?: MenuCb
  /** Mouse-down on the resize grip in the bottom-right corner */
  onResizeStart?: (e: React.MouseEvent) => void
  /** Several lines in one sparkline (CPU by type or by core) */
  multi?: SparkSeries[]
  yDomain?: [number, number]
  /** Lower bound of the y axis. Without it an all-zero series (idle fans, idle disks) gets an axis with negative values. */
  yFloor?: number
  /** With more than one entry, the card stacks one labelled sparkline per entry in place of the single chart */
  charts?: { label: string; color: string; series: SparkSeries[] }[]
  /** Thin chart rows without a y-axis column (one per core); the card height follows the content */
  chartsCompact?: boolean
}

// The card's own display options (the CPU display mode). Which cards are shown is set in Settings → Cards.
type MenuCb = { items: { label: string; active?: boolean; onClick: () => void }[] }

// The menu is portaled to <body> with position: fixed, so that the charts below it, other
// cards and the card's own overflow clipping cannot cover or cut it.
function CardMenu({ id, menu }: { id: string; menu: MenuCb }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; right: number; up: boolean } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)

  // Opens below the button, right-aligned, and flips up when there is no room below.
  // Closes when the button scrolls out of view.
  const place = () => {
    const b = btn.current?.getBoundingClientRect()
    if (!b) return
    if (b.bottom < 0 || b.top > window.innerHeight) { setOpen(false); return }
    const h = pop.current?.offsetHeight ?? 0
    const below = b.bottom + 6
    const up = below + h > window.innerHeight - 8 && b.top - 6 - h >= 8
    const next = { top: Math.round(up ? b.top - 6 - h : below), right: Math.round(Math.max(8, window.innerWidth - b.right)), up }
    setPos((cur) => (cur && cur.top === next.top && cur.right === next.right && cur.up === next.up ? cur : next))
  }
  useLayoutEffect(() => {
    if (open) place()
    else setPos(null)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const outside = (e: Event) => {
      const t = e.target as Node
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) close()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', outside, true)
    document.addEventListener('touchstart', outside, true)
    document.addEventListener('keydown', key)
    document.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      document.removeEventListener('touchstart', outside, true)
      document.removeEventListener('keydown', key)
      document.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // React events bubble through the component tree even though the menu's DOM is under <body>:
  // stop them, or they expand or drag the card
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  return (
    <span className="card-menu" onClick={stop} onMouseDown={stop}>
      <button
        ref={btn} className={`icon-btn card-menu-btn${open ? ' open' : ''}`} title={tr('Card settings', '卡片设置')}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}
      >⋯</button>
      {open && createPortal(
        <div
          ref={pop} className={`card-menu-pop${pos?.up ? ' up' : ''}`} role="menu" data-card-menu={id}
          style={pos ? { top: pos.top, right: pos.right } : { top: 0, right: 0, visibility: 'hidden' }}
          onClick={stop} onMouseDown={stop} onTouchStart={stop}
        >
          {menu.items.map((it, i) => (
            <button key={i} role="menuitemradio" aria-checked={!!it.active} className={it.active ? 'on' : ''} onClick={() => { setOpen(false); it.onClick() }}>
              <span className="menu-check" aria-hidden="true">{it.active ? '✓' : ''}</span>{it.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </span>
  )
}

export function Card({ id, title, icon, value, unit, valueMeta, sub, extra, points = [], color, danger, big, formatValue, xDomain, onClick, onMenu, onResizeStart, multi, yDomain, yFloor, charts, chartsCompact }: CardProps) {
  const hasCharts = !!charts && charts.length > 1
  return (
    <div className={`card ${big ? 'big' : 'small'} ${danger ? 'danger' : ''} ${hasCharts ? (chartsCompact ? 'has-charts-compact' : 'has-charts') : ''}`} onClick={onClick} data-card={id}>
      <div className="card-head">
        <span className="card-icon" style={{ color: danger ? 'var(--red)' : color }}>{icon}</span>
        <span className="card-title" title={title}>{title}</span>
        {onMenu && CAN_EDIT && <CardMenu id={id} menu={onMenu} />}
      </div>
      <div className="card-value">
        {value == null ? <span className="value-dash">—</span> : value}
        {value != null && unit && <span className="card-unit">{unit}</span>}
        {valueMeta}
      </div>
      <div className="card-sub">{sub}</div>
      {extra && <div className="card-extra">{extra}</div>}
      {hasCharts ? (
        <div className={`card-charts${chartsCompact ? ' compact' : ''}`}>
          {charts!.map((c, i) => (
            <div className="card-chart" key={i}>
              <span className="card-chart-label" style={{ color: c.color }}>{c.label}</span>
              <Sparkline points={[]} color={c.color} height={chartsCompact ? 16 : 34} formatValue={formatValue} xDomain={xDomain} multi={c.series} yDomain={yDomain} hideYAxis={chartsCompact} />
            </div>
          ))}
        </div>
      ) : (
        <Sparkline points={points} color={danger ? 'var(--red)' : color} height={big ? 64 : 44} formatValue={formatValue} xDomain={xDomain} multi={multi} yDomain={yDomain} yFloor={yFloor} />
      )}
      {onResizeStart && CAN_EDIT && (
        <span
          className="card-resize"
          title={tr('Drag to resize (small / large / extra large)', '拖拽调整大小（小 / 大 / 特大）')}
          onMouseDown={onResizeStart}
          onClick={(e) => e.stopPropagation()}
        />
      )}
    </div>
  )
}

export function UsageBar({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0
  const color = pct >= 95 ? 'var(--red)' : pct >= 85 ? 'var(--amber)' : 'var(--blue)'
  return (
    <div className="mem-bar" title={`${tr('Used', '已用')} ${used.toFixed(0)} GB / ${total.toFixed(0)} GB (${pct.toFixed(0)}%)`}>
      <span style={{ width: `${pct}%`, background: color }} />
      <span className="mem-bar-free" style={{ width: `${100 - pct}%` }} />
    </div>
  )
}

export function MemBreakdownBar({ app, wired, compressed, cache, total }: {
  app: number; wired: number; compressed: number; cache: number; total: number
}) {
  const segs = [
    { v: app, label: tr('App', '应用'), color: 'var(--green)' },
    { v: wired, label: tr('Wired', '联动'), color: 'var(--blue)' },
    { v: compressed, label: tr('Compressed', '压缩'), color: 'var(--amber)' },
    { v: cache, label: tr('Cache', '缓存'), color: 'var(--text2)' },
  ].filter((s) => s.v > 0.05)
  const used = app + wired + compressed
  return (
    <div className="mem-bar" title={`${tr('App', '应用')} ${app.toFixed(1)} · ${tr('Wired', '联动')} ${wired.toFixed(1)} · ${tr('Compressed', '压缩')} ${compressed.toFixed(1)} · ${tr('Cache', '缓存')} ${cache.toFixed(1)} GB`}>
      {segs.map((s, i) => (
        <span key={i} style={{ width: `${Math.min(100, (s.v / Math.max(total, 0.1)) * 100)}%`, background: s.color }} />
      ))}
      <span className="mem-bar-free" style={{ width: `${Math.max(0, 100 - (used / Math.max(total, 0.1)) * 100)}%` }} />
    </div>
  )
}