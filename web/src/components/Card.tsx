import { tr } from '../i18n'
// stat tile + sparkline（DESIGN §6 卡片规格：大数字 40-48px/700，单位灰字，副行 min/max/avg 或说明）
// R2.1 功能 #2：卡片菜单 ⋯（隐藏）；排序改为整卡拖拽（用户反馈 2026-12-29，上移/下移按钮移除）。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Sparkline, type SparkPoint, type SparkSeries } from './Sparkline'

export interface CardProps {
  id: string
  title: string
  icon: ReactNode
  value: ReactNode        // null → 显示 "—"
  unit?: string
  /// 大数字行尾部的附加信息（用户反馈 2026-12-29：逐盘卡的健康/温度与容量同行）
  valueMeta?: ReactNode
  sub?: ReactNode
  /// sub 与 sparkline 之间的固定高度附加行（内存分解条用；补15 固定卡高）
  extra?: ReactNode
  points?: SparkPoint[]
  color: string               // green | amber | blue 语义色
  /// 状态着色（红）：设备自身报告的异常——内存压力 critical、SMART 自检失败等。不是告警，没有阈值、不发通知
  danger?: boolean
  big?: boolean
  formatValue?: (v: number) => string
  xDomain?: [number, number]
  onClick?: () => void
  /// 卡片菜单回调（R2.1 功能 #2；排序走拖拽，菜单只剩隐藏 + 附加项）
  onMenu?: MenuCb
  /// 右下角大小调整拖拽起点（用户反馈 2026-12-29：档位 小/大/特大）
  onResizeStart?: (e: React.MouseEvent) => void
  /// 补17：多序列 sparkline（CPU 分类型/逐核心模式）+ 固定纵轴
  multi?: SparkSeries[]
  yDomain?: [number, number]
  /// 用户反馈 2026-12-29：纵轴下限（风扇 rpm/硬盘速率 idle 全 0 时自动轴退化出负数）
  yFloor?: number
  /// 补18：多图模式——卡内上下排多张独立 sparkline（各带标签），>1 项时替代单图
  charts?: { label: string; color: string; series: SparkSeries[] }[]
  /// 补18b：逐核心·全部——16 行细图（无纵坐标列），卡高自适应内容
  chartsCompact?: boolean
}

// 卡片右上角的菜单：只放这张卡自己的显示选项（CPU 的显示模式）。显示 / 不显示哪些卡片在设置页的“卡片”里管
type MenuCb = { items: { label: string; active?: boolean; onClick: () => void }[] }

// ⋯ 按钮和它弹出的菜单。菜单画在 <body> 下面（portal + position: fixed），不在卡片里面：
// 卡片里后面的图表、别的卡片、卡片自己的裁切（overflow）都盖不住它，也不会被挤出卡片边界。
function CardMenu({ id, menu }: { id: string; menu: MenuCb }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; right: number; up: boolean } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)

  // 贴着按钮的右下角展开；下面放不下就往上翻。按钮被滚出视野就收起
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
  // 点别处、按 Esc 收起；页面滚动、窗口改大小时菜单跟着按钮走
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

  // React 的事件会顺着组件树冒泡（即使 DOM 上菜单在 <body> 下）：拦住，别触发卡片的展开和拖拽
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
        {onMenu && <CardMenu id={id} menu={onMenu} />}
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
      {onResizeStart && (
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

/// 磁盘占用条：已用 / 总容量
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

/// 内存分解堆叠条（R2.1 #13 / R2.2）：app / wired / compressed / cache（+ swap 独立行）
export function MemBreakdownBar({ app, wired, compressed, cache, total }: {
  app: number; wired: number; compressed: number; cache: number; total: number
}) {
  const segs = [
    { v: app, label: 'App', color: 'var(--green)' },
    { v: wired, label: 'Wired', color: 'var(--blue)' },
    { v: compressed, label: tr('Compressed', '压缩'), color: 'var(--amber)' },
    { v: cache, label: tr('Cache', '缓存'), color: 'var(--text2)' },
  ].filter((s) => s.v > 0.05)
  const used = app + wired + compressed
  return (
    <div className="mem-bar" title={`App ${app.toFixed(1)} · Wired ${wired.toFixed(1)} · ${tr('Compressed', '压缩')} ${compressed.toFixed(1)} · ${tr('Cache', '缓存')} ${cache.toFixed(1)} GB`}>
      {segs.map((s, i) => (
        <span key={i} style={{ width: `${Math.min(100, (s.v / Math.max(total, 0.1)) * 100)}%`, background: s.color }} />
      ))}
      <span className="mem-bar-free" style={{ width: `${Math.max(0, 100 - (used / Math.max(total, 0.1)) * 100)}%` }} />
    </div>
  )
}