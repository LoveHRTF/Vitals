// 多 Mac 总览（M6，Beszel hub 模式）：host 下拉 = 模板变量，卡片网格按 host repeat。
// 数据源：本机 /api/v1/snapshot + 远端 /api/v1/hub/snapshot?host=…（2s 轮询）。
import { useEffect, useState } from 'react'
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
                  sub={s.gpu.temp_c != null ? `${s.gpu.temp_c.toFixed(0)} °C` : '利用率无路径'}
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