// 多 Mac 总览（M6，Beszel hub 模式）：host 下拉 = 模板变量，卡片网格按 host repeat。
// 数据源：本机 /api/v1/snapshot + 远端 /api/v1/hub/snapshot?host=…（2s 轮询）。
// R2.3 功能 #7：host 多选 → 同图叠序列对比（uPlot，每 host 一条）。
import { useEffect, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { api } from '../api'
import { useStore } from '../store'
import type { Snapshot } from '../types'
import { Card } from './Card'
import type { SparkPoint } from './Sparkline'
import { IconBattery, IconCpu, IconDisk, IconGpu, IconMem, IconNet, IconPower, IconTemp } from './icons'

const GREEN = 'var(--green)'
const AMBER = 'var(--amber)'
const BLUE = 'var(--blue)'

function snapPoints(s: Snapshot | null, pick: (s: Snapshot) => number | null): SparkPoint[] {
  if (!s) return []
  const v = pick(s)
  return v == null || !isFinite(v) ? [] : [{ t: s.ts_ms / 1000, v }]
}

const CMP_SERIES: { name: string; label: string; fmt: (v: number) => string }[] = [
  { name: 'cpu.util', label: 'CPU 利用率', fmt: (v) => `${(v * 100).toFixed(1)}%` },
  { name: 'cpu.temp_c', label: 'CPU 温度', fmt: (v) => `${v.toFixed(1)} °C` },
  { name: 'cpu.package_w', label: 'CPU 功耗', fmt: (v) => `${v.toFixed(2)} W` },
  { name: 'mem.used_gb', label: '内存 used', fmt: (v) => `${v.toFixed(2)} GB` },
  { name: 'gpu.power_w', label: 'GPU 功耗', fmt: (v) => `${v.toFixed(2)} W` },
  { name: 'net.rx_mbs', label: '网络 ↓', fmt: (v) => `${v.toFixed(2)} MB/s` },
]
const CMP_COLORS = ['#10b981', '#3b82f6', '#d97706', '#8b5cf6', '#ef4444', '#14b8a6']

/// 多机同图对比（R2.3 功能 #7）：选序列 + 勾主机 → 每 host 一条线（最近 1h，30s 刷新）
function HostCompare() {
  const { hosts } = useStore()
  const [series, setSeries] = useState('cpu.util')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [data, setData] = useState<Record<string, [number, number][]>>({})
  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)
  const [width, setWidth] = useState(800)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  // 默认全选
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0 && hosts.length > 0) return new Set(hosts.map((h) => h.host_id))
      return prev
    })
  }, [hosts])

  // 拉数据（30s）
  useEffect(() => {
    if (selected.size === 0) { setData({}); return }
    let cancelled = false
    const load = async () => {
      const to = Math.floor(Date.now() / 1000)
      const from = to - 3600
      const out: Record<string, [number, number][]> = {}
      await Promise.all([...selected].map(async (h) => {
        try {
          const r = await api.hubHistory(h, from, to)
          out[h] = r.series[series] ?? []
        } catch { /* 单机失败不影响其他 */ }
      }))
      if (!cancelled) setData(out)
    }
    load()
    const iv = setInterval(load, 30000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [series, selected])

  // 建图
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ids = [...selected]
    if (ids.length === 0) return
    const allTs = new Set<number>()
    for (const h of ids) for (const [t] of data[h] ?? []) allTs.add(t)
    const tsArr = [...allTs].sort((a, b) => a - b)
    if (tsArr.length === 0) return
    const ys = ids.map((h) => {
      const m = new Map((data[h] ?? []).map(([t, v]) => [t, v]))
      return tsArr.map((t) => (m.has(t) ? m.get(t)! : NaN))
    })
    const fmt = CMP_SERIES.find((s) => s.name === series)?.fmt ?? ((v: number) => v.toFixed(2))
    const nameOf = (h: string) => hosts.find((x) => x.host_id === h)?.name ?? h
    const u = new uPlot(
      {
        width, height: 260,
        cursor: { sync: { key: 'vitals-hub-compare' } },
        scales: { x: { time: true, min: tsArr[0], max: tsArr[tsArr.length - 1] } },
        axes: [
          { stroke: '#9aa0a6', grid: { stroke: '#232529', width: 1 }, values: (u2, values) => values.map((v) => (v == null || isNaN(v) ? '' : new Date(v * 1000).toLocaleTimeString())) },
          { stroke: '#9aa0a6', grid: { stroke: '#232529', width: 1 }, values: (u2, values) => values.map((v) => (v == null || isNaN(v) ? '' : fmt(v))) },
        ],
        series: [
          {},
          ...ids.map((h, i) => ({
            label: nameOf(h),
            stroke: CMP_COLORS[i % CMP_COLORS.length],
            width: 2,
            spanGaps: true,
            points: { show: false },
            value: (u3: uPlot, v: number) => (v == null || isNaN(v) ? '—' : fmt(v)),
          })),
        ],
      },
      [tsArr, ...ys] as uPlot.AlignedData,
      el,
    )
    plotRef.current = u
    return () => { u.destroy(); plotRef.current = null }
  }, [data, selected, series, width, hosts])

  if (hosts.length === 0) return null
  return (
    <div className="about-card" style={{ marginBottom: 14 }}>
      <h3>多机同图对比</h3>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <select value={series} onChange={(e) => setSeries(e.target.value)} style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, padding: '3px 6px' }}>
          {CMP_SERIES.map((s) => <option key={s.name} value={s.name}>{s.label}</option>)}
        </select>
        {hosts.map((h, i) => (
          <label key={h.host_id} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={selected.has(h.host_id)}
              onChange={(e) => {
                setSelected((prev) => {
                  const next = new Set(prev)
                  if (e.target.checked) next.add(h.host_id); else next.delete(h.host_id)
                  return next
                })
              }}
            />
            <span style={{ color: CMP_COLORS[i % CMP_COLORS.length] }}>●</span> {h.name}
          </label>
        ))}
      </div>
      <div ref={wrapRef} />
    </div>
  )
}

export function HubView() {
  const { hosts, host, setHosts, setHost, snapshot, setExpanded } = useStore()
  const [remote, setRemote] = useState<Record<string, Snapshot>>({})

  // hosts 列表轮询
  useEffect(() => {
    const load = () => api.hubHosts().then((r) => setHosts(r.hosts)).catch(() => {})
    load()
    const iv = setInterval(load, 10000)
    return () => clearInterval(iv)
  }, [setHosts])

  // 选中 host 的快照轮询（2s）
  useEffect(() => {
    if (!host) return
    let cancelled = false
    const load = () => api.hubSnapshot(host).then((s) => {
      if (!cancelled) setRemote((r) => ({ ...r, [host]: s }))
    }).catch(() => {})
    load()
    const iv = setInterval(load, 2000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [host])

  const cards: { id: string; title: string; icon: React.ReactNode; snap: Snapshot | null; label: string }[] = []
  // 本机
  if (snapshot) cards.push({ id: 'local', title: '本机', icon: <IconCpu />, snap: snapshot, label: snapshot.device.chip })
  // 远端
  for (const h of hosts) {
    const s = remote[h.host_id]
    if (s) cards.push({ id: h.host_id, title: h.name, icon: <IconCpu />, snap: s, label: s.device.chip })
  }

  if (cards.length === 0) {
    return (
      <div className="hub-empty">
        <p>还没有任何 Mac 上报。</p>
        <p className="hint" style={{ marginTop: 8 }}>
          在其他 Mac 上运行：<code>vitalsd --hub --port 8788</code>（hub 端），<br />
          被监控端运行：<code>vitalsd --agent http://&lt;hub-ip&gt;:8788 --agent-token &lt;token&gt;</code>
        </p>
      </div>
    )
  }

  return (
    <div>
      <HostCompare />
      {hosts.length > 0 && (
        <div style={{ marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ color: 'var(--text2)', fontSize: 13 }}>主机：</span>
          <select className="host-select" value={host ?? ''} onChange={(e) => setHost(e.target.value || null)}>
            <option value="">全部</option>
            {hosts.map((h) => <option key={h.host_id} value={h.host_id}>{h.name}</option>)}
          </select>
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 14 }}>
        {cards.filter((c) => !host || c.id === host || c.id === 'local').map((c) => {
          const s = c.snap!
          return (
            <div key={c.id} className="about-card" style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
                <b style={{ fontSize: 14 }}>{c.title}</b>
                <span style={{ color: 'var(--text2)', fontSize: 12 }}>{c.label} · {s.device.model}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <Card id={`${c.id}-cpu`} title="CPU" icon={<IconCpu />}
                  value={(s.cpu.util * 100).toFixed(0)} unit="%"
                  sub={s.cpu.temp_c != null ? `${s.cpu.temp_c.toFixed(0)} °C${s.cpu.package_w != null ? ` · ${s.cpu.package_w.toFixed(1)} W` : ''}` : '—'}
                  points={snapPoints(s, (x) => x.cpu.util)} color={GREEN}
                  onClick={() => setExpanded('cpu')} />
                <Card id={`${c.id}-mem`} title="内存" icon={<IconMem />}
                  value={s.mem.used_gb.toFixed(1)} unit={`/ ${s.mem.total_gb.toFixed(0)} GB`}
                  sub={`压力 ${s.mem.pressure}`}
                  points={snapPoints(s, (x) => x.mem.used_gb)} color={GREEN}
                  onClick={() => setExpanded('mem')} />
                <Card id={`${c.id}-gpu`} title="GPU" icon={<IconGpu />}
                  value={s.gpu.power_w != null ? s.gpu.power_w.toFixed(1) : null} unit="W"
                  sub={s.gpu.temp_c != null ? `${s.gpu.temp_c.toFixed(0)} °C` : '—'}
                  points={snapPoints(s, (x) => x.gpu.power_w)} color={GREEN}
                  onClick={() => setExpanded('gpu')} />
                <Card id={`${c.id}-temp`} title="温度" icon={<IconTemp />}
                  value={s.cpu.temp_c != null ? s.cpu.temp_c.toFixed(1) : null} unit="°C"
                  sub={`${s.temps.length} 传感器`}
                  points={snapPoints(s, (x) => x.cpu.temp_c)} color={AMBER}
                  onClick={() => setExpanded('temp')} />
                <Card id={`${c.id}-power`} title="功耗" icon={<IconPower />}
                  value={(s.cpu.package_w ?? 0) + (s.gpu.power_w ?? 0) > 0 ? ((s.cpu.package_w ?? 0) + (s.gpu.power_w ?? 0) + (s.ane.power_w ?? 0)).toFixed(1) : null} unit="W"
                  sub={s.cpu.package_w != null ? 'cpu+gpu+ane' : '需 sudo powermetrics'}
                  points={snapPoints(s, (x) => x.cpu.package_w)} color={GREEN}
                  onClick={() => setExpanded('power')} />
                <Card id={`${c.id}-disk`} title="磁盘" icon={<IconDisk />}
                  value={s.disk.read_mbs.toFixed(1)} unit="MB/s"
                  sub={`写 ${s.disk.write_mbs.toFixed(1)} MB/s`}
                  points={snapPoints(s, (x) => x.disk.read_mbs)} color={BLUE}
                  onClick={() => setExpanded('disk')} />
                <Card id={`${c.id}-net`} title="网络" icon={<IconNet />}
                  value={Object.values(s.net).reduce((a, i) => a + i.rx_mbs, 0).toFixed(2)} unit="MB/s ↓"
                  sub={`↑ ${Object.values(s.net).reduce((a, i) => a + i.tx_mbs, 0).toFixed(2)} MB/s`}
                  points={snapPoints(s, (x) => Object.values(x.net).reduce((a, i) => a + i.rx_mbs, 0))} color={BLUE}
                  onClick={() => setExpanded('net')} />
                <Card id={`${c.id}-batt`} title="电池" icon={<IconBattery />}
                  value={s.battery?.pct != null ? (s.battery.pct * 100).toFixed(0) : null} unit="%"
                  sub={s.battery ? (s.battery.charging ? '充电中' : '放电') : '无电池'}
                  points={snapPoints(s, (x) => x.battery?.pct ?? null)} color={GREEN}
                  onClick={() => setExpanded('battery')} />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}