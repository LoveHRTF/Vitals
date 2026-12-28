// stat tile + sparkline（DESIGN §6 卡片规格：大数字 40-48px/700，单位灰字，副行 min/max/avg 或说明）
import type { ReactNode } from 'react'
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
}

export function Card({ id, title, icon, value, unit, sub, points = [], color, threshold, alert, big, formatValue, xDomain, onClick }: CardProps) {
  return (
    <div className={`card ${big ? 'big' : 'small'} ${alert ? 'alert' : ''}`} onClick={onClick} data-card={id}>
      <div className="card-head">
        <span className="card-icon" style={{ color: alert ? 'var(--red)' : color }}>{icon}</span>
        <span className="card-title">{title}</span>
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