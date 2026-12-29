// 事件列表（R2.3 功能 #5）：annotations + alerts 合并时间线，kind 过滤。
import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { useStore } from '../store'
import type { Annotation } from '../types'

const KINDS = ['all', 'alert', 'manual', 'service'] as const

export function Events() {
  const { alerts } = useStore()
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

  // 合并：annotations（含告警自动写入的）+ 会话内 alerts（annotations 轮询间隙的即时事件）
  const merged = useMemo(() => {
    const out: { ts: number; text: string; kind: string; id: string }[] = rows.map((a) => ({
      ts: a.ts, text: a.text, kind: a.kind, id: `a${a.id}`,
    }))
    for (const al of alerts) {
      out.push({ ts: al.ts, text: al.message, kind: 'alert', id: `w${al.ts}-${al.metric}` })
    }
    // 去重（同秒同文本）
    const seen = new Set<string>()
    return out
      .filter((e) => (kind === 'all' || e.kind === kind))
      .filter((e) => { const k = `${e.ts}|${e.text}`; if (seen.has(k)) return false; seen.add(k); return true })
      .sort((a, b) => b.ts - a.ts)
  }, [rows, alerts, kind])

  return (
    <div className="about-grid" style={{ gridTemplateColumns: '1fr' }}>
      <div className="about-card">
        <h3>事件（{merged.length}）</h3>
        <div className="event-filter">
          {KINDS.map((k) => (
            <button key={k} className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>
              {k === 'all' ? '全部' : k === 'alert' ? '告警' : k === 'manual' ? '手动注释' : '系统'}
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
              <span className={`kind ${e.kind}`}>{e.kind === 'alert' ? '告警' : e.kind === 'manual' ? '注释' : '系统'}</span>
              <span>{e.text}</span>
            </div>
          ))}
        </div>
        <div className="hint" style={{ marginTop: 10 }}>告警触发/恢复自动写入注释（kind=alert）；重启事件 kind=service。展开视图 Cmd+点击可加手动注释。</div>
      </div>
    </div>
  )
}