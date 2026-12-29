// Monitor 页：Strata 复刻布局（DESIGN §6）——2 大卡 + 4×2 小卡。
// Live = WS 帧 ring sparkline；历史范围 = /api/v1/history 范围图（所有卡片同步切换）。
import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { currentRange, useStore } from '../store'
import type { Frame, Snapshot } from '../types'
import { Card } from './Card'
import type { SparkPoint } from './Sparkline'
import {
  IconAne, IconBattery, IconCpu, IconDisk, IconFan, IconGpu, IconMem, IconNet, IconPower, IconTemp,
} from './icons'

const GREEN = 'var(--green)'
const AMBER = 'var(--amber)'
const BLUE = 'var(--blue)'

// ---- 序列提取 ----

function netSum(f: Frame, key: 'rx_mbs' | 'tx_mbs'): number {
  let s = 0
  for (const k in f.net) s += f.net[k][key]
  return s
}

const FRAME_SERIES: Record<string, (f: Frame) => number | null> = {
  'cpu.util': (f) => f.cpu.util,
  'cpu.temp_c': (f) => f.cpu.temp_c,
  'cpu.package_w': (f) => f.cpu.package_w,
  'cpu.p_residency': (f) => f.cpu.p_residency,
  'cpu.e_residency': (f) => f.cpu.e_residency,
  'gpu.util': (f) => f.gpu.util,
  'gpu.power_w': (f) => f.gpu.power_w,
  'gpu.temp_c': (f) => f.gpu.temp_c,
  'ane.power_w': (f) => f.ane.power_w,
  'mem.used_gb': (f) => f.mem.used_gb,
  'mem.pressure': (f) => (f.mem.pressure === 'critical' ? 2 : f.mem.pressure === 'warn' ? 1 : 0),
  'mem.swap_gb': (f) => f.mem.swap_gb,
  'disk.read_mbs': (f) => f.disk.read_mbs,
  'disk.write_mbs': (f) => f.disk.write_mbs,
  'net.rx_mbs': (f) => netSum(f, 'rx_mbs'),
  'net.tx_mbs': (f) => netSum(f, 'tx_mbs'),
  'batt.pct': (f) => f.battery?.pct ?? null,
  'fan.rpm': (f) => f.fans[0]?.rpm ?? null,
}

function framesToPoints(frames: Frame[], name: string): SparkPoint[] {
  const get = FRAME_SERIES[name]
  if (!get) return []
  return frames
    .map((f, i) => ({ t: f.ts_ms / 1000 - (frames.length - 1 - i), v: get(f) ?? NaN }))
    .filter((p) => isFinite(p.v))
}

function histToPoints(rows: [number, number][] | undefined): SparkPoint[] {
  if (!rows) return []
  // isFinite(null)===true，必须显式排 null：fan.rpm 全 null、功耗启用前的 null 都会漏进来
  return rows.filter(([, v]) => v != null && isFinite(v)).map(([t, v]) => ({ t, v }))
}

function stats(points: SparkPoint[]): { min: number; max: number; avg: number } | null {
  if (!points.length) return null
  let mn = Infinity, mx = -Infinity, sum = 0
  for (const p of points) { mn = Math.min(mn, p.v); mx = Math.max(mx, p.v); sum += p.v }
  return { min: mn, max: mx, avg: sum / points.length }
}

const fmtPct = (v: number) => `${(v * 100).toFixed(0)}%`
const fmtGb = (v: number) => `${v.toFixed(1)} GB`
const fmtW = (v: number) => `${v.toFixed(1)} W`
const fmtC = (v: number) => `${v.toFixed(1)} °C`
// 速率动态单位：>=1000 MB/s → GB/s，>=1 → MB/s，<1 → KB/s（磁盘/网络共用）
const fmtRate = (v: number) => {
  if (v >= 1000) return `${(v / 1000).toFixed(2)} GB/s`
  if (v >= 1) return `${v.toFixed(1)} MB/s`
  if (v > 0) return `${(v * 1000).toFixed(0)} KB/s`
  return '0 KB/s'
}
const rateParts = (v: number): { v: string; u: string } => {
  if (v >= 1000) return { v: (v / 1000).toFixed(2), u: 'GB/s' }
  if (v >= 1) return { v: v.toFixed(1), u: 'MB/s' }
  if (v > 0) return { v: (v * 1000).toFixed(0), u: 'KB/s' }
  return { v: '0', u: 'KB/s' }
}
const fmtRpm = (v: number) => `${v.toFixed(0)} rpm`

// ---- 组件 ----

export function Monitor() {
  const { frames, snapshot, timeMode, config, setExpanded } = useStore()
  const isLive = timeMode.kind === 'live'
  const range = currentRange(timeMode)

  // 历史模式：拉全部卡片序列
  const [hist, setHist] = useState<Record<string, [number, number][]> | null>(null)
  useEffect(() => {
    if (isLive || !range) { setHist(null); return }
    let cancelled = false
    const load = () => {
      api.history(Object.keys(FRAME_SERIES), range.from, range.to)
        .then((r) => { if (!cancelled) setHist(r.series) })
        .catch(() => { /* 下轮重试 */ })
    }
    load()
    // hist 模式 3s 轮询：所选窗口（尤其 now-ending 预设）的末点随新数据持续刷新
    const iv = setInterval(load, isLive ? 0 : 3000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [isLive, range?.from, range?.to])

  // live：每帧刷新（frames 变化触发重渲染）；hist 模式 15s 轮询
  const points = useMemo(() => {
    const out: Record<string, SparkPoint[]> = {}
    for (const name of Object.keys(FRAME_SERIES)) {
      out[name] = isLive ? framesToPoints(frames, name) : histToPoints(hist?.[name])
    }
    return out
  }, [frames, hist, isLive])

  const snap: Snapshot | null = snapshot
  const th = config?.thresholds
  const latest = (name: string): number | null => {
    // 大数字一律优先最新 WS 帧（1Hz）——WS 与 timeMode 无关，hist 模式下帧照样在推，
    // 所以非 Live 模式的大数字也能秒级刷新（之前 hist 读历史末点 + stale snapshot → 冻住）。
    const f = frames[frames.length - 1]
    if (f && Date.now() - f.ts_ms <= 3000) return FRAME_SERIES[name](f)
    // 帧停更 >3s：hist 模式回退历史末点；live 模式返回 null（由 lv 的 curVal=snapshot 兜底）
    if (!isLive) {
      const rows = hist?.[name]
      return rows && rows.length ? rows[rows.length - 1][1] : null
    }
    return null
  }

  // 当前值优先用 snapshot（REST 首屏），live 时用最新帧
  const cur = snap ? {
    cpu: snap.cpu, gpu: snap.gpu, ane: snap.ane, mem: snap.mem,
    disk: snap.disk, net: snap.net, battery: snap.battery, fans: snap.fans, temps: snap.temps,
  } : null

  // 大数字一律优先 frameVal：live = 最新 WS 帧（1Hz 当前值）；hist = 所选窗口历史末点
  // （随历史轮询刷新）。snapshot 仅兜底（首屏/帧停/历史未加载）。之前 hist 模式优先 stale
  // snapshot → 大数字冻住不刷新。
  const lv = <T,>(frameVal: T | null | undefined, curVal: T | null | undefined, dflt: T): T =>
    frameVal ?? curVal ?? dflt

  const cpuUtil = lv(latest('cpu.util'), cur?.cpu.util, 0)
  const cpuTemp = lv(latest('cpu.temp_c'), cur?.cpu.temp_c, null)
  const pkgW = lv(latest('cpu.package_w'), cur?.cpu.package_w, null)
  const pRes = lv(latest('cpu.p_residency'), cur?.cpu.p_residency, 0)
  const eRes = lv(latest('cpu.e_residency'), cur?.cpu.e_residency, 0)
  const memUsed = lv(latest('mem.used_gb'), cur?.mem.used_gb, 0)
  const memTotal = cur?.mem.total_gb ?? 0
  const pressure = cur?.mem.pressure ?? 'normal'
  const swap = lv(latest('mem.swap_gb'), cur?.mem.swap_gb, 0)
  const gpuPower = lv(latest('gpu.power_w'), cur?.gpu.power_w, null)
  const gpuTemp = lv(latest('gpu.temp_c'), cur?.gpu.temp_c, null)
  const anePower = lv(latest('ane.power_w'), cur?.ane.power_w, null)
  const diskR = lv(latest('disk.read_mbs'), cur?.disk.read_mbs, 0)
  const diskW = lv(latest('disk.write_mbs'), cur?.disk.write_mbs, 0)
  const netRx = lv(latest('net.rx_mbs'), cur ? Object.values(cur.net).reduce((s, i) => s + i.rx_mbs, 0) : null, 0)
  const netTx = lv(latest('net.tx_mbs'), cur ? Object.values(cur.net).reduce((s, i) => s + i.tx_mbs, 0) : null, 0)
  const batt = cur?.battery ?? null
  const fan = cur?.fans[0] ?? null

  const tempAlert = cpuTemp != null && th != null && cpuTemp >= th.temp_c
  const pkgTotal = (pkgW ?? 0) + (gpuPower ?? 0) + (anePower ?? 0)
  const powerAlert = th != null && pkgTotal >= th.package_w
  const pressAlert = pressure === 'critical'

  const subStats = (name: string, fmt: (v: number) => string) => {
    const s = stats(points[name] ?? [])
    if (!s) return null
    return <span>min {fmt(s.min)} · max {fmt(s.max)} · avg {fmt(s.avg)}</span>
  }

  const open = (id: string) => setExpanded(id)
  // 历史模式：x 轴按选中窗口缩放，数据不足处留空（live 模式用 ring buffer 自身范围）
  const xDomain: [number, number] | undefined = isLive || !range ? undefined : [range.from, range.to]

  return (
    <div>
      <div className="grid-big">
        <Card
          id="cpu" big title="CPU" icon={<IconCpu />}
          value={(cpuUtil * 100).toFixed(0)} unit="%"
          sub={
            <>
              P 集群 {(pRes * 100).toFixed(0)}% · E 集群 {(eRes * 100).toFixed(0)}%
              {pkgW != null && <> · package {pkgW.toFixed(1)} W</>}
              {cpuTemp != null && <> · {cpuTemp.toFixed(0)} °C</>}
            </>
          }
          points={points['cpu.util']} color={GREEN} formatValue={fmtPct}
          xDomain={xDomain} onClick={() => open('cpu')}
        />
        <Card
          id="mem" big title="统一内存" icon={<IconMem />}
          value={memUsed.toFixed(1)} unit={`/ ${memTotal.toFixed(0)} GB`}
          sub={
            <>
              压力 <span className={pressure === 'critical' ? 'crit' : pressure === 'warn' ? 'warn' : ''}>{pressure}</span>
              {' · '}swap {swap.toFixed(1)} GB
              {cur?.mem.compressed_gb != null && <> · 压缩 {cur.mem.compressed_gb.toFixed(1)} GB</>}
            </>
          }
          points={points['mem.used_gb']} color={GREEN} formatValue={fmtGb}
          alert={pressAlert}
          xDomain={xDomain} onClick={() => open('mem')}
        />
      </div>

      <div className="grid-small">
        <Card
          id="gpu" title="GPU" icon={<IconGpu />}
          value={cur?.gpu.util != null ? (cur.gpu.util! * 100).toFixed(0) : null} unit="%"
          sub={
            gpuPower != null ? <>{gpuPower.toFixed(1)} W{gpuTemp != null && <> · {gpuTemp.toFixed(0)} °C</>}</> : <span className="warn">利用率：macOS 27 无路径</span>
          }
          points={points['gpu.power_w']} color={GREEN} formatValue={fmtW}
          xDomain={xDomain} onClick={() => open('gpu')}
        />
        <Card
          id="temp" title="温度" icon={<IconTemp />}
          value={cpuTemp != null ? cpuTemp.toFixed(1) : null} unit="°C"
          sub={gpuTemp != null ? <>GPU(tdev) {gpuTemp.toFixed(1)} °C</> : <span>传感器 {cur?.temps.length ?? 0} 个 (HID)</span>}
          points={points['cpu.temp_c']} color={AMBER} threshold={th?.temp_c ?? null} formatValue={fmtC}
          alert={tempAlert}
          xDomain={xDomain} onClick={() => open('temp')}
        />
        <Card
          id="power" title="功耗" icon={<IconPower />}
          value={pkgTotal > 0 ? pkgTotal.toFixed(1) : null} unit="W"
          sub={
            pkgTotal > 0
              ? <>cpu {(pkgW ?? 0).toFixed(1)} · gpu {(gpuPower ?? 0).toFixed(1)}{anePower != null && <> · ane {anePower.toFixed(1)}</>}</>
              : <button className="link-btn" onClick={async (e) => { e.stopPropagation(); try { await api.powerSudo(true) } catch { /* 弹窗被取消 */ } }}>⚡ 授予 powermetrics 权限</button>
          }
          points={points['cpu.package_w']} color={GREEN} threshold={th?.package_w ?? null} formatValue={fmtW}
          alert={powerAlert}
          xDomain={xDomain} onClick={() => open('power')}
        />
        <Card
          id="ane" title="ANE" icon={<IconAne />}
          value={anePower != null ? anePower.toFixed(2) : null} unit="W"
          sub={anePower != null ? <> neural engine 功耗 · 利用率 macOS 27 无路径</> : <span>利用率：无路径 · 功耗靠 powermetrics</span>}
          points={points['ane.power_w']} color={GREEN} formatValue={fmtW}
          xDomain={xDomain} onClick={() => open('ane')}
        />
        <Card
          id="disk" title="磁盘" icon={<IconDisk />}
          value={rateParts(diskR).v} unit={rateParts(diskR).u}
          sub={subStats('disk.read_mbs', fmtRate) ?? <>写 {fmtRate(diskW)}</>}
          points={points['disk.read_mbs']} color={BLUE} formatValue={fmtRate}
          xDomain={xDomain} onClick={() => open('disk')}
        />
        <Card
          id="net" title="网络" icon={<IconNet />}
          value={rateParts(netRx).v} unit={`${rateParts(netRx).u} ↓`}
          sub={<>↑ 发送 {fmtRate(netTx)}{isLive ? '' : ' · '}{subStats('net.rx_mbs', fmtRate) ?? ''}</>}
          points={points['net.rx_mbs']} color={BLUE} formatValue={fmtRate}
          xDomain={xDomain} onClick={() => open('net')}
        />
        <Card
          id="battery" title="电池" icon={<IconBattery />}
          value={batt?.pct != null ? (batt.pct * 100).toFixed(0) : null} unit="%"
          sub={
            batt
              ? <>{batt.charging ? '充电中' : '放电'}{batt.cycle_count != null && <> · {batt.cycle_count} 循环</>}{batt.temperature_c != null && <> · {batt.temperature_c.toFixed(0)} °C</>}</>
              : <span>无电池（台式机？）</span>
          }
          points={points['batt.pct']} color={GREEN} formatValue={(v) => `${(v * 100).toFixed(0)}%`}
          xDomain={xDomain} onClick={() => open('battery')}
        />
        <Card
          id="fan" title="风扇" icon={<IconFan />}
          value={fan ? fan.rpm.toFixed(0) : null} unit="rpm"
          sub={fan ? (
            fan.inferred
              ? (fan.rpm === 0
                  ? <span>静音停转（idle 正常）</span>
                  : <>{fan.name} · 推断转速<span className="warn">（macOS 27 无 SMC 实测）</span></>)
              : <>{fan.name}</>
          ) : <span>SMC 不可用（macOS 27）</span>}
          points={points['fan.rpm']} color={GREEN} formatValue={fmtRpm}
          xDomain={xDomain} onClick={() => open('fan')}
        />
      </div>
    </div>
  )
}