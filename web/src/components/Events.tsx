// 事件列表（R2.3 功能 #5）：注释时间线（手动注释 + 服务启停），kind 过滤。
import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { Annotation } from '../types'

const KINDS = ['all', 'manual', 'service'] as const

export function Events() {
  const [rows, setRows] = useState<Annotation[]>([])
  const [kind, setKind] = useState<(typeof KINDS)[number]>('all')
  const [days, setDays] = useState(7)

  useEffect(() => {
    let cancelled = false
    const load = () => {
      const to = Math.floor(Date.now() / 1000)
      api.annotations(to - days * 86400, to).then((r) => { if (!cancelled) setRows(r) }).catch(() => {})
    }
    load()
    const iv = setInterval(load, 10000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [days])

  const merged = useMemo(() => {
    return rows
      .map((a) => ({ ts: a.ts, text: a.text, kind: a.kind, id: `a${a.id}` }))
      .filter((e) => kind === 'all' || e.kind === kind)
      .sort((a, b) => b.ts - a.ts)
  }, [rows, kind])

  return (
    <div className="about-grid" style={{ gridTemplateColumns: '1fr' }}>
      <div className="about-card">
        <h3>事件（{merged.length}）</h3>
        <div className="event-filter">
          {KINDS.map((k) => (
            <button key={k} className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>
              {k === 'all' ? '全部' : k === 'manual' ? '手动注释' : '系统'}
            </button>
          ))}
          <span style={{ marginLeft: 'auto' }}>
            <select value={days} onChange={(e) => setDays(parseInt(e.target.value))} style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, padding: '3px 6px' }}>
              <option value={1}>24 小时</option>
              <option value={7}>7 天</option>
              <option value={30}>30 天</option>
            </select>
          </span>
        </div>
        <div className="events-list">
          {merged.length === 0 && <div className="hint">暂无事件</div>}
          {merged.slice(0, 200).map((e) => (
            <div className="event-row" key={e.id}>
              <span className="ts">{new Date(e.ts * 1000).toLocaleString()}</span>
              <span className={`kind ${e.kind}`}>{e.kind === 'manual' ? '注释' : '系统'}</span>
              <span>{e.text}</span>
            </div>
          ))}
        </div>
        <div className="hint" style={{ marginTop: 10 }}>服务启停事件 kind=service。展开视图 Cmd+点击可加手动注释。</div>
      </div>
    </div>
  )
}