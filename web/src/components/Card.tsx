// stat tile + sparkline（DESIGN §6 卡片规格：大数字 40-48px/700，单位灰字，副行 min/max/avg 或说明）
// R2.1 功能 #2：卡片菜单 ⋯（隐藏 / 上移 / 下移），顺序与隐藏持久化到 config。
import { useState, type ReactNode } from 'react'
import { Sparkline, type SparkPoint } from './Sparkline'

export interface CardProps {
  id: string
  title: string
  icon: ReactNode
  value: string | null        // null → 显示 "—"
  unit?: string
  sub?: ReactNode
  points?: SparkPoint[]
  color: string               // green | amber | blue 语义色
  threshold?: number | null
  alert?: boolean
  big?: boolean
  formatValue?: (v: number) => string
  xDomain?: [number, number]
  onClick?: () => void
  /// 卡片菜单回调（R2.1 功能 #2）
  onMenu?: { hide: () => void; up: () => void; down: () => void; canUp: boolean; canDown: boolean }
}

export function Card({ id, title, icon, value, unit, sub, points = [], color, threshold, alert, big, formatValue, xDomain, onClick, onMenu }: CardProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <div className={`card ${big ? 'big' : 'small'} ${alert ? 'alert' : ''}`} onClick={onClick} data-card={id}>
      <div className="card-head">
        <span className="card-icon" style={{ color: alert ? 'var(--red)' : color }}>{icon}</span>
        <span className="card-title">{title}</span>
        {onMenu && (
          <span className="card-menu" onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v) }}>
            <button className="icon-btn card-menu-btn" title="卡片设置">⋯</button>
            {menuOpen && (
              <span className="card-menu-pop" onClick={(e) => e.stopPropagation()}>
                <button onClick={() => { setMenuOpen(false); onMenu.up() }} disabled={!onMenu.canUp}>↑ 上移</button>
                <button onClick={() => { setMenuOpen(false); onMenu.down() }} disabled={!onMenu.canDown}>↓ 下移</button>
                <button onClick={() => { setMenuOpen(false); onMenu.hide() }}>✕ 隐藏</button>
              </span>
            )}
          </span>
        )}
      </div>
      <div className="card-value">
        {value == null ? <span className="value-dash">—</span> : value}
        {value != null && unit && <span className="card-unit">{unit}</span>}
      </div>
      <div className="card-sub">{sub}</div>
      <Sparkline points={points} color={alert ? 'var(--red)' : color} height={big ? 64 : 44} threshold={threshold} formatValue={formatValue} xDomain={xDomain} />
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
    { v: compressed, label: '压缩', color: 'var(--amber)' },
    { v: cache, label: '缓存', color: 'var(--text2)' },
  ].filter((s) => s.v > 0.05)
  const used = app + wired + compressed
  return (
    <div className="mem-bar" title={`App ${app.toFixed(1)} · Wired ${wired.toFixed(1)} · 压缩 ${compressed.toFixed(1)} · 缓存 ${cache.toFixed(1)} GB`}>
      {segs.map((s, i) => (
        <span key={i} style={{ width: `${Math.min(100, (s.v / Math.max(total, 0.1)) * 100)}%`, background: s.color }} />
      ))}
      <span className="mem-bar-free" style={{ width: `${Math.max(0, 100 - (used / Math.max(total, 0.1)) * 100)}%` }} />
    </div>
  )
}