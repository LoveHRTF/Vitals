// Monitor 页：Strata 复刻布局（DESIGN §6）——2 大卡 + 小卡网格（R2 扩到 13 卡 + 自定义序列卡）。
// Live = WS 帧 ring sparkline；历史范围 = /api/v1/history 范围图（所有卡片同步切换）。
// R2.1：per-interface 网络分解、内存分解条、负载平均、热状态、磁盘容量卡、逐盘 IO、风扇全量、
//       卡片 hide/show + 排序（config 持久化）、进程/线程总数。
// R2.2：进程 Top 卡、CPU 频率、GPU 利用率、电池健康、SSD 卡、接口 errors/drops、充放电速率、节流指示。
// R2.3：Wi-Fi 链路、常驻逐核热力图行、TCP 连接数、自定义序列卡。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api'
import { currentRange, useStore } from '../store'
import type { DiskDevIo, Frame, Snapshot } from '../types'
import { Card, MemBreakdownBar } from './Card'
import type { SparkPoint, SparkSeries } from './Sparkline'
import {
  IconBattery, IconCpu, IconDisk, IconFan, IconGpu, IconMem, IconNet, IconPower, IconTemp,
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
  // 用户反馈 2026-12-29：功耗卡画整机（SoC combined = cpu+gpu+ane，即 powermetrics "Combined Power"），不是只画 CPU
  'power.total_w': (f) =>
    f.cpu.package_w == null && f.gpu.power_w == null
      ? null
      : (f.cpu.package_w ?? 0) + (f.gpu.power_w ?? 0) + (f.ane.power_w ?? 0),
  // 补27：板级整机功率优先（SMC PSTR）；helper 未装回落 SoC 合计
  'power.board_w': (f) => {
    if (f.cpu.board_w != null) return f.cpu.board_w
    if (f.cpu.package_w == null && f.gpu.power_w == null) return null
    return (f.cpu.package_w ?? 0) + (f.gpu.power_w ?? 0) + (f.ane.power_w ?? 0)
  },
  'cpu.p_residency': (f) => f.cpu.p_residency,
  'cpu.e_residency': (f) => f.cpu.e_residency,
  'cpu.load1': (f) => f.cpu.load?.[0] ?? null,
  'cpu.load5': (f) => f.cpu.load?.[1] ?? null,
  'cpu.load15': (f) => f.cpu.load?.[2] ?? null,
  'cpu.freq_p_mhz': (f) => f.cpu.freq_p_mhz ?? null,
  'cpu.freq_e_mhz': (f) => f.cpu.freq_e_mhz ?? null,
  'cpu.throttled': (f) => (f.cpu.throttled ? 1 : 0),
  'cpu.proc_count': (f) => f.cpu.proc_count ?? null,
  'cpu.thread_count': (f) => f.cpu.thread_count ?? null,
  'gpu.util': (f) => f.gpu.util,
  'gpu.power_w': (f) => f.gpu.power_w,
  'gpu.temp_c': (f) => f.gpu.temp_c,
  'ane.power_w': (f) => f.ane.power_w,
  'mem.used_gb': (f) => f.mem.used_gb,
  'mem.pressure': (f) => (f.mem.pressure === 'critical' ? 2 : f.mem.pressure === 'warn' ? 1 : 0),
  'mem.swap_gb': (f) => f.mem.swap_gb,
  'mem.app_gb': (f) => f.mem.app_gb ?? null,
  'mem.wired_gb': (f) => f.mem.wired_gb ?? null,
  'mem.compressed_gb': (f) => f.mem.compressed_gb ?? null,
  'mem.cache_gb': (f) => f.mem.cache_gb ?? null,
  'mem.purgeable_gb': (f) => f.mem.purgeable_gb ?? null,
  'mem.pagein_ps': (f) => f.mem.pagein_ps ?? null,
  'mem.pageout_ps': (f) => f.mem.pageout_ps ?? null,
  'disk.read_mbs': (f) => f.disk.read_mbs,
  'disk.write_mbs': (f) => f.disk.write_mbs,
  'disk.d0_read_mbs': (f) => f.disk.devices?.[0]?.read_mbs ?? null,
  'disk.d0_write_mbs': (f) => f.disk.devices?.[0]?.write_mbs ?? null,
  'disk.d1_read_mbs': (f) => f.disk.devices?.[1]?.read_mbs ?? null,
  'disk.d1_write_mbs': (f) => f.disk.devices?.[1]?.write_mbs ?? null,
  'net.rx_mbs': (f) => netSum(f, 'rx_mbs'),
  'net.tx_mbs': (f) => netSum(f, 'tx_mbs'),
  'batt.pct': (f) => f.battery?.pct ?? null,
  'batt.health_pct': (f) => f.battery?.health_pct ?? null,
  'batt.rate_w': (f) => f.battery?.rate_w ?? null,
  'fan.rpm': (f) => f.fans[0]?.rpm ?? null,
  'ssd.temp_c': (f) => (f.ssds ?? []).reduce((m: number | null, s) => (s.temp_c != null ? (m == null ? s.temp_c : Math.max(m, s.temp_c)) : m), null),
  'ssd.pct_used': (f) => (f.ssds ?? []).reduce((m: number | null, s) => (s.pct_used != null ? (m == null ? s.pct_used : Math.max(m, s.pct_used)) : m), null),
  'thermal': (f) => (f.thermal === 'critical' ? 3 : f.thermal === 'serious' ? 2 : f.thermal === 'fair' ? 1 : 0),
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
const fmtMhz = (v: number) => `${(v / 1000).toFixed(2)} GHz`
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

const THERMAL_LABEL: Record<string, string> = { nominal: '正常', fair: '偏高', serious: '严重', critical: '危急' }

// 默认卡序（R2.1 功能 #2：config.card_order 覆盖，hidden_cards 隐藏）。
// 'disk' 是占位 token：渲染时展开为逐盘卡（disk-<bsd>，内置+外置全显示，每盘一卡含全部信息）。
// 用户反馈 2026-12-29：删 ANE 卡（功率并在功耗卡副行）；GPU 升大卡；风扇紧跟功耗；
// 电池/风扇条件显示（无电池/无风扇机型不占位）。
const DEFAULT_ORDER = ['cpu', 'mem', 'gpu', 'power', 'temp', 'fan', 'disk', 'net', 'battery', 'proc']
// 卡片大小档位（用户反馈 2026-12-29）：0=小(1列) 1=大(2列) 2=特大(2列×2倍高)；
// 默认 cpu/mem/gpu=大，其余=小；config.card_sizes 可覆盖（右下角拖拽调整）。
const SIZE_CLASSES = ['size-small', 'size-big', 'size-tall']
const DEFAULT_SIZES: Record<string, number> = { cpu: 1, mem: 1, gpu: 1 }

// ---- 组件 ----

export function Monitor() {
  const { frames, snapshot, timeMode, config, setExpanded, setConfig } = useStore()
  const isLive = timeMode.kind === 'live'
  const range = currentRange(timeMode)

  // 补17：CPU 卡三模式（total/type/core）；逐核序列名 cpu.core.<i>（ring + 历史 blob 两路已支持）
  const cpuMode = config?.cpu_display_mode ?? 'total'
  const livePerCore = frames.length ? (frames[frames.length - 1].cpu.per_core ?? []) : []
  const curPerCore = snapshot?.cpu.per_core ?? []
  const coreN = Math.max(livePerCore.length, curPerCore.length)
  const eCount = snapshot?.device.cores.e ?? 4
  const pCount = Math.max(0, coreN - eCount)

  // 历史模式：拉全部卡片序列（CPU 非 total 模式加逐核序列）
  const [hist, setHist] = useState<Record<string, [number, number][]> | null>(null)
  useEffect(() => {
    if (isLive || !range) { setHist(null); return }
    let cancelled = false
    const load = () => {
      const names = Object.keys(FRAME_SERIES)
      if (cpuMode !== 'total') for (let i = 0; i < coreN; i++) names.push(`cpu.core.${i}`)
      api.history(names, range.from, range.to)
        .then((r) => { if (!cancelled) setHist(r.series) })
        .catch(() => { /* 下轮重试 */ })
    }
    load()
    // hist 模式 3s 轮询：所选窗口（尤其 now-ending 预设）的末点随新数据持续刷新
    const iv = setInterval(load, isLive ? 0 : 3000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [isLive, range?.from, range?.to, cpuMode, coreN])

  // live：每帧刷新（frames 变化触发重渲染）；hist 模式 3s 轮询
  const points = useMemo(() => {
    const out: Record<string, SparkPoint[]> = {}
    // 补27：live 但 WS 帧环空/停更（webview WS 死）时，图表回退 snapshot.history ring——
    // 大数字本就走 snapshot 轮询兜底，图不能比数字先死
    const freshFrame = frames.length > 0 && Date.now() - frames[frames.length - 1].ts_ms <= 5000
    const hw = snapshot?.history
    for (const name of Object.keys(FRAME_SERIES)) {
      if (isLive && !freshFrame && hw?.series[name]?.length) {
        const arr = hw.series[name]
        const now = Date.now() / 1000
        out[name] = arr.map((v, i) => ({ t: now - (arr.length - 1 - i) * hw.step_s, v }))
      } else {
        out[name] = isLive ? framesToPoints(frames, name) : histToPoints(hist?.[name])
      }
    }
    return out
  }, [frames, hist, isLive, snapshot])

  // 补17：CPU 多序列（type = P/E 类型均值；core = 逐核）。Y 轴固定 0–100%（yDomain）。
  // per_core 为 E 核在前：[0..e-1] = E，[e..] = P；值 0..1 → ×100。
  const avgPct = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length) * 100 : 0)
  const coreColor = (i: number) => {
    const isE = i < eCount
    const idx = isE ? i : i - eCount
    const n = Math.max(1, (isE ? eCount : pCount) - 1)
    const l = 68 - (idx / n) * 33 // 同类型内按核序号递减亮度以区分
    return `hsl(${isE ? 217 : 158} ${isE ? 72 : 55}% ${l.toFixed(0)}%)`
  }
  // 补18 四模式：total 单图；type 双图（P/E 类型均值各一张）；core-type 双图（同类型逐核重合一张）；
  // core-all 单图全核重合。'core' 为旧值，按 core-all 处理。
  const mode = cpuMode === 'core' ? 'core-all' : cpuMode
  const { cpuCharts } = useMemo(() => {
    if (mode === 'total' || coreN === 0) return { cpuCharts: undefined as undefined, cpuMulti: undefined as undefined }
    // 逐核点序列（live = WS 帧；hist = cpu.core.<i> blob）
    const perCorePts: SparkPoint[][] = []
    for (let i = 0; i < coreN; i++) {
      perCorePts.push(isLive
        ? frames.map((f) => ({ t: f.ts_ms / 1000, v: (f.cpu.per_core?.[i] ?? 0) * 100 }))
        : (hist?.[`cpu.core.${i}`] ?? []).map(([t, v]) => ({ t, v: v * 100 })))
    }
    // 类型均值（type 双图用）
    const pPts: SparkPoint[] = []
    const ePts: SparkPoint[] = []
    if (isLive) {
      for (const f of frames) {
        const pc = f.cpu.per_core ?? []
        if (!pc.length) continue
        const t = f.ts_ms / 1000
        ePts.push({ t, v: avgPct(pc.slice(0, eCount)) })
        pPts.push({ t, v: avgPct(pc.slice(eCount)) })
      }
    } else {
      const byTs = new Map<number, { e: number[]; p: number[] }>()
      for (const [k, arr] of Object.entries(hist ?? {})) {
        if (!k.startsWith('cpu.core.')) continue
        const i = parseInt(k.slice('cpu.core.'.length), 10)
        if (isNaN(i)) continue
        for (const [t, v] of arr) {
          let row = byTs.get(t)
          if (!row) { row = { e: [], p: [] }; byTs.set(t, row) }
          ;(i < eCount ? row.e : row.p).push(v * 100)
        }
      }
      for (const t of [...byTs.keys()].sort((a, b) => a - b)) {
        const row = byTs.get(t)!
        if (row.p.length) pPts.push({ t, v: row.p.reduce((a, b) => a + b, 0) / row.p.length })
        if (row.e.length) ePts.push({ t, v: row.e.reduce((a, b) => a + b, 0) / row.e.length })
      }
    }
    const pCoreSeries = perCorePts.slice(eCount).map((pts, i) => ({ points: pts, color: coreColor(eCount + i), label: `P${i}` }))
    const eCoreSeries = perCorePts.slice(0, eCount).map((pts, i) => ({ points: pts, color: coreColor(i), label: `E${i}` }))
    if (mode === 'type') {
      return {
        cpuCharts: [
          { label: `P ×${pCount}`, color: '#10b981', series: [{ points: pPts, color: '#10b981' }] },
          { label: `E ×${eCount}`, color: '#3b82f6', series: [{ points: ePts, color: '#3b82f6' }] },
        ],
        cpuMulti: undefined,
      }
    }
    if (mode === 'core-type') {
      return {
        cpuCharts: [
          { label: `P ×${pCount}`, color: '#10b981', series: pCoreSeries },
          { label: `E ×${eCount}`, color: '#3b82f6', series: eCoreSeries },
        ],
        cpuMulti: undefined,
      }
    }
    // core-all（补18b）：每核一张细图，上下排不重叠，各自 0–100%
    return {
      cpuCharts: perCorePts.map((pts, i) => ({
        label: i < eCount ? `E${i}` : `P${i - eCount}`,
        color: coreColor(i),
        series: [{ points: pts, color: coreColor(i) }],
      })),
      cpuMulti: undefined,
    }
  }, [mode, frames, hist, isLive, coreN, eCount, pCount]) // eslint-disable-line react-hooks/exhaustive-deps

  const snap: Snapshot | null = snapshot
  const th = config?.thresholds
  const latest = (name: string): number | null => {
    // 大数字一律优先最新 WS 帧（1Hz）——WS 与 timeMode 无关，hist 模式下帧照样在推，
    // 所以非 Live 模式的大数字也能秒级刷新（之前 hist 读历史末点 + stale snapshot → 冻住）。
    const f = frames[frames.length - 1]
    if (f && Date.now() - f.ts_ms <= 3000 && FRAME_SERIES[name]) return FRAME_SERIES[name](f)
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
    ssds: snap.ssds ?? [], processes: snap.processes ?? [], wifi: snap.wifi ?? null,
    thermal: snap.thermal ?? 'nominal', tcp: snap.tcp_established ?? 0,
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
  const load1 = lv(latest('cpu.load1'), cur?.cpu.load?.[0], null)
  const freqP = lv(latest('cpu.freq_p_mhz'), cur?.cpu.freq_p_mhz, null)
  const freqE = lv(latest('cpu.freq_e_mhz'), cur?.cpu.freq_e_mhz, null)
  const throttled = cur?.cpu.throttled ?? false
  const procCount = cur?.cpu.proc_count ?? 0
  const threadCount = cur?.cpu.thread_count ?? 0
  const memUsed = lv(latest('mem.used_gb'), cur?.mem.used_gb, 0)
  const memTotal = cur?.mem.total_gb ?? 0
  const pressure = cur?.mem.pressure ?? 'normal'
  const swap = lv(latest('mem.swap_gb'), cur?.mem.swap_gb, 0)
  const gpuUtil = lv(latest('gpu.util'), cur?.gpu.util, null)
  const gpuPower = lv(latest('gpu.power_w'), cur?.gpu.power_w, null)
  const gpuTemp = lv(latest('gpu.temp_c'), cur?.gpu.temp_c, null)
  const anePower = lv(latest('ane.power_w'), cur?.ane.power_w, null)
  const diskR = lv(latest('disk.read_mbs'), cur?.disk.read_mbs, 0)
  const diskW = lv(latest('disk.write_mbs'), cur?.disk.write_mbs, 0)
  const netRx = lv(latest('net.rx_mbs'), cur ? Object.values(cur.net).reduce((s, i) => s + i.rx_mbs, 0) : null, 0)
  const netTx = lv(latest('net.tx_mbs'), cur ? Object.values(cur.net).reduce((s, i) => s + i.tx_mbs, 0) : null, 0)
  const batt = cur?.battery ?? null
  const fans = cur?.fans ?? []
  const fan = fans[0] ?? null
  const ssds = cur?.ssds ?? []
  const thermal = cur?.thermal ?? 'nominal'
  const processes = cur?.processes ?? []
  const topProc = processes[0] ?? null
  const wifi = cur?.wifi ?? null
  const tcp = cur?.tcp ?? 0

  const tempAlert = cpuTemp != null && th != null && cpuTemp >= th.temp_c
  const pkgTotal = (pkgW ?? 0) + (gpuPower ?? 0) + (anePower ?? 0)
  // 补27：整机功率 = SMC PSTR 板级瓦数；helper 未装回落 SoC 合计
  const boardW = lv(latest('power.board_w'), cur?.cpu.board_w, null)
  const powerW = boardW ?? pkgTotal
  const powerAlert = th != null && powerW >= th.package_w
  const pressAlert = pressure === 'critical'
  const ssdAlert = ssds.some((s) => (s.pct_used ?? 0) >= 90 || (s.critical_warning ?? 0) !== 0 || (s.media_errors ?? 0) > 0 || (s.temp_c ?? 0) >= 80)

  const subStats = (name: string, fmt: (v: number) => string) => {
    const s = stats(points[name] ?? [])
    if (!s) return null
    return <span>min {fmt(s.min)} · max {fmt(s.max)} · avg {fmt(s.avg)}</span>
  }

  const open = (id: string) => setExpanded(id)
  // 历史模式：x 轴按选中窗口缩放，数据不足处留空（live 模式用 ring buffer 自身范围）
  const xDomain: [number, number] | undefined = isLive || !range ? undefined : [range.from, range.to]

  // ---- 卡片排序/隐藏（R2.1 功能 #2；用户反馈 2026-12-29：上移/下移 → 整卡拖拽）----
  const hidden = new Set(config?.hidden_cards ?? [])
  const diskIds = (cur?.disk.devices ?? []).map((d) => `disk-${d.name}`)
  // card_order 直接存可见 id（含 disk-<bsd> 具体盘）；旧 'disk' token 兼容：被具体盘 id 取代时不再重复展开
  // 乐观序（补12）：drop 后立刻本地换位（FLIP 动画一次到位），config 回包后清除
  const [orderOpt, setOrderOpt] = useState<string[] | null>(null)
  useEffect(() => { setOrderOpt(null) }, [config?.card_order])
  const ordered = useMemo(() => {
    const src = orderOpt ?? (config?.card_order ?? [])
    const cfg = src.filter((id) => DEFAULT_ORDER.includes(id) || id.startsWith('disk-'))
    const hasDisk = cfg.some((id) => id.startsWith('disk-'))
    const rest = DEFAULT_ORDER.filter((id) => !cfg.includes(id) && !(id === 'disk' && hasDisk))
    return [...cfg, ...rest]
  }, [config?.card_order, orderOpt])
  const visible = ordered
    // 'disk' token（无具体盘 id 入序时）展开为当前全部逐盘卡
    .flatMap((id) => (id === 'disk' ? diskIds : [id]))
    .filter((id) => !hidden.has(id))
    // 条件卡（用户反馈 2026-12-29）：电池仅当真有电池；风扇仅当真有风扇（fanless 机型服务端不合成）
    .filter((id) => (id !== 'battery' || batt != null) && (id !== 'fan' || fans.length > 0))

  // 大小档位：config 覆盖 > 内置默认 > 小
  const sizeOf = (id: string) => {
    const v = config?.card_sizes?.[id]
    return v != null ? Math.min(2, Math.max(0, Math.floor(v))) : (DEFAULT_SIZES[id] ?? 0)
  }
  // 补20：分核心类型 / 逐核心·分类型 强制 CPU 卡特大档（双图要高度才放得下）；
  // 逐核心·全部 保持档位定高，内部 16 行细图改可滚动 list（不撑高网格行）。
  const effSize = (id: string) => (id === 'cpu' && (mode === 'type' || mode === 'core-type') ? 2 : sizeOf(id))

  const patchCards = (next: { hidden_cards?: string[]; card_order?: string[]; card_sizes?: Record<string, number>; cpu_display_mode?: string }) => {
    api.setConfig(next).then(setConfig).catch(() => {})
  }
  const menuFor = (id: string) => {
    const base = { hide: () => patchCards({ hidden_cards: [...hidden, id] }) }
    if (id !== 'cpu') return base
    // 补17/18：CPU 显示模式切换（DESIGN「CPU 卡显示模式」）
    const mode = cpuMode === 'core' ? 'core-all' : cpuMode
    return {
      ...base,
      items: [
        { label: '总利用率', active: mode === 'total', onClick: () => patchCards({ cpu_display_mode: 'total' }) },
        { label: '分核心类型（双图 P/E）', active: mode === 'type', onClick: () => patchCards({ cpu_display_mode: 'type' }) },
        { label: '逐核心·分类型（双图）', active: mode === 'core-type', onClick: () => patchCards({ cpu_display_mode: 'core-type' }) },
        { label: '逐核心·全部（单图）', active: mode === 'core-all', onClick: () => patchCards({ cpu_display_mode: 'core-all' }) },
      ],
    }
  }

  // 拖拽排序（用户反馈 2026-12-29；补10/补11：WKWebView 的 HTML5 DnD 整个不可靠
  // ——drop 事件根本不触发——改为指针事件自实现：mousedown 起步、移动 >6px 开拖、
  // 全局 mouseup 用 elementFromPoint 找落点卡。Chromium/WKWebView 行为一致。）
  const [dragging, setDragging] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const dragSrc = useRef<string | null>(null)
  const dragPending = useRef<{ id: string; x: number; y: number } | null>(null)
  const lastDragEnd = useRef(0)
  // 补12 动画：FLIP 换位 + 被拖卡浮起跟随光标
  const itemRefs = useRef(new Map<string, HTMLDivElement>())
  const prevRects = useRef(new Map<string, DOMRect>())
  const dragFloat = useRef<{ el: HTMLDivElement; startX: number; startY: number } | null>(null)

  // FLIP：仅当卡片顺序（visible key）真变化时才做换位动画。
  // 补13 教训：无门控时每渲染都跑——Live 1Hz 刷新/副行文字变化/页面滚动都会改 rect，
  // 全卡被误判成"位移"上下跳；拖动中浮卡 transform 也被反复覆写 → 乱飞。
  const measureRects = () => {
    const next = new Map<string, DOMRect>()
    itemRefs.current.forEach((el, id) => { if (el) next.set(id, el.getBoundingClientRect()) })
    return next
  }
  const flipKeyRef = useRef<string | null>(null)
  // 补15：key 加入大小档位签名 → 缩放落档也触发 FLIP（scale 反演 + 换位滑动）
  useLayoutEffect(() => {
    const next = measureRects()
    const key = visible.join('|') + '#' + visible.map((id) => sizeOf(id)).join('')
    const keyChanged = flipKeyRef.current !== key
    flipKeyRef.current = key
    if (keyChanged) {
      itemRefs.current.forEach((el, id) => {
        const prev = prevRects.current.get(id)
        const now = next.get(id)
        if (!prev || !now) return
        const dx = prev.left - now.left
        const dy = prev.top - now.top
        const sx = prev.width / Math.max(1, now.width)
        const sy = prev.height / Math.max(1, now.height)
        const moved = Math.abs(dx) >= 1 || Math.abs(dy) >= 1
        const scaled = Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01
        if (!moved && !scaled) return
        el.style.transition = 'none'
        el.style.transformOrigin = '0 0'
        el.style.transform = `translate(${dx}px, ${dy}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`
        void el.offsetHeight // reflow：先应用反变换
        el.style.transition = 'transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1)'
        el.style.transform = ''
      })
    }
    prevRects.current = next
  })

  // window mousemove/mouseup 常挂（不随 dragging 状态挂/摘）：快速拖拽时 React effect
  // 可能赶不上 mouseup（补11 Chromium 回归教训）；latest visible/patchCards 走 ref。
  const visibleRef = useRef<string[]>([])
  visibleRef.current = visible
  const patchCardsRef = useRef(patchCards)
  patchCardsRef.current = patchCards
  const setOrderOptRef = useRef(setOrderOpt)
  setOrderOptRef.current = setOrderOpt
  // 大小调整（补14）：右下角手柄拖拽。补15：拖动中卡片宽高 1:1 跟手（内联 px，
  // 夹在档位边界内），松手按最终尺寸定档 → FLIP 从跟手尺寸平滑动画到档位尺寸。
  const resizeState = useRef<{
    id: string; el: HTMLDivElement; card: HTMLElement
    startX: number; startY: number; tier: number
    w0: number; h0: number; w1: number; w2: number; h1: number; h2: number; h3: number
    guide: HTMLDivElement; tip: HTMLDivElement
  } | null>(null)
  const configSizesRef = useRef<Record<string, number>>({})
  configSizesRef.current = config?.card_sizes ?? {}
  const resizeFor = (id: string) => (e: React.MouseEvent) => {
    e.stopPropagation()
    const item = itemRefs.current.get(id)
    if (!item) return
    const card = (item.querySelector('.card') as HTMLElement | null) ?? item
    const r = card.getBoundingClientRect()
    const grid = item.parentElement
    const gridW = grid ? grid.getBoundingClientRect().width : r.width
    const colW = (gridW - 3 * 14) / 4
    // 补16：占位指导——虚线框（落档尺寸）+ 档位号角标，拖完移除
    const guide = document.createElement('div')
    guide.className = 'resize-guide'
    document.body.appendChild(guide)
    const tip = document.createElement('div')
    tip.className = 'resize-tip'
    document.body.appendChild(tip)
    resizeState.current = {
      id, el: item, card, startX: e.clientX, startY: e.clientY, tier: sizeOf(id),
      w0: r.width, h0: r.height, w1: colW, w2: colW * 2 + 14,
      h1: 202, h2: 202, h3: 202 * 2 + 14,
      guide, tip,
    }
  }
  useEffect(() => {
    // 全局 mousemove：起拖判定不能只靠源卡上的事件——快速拖拽时 mousedown 后
    // 第一个 move 可能直接落在目标卡上（补11）。
    const move = (e: MouseEvent) => {
      const rs = resizeState.current
      if (rs) {
        // 跟手缩放：宽高夹在档位边界（小宽→大宽；小高→特大高）
        const w = Math.min(rs.w2, Math.max(rs.w1, rs.w0 + (e.clientX - rs.startX)))
        const h = Math.min(rs.h3, Math.max(rs.h1, rs.h0 + (e.clientY - rs.startY)))
        rs.card.style.flex = 'none'
        rs.card.style.width = `${w.toFixed(0)}px`
        rs.card.style.height = `${h.toFixed(0)}px`
        rs.card.style.transition = 'none'
        const wide = w >= (rs.w1 + rs.w2) / 2
        const tallH = h >= rs.h2 + 60
        rs.tier = wide ? (tallH ? 2 : 1) : (tallH ? 2 : 0)
        // 补16：占位指导——虚线框画在卡片槽位上（=松手落档尺寸），角标跟随光标显档位名
        const slot = rs.el.getBoundingClientRect()
        const tw = rs.tier >= 1 ? rs.w2 : rs.w1
        const th = rs.tier >= 2 ? rs.h3 : rs.h2
        rs.guide.style.display = 'block'
        rs.guide.style.left = `${slot.left}px`
        rs.guide.style.top = `${slot.top}px`
        rs.guide.style.width = `${tw.toFixed(0)}px`
        rs.guide.style.height = `${th}px`
        rs.tip.style.display = 'block'
        rs.tip.style.left = `${e.clientX + 14}px`
        rs.tip.style.top = `${e.clientY + 14}px`
        rs.tip.textContent = ['小', '大', '特大'][rs.tier]
        return
      }
      if (dragSrc.current) {
        // 浮卡跟随光标（transform 不影响布局，原位置留空槽）
        const f = dragFloat.current
        if (f) f.el.style.transform = `translate(${e.clientX - f.startX}px, ${e.clientY - f.startY}px) rotate(1.2deg) scale(1.03)`
        return
      }
      const p = dragPending.current
      if (!p) return
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) {
        dragSrc.current = p.id
        setDragging(p.id)
        const el = itemRefs.current.get(p.id)
        if (el) {
          dragFloat.current = { el, startX: e.clientX, startY: e.clientY }
          el.style.position = 'relative' // relative 保持网格槽位，transform 浮起
          el.style.zIndex = '60'
          el.style.transition = 'none'   // 跟手 1:1，不 lag
          el.style.pointerEvents = 'none' // elementFromPoint 能看穿浮卡找到落点
        }
      }
    }
    const up = (e: MouseEvent) => {
      // 大小调整落定：清跟手内联样式 → FLIP prev 记为松手时的跟手尺寸（动画从它出发）→ 持久化档位
      const rs = resizeState.current
      if (rs) {
        resizeState.current = null
        const liveRect = rs.card.getBoundingClientRect()
        rs.card.style.flex = ''
        rs.card.style.width = ''
        rs.card.style.height = ''
        rs.card.style.transition = ''
        rs.guide.remove()
        rs.tip.remove()
        prevRects.current.set(rs.id, liveRect)
        lastDragEnd.current = Date.now()
        if (rs.tier !== (configSizesRef.current[rs.id] ?? DEFAULT_SIZES[rs.id] ?? 0)) {
          patchCardsRef.current({ card_sizes: { ...configSizesRef.current, [rs.id]: rs.tier } })
        } else {
          // 档位没变也刷一次 rect 记录，避免下次 FLIP 拿 stale prev
          prevRects.current.set(rs.id, liveRect)
        }
        return
      }
      const src = dragSrc.current
      dragPending.current = null
      if (!src) return
      dragSrc.current = null
      const f = dragFloat.current
      if (f) {
        f.el.style.transform = ''
        f.el.style.position = ''
        f.el.style.zIndex = ''
        f.el.style.transition = ''
        f.el.style.pointerEvents = ''
        dragFloat.current = null
      }
      setDragging(null); setDragOver(null)
      lastDragEnd.current = Date.now()
      const el = document.elementFromPoint(e.clientX, e.clientY)
      const targetId = el?.closest('[data-card]')?.getAttribute('data-card')
      if (!targetId || targetId === src) return
      const v = visibleRef.current.filter((x) => x !== src)
      const at = v.indexOf(targetId)
      v.splice(at < 0 ? v.length : at, 0, src)
      setOrderOptRef.current(v) // 乐观换位：FLIP 立刻动，不等服务端回包
      patchCardsRef.current({ card_order: v })
    }
    // 补19：mouseup 可能丢失（窗口外/其他应用释放）→ 内联尺寸/浮卡/占位框卡死，
    // 网格右边放不下卡、要再 resize 一次才恢复。任意新 mousedown 清残留态。
    const down = (e: MouseEvent) => {
      const rs = resizeState.current
      if (rs && !(e.target instanceof Node && rs.el.contains(e.target))) {
        rs.card.style.flex = ''
        rs.card.style.width = ''
        rs.card.style.height = ''
        rs.card.style.transition = ''
        rs.guide.remove()
        rs.tip.remove()
        resizeState.current = null
      }
      const src = dragSrc.current
      if (src) {
        const el = itemRefs.current.get(src)
        if (!(e.target instanceof Node && el?.contains(e.target))) {
          if (el) {
            el.style.transform = ''
            el.style.position = ''
            el.style.zIndex = ''
            el.style.transition = ''
            el.style.pointerEvents = ''
          }
          dragSrc.current = null
          dragPending.current = null
          dragFloat.current = null
          setDragging(null)
          setDragOver(null)
        }
      }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('mousedown', down, true)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('mousedown', down, true)
    }
  }, [])

  const dragProps = (id: string) => ({
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button !== 0) return
      dragPending.current = { id, x: e.clientX, y: e.clientY }
      // 起拖前重测旧位置：滚动后 prevRects 可能 stale，drop 飞入会算错起点
      prevRects.current = measureRects()
    },
    onMouseMove: () => {
      // 起拖/浮卡跟随全归全局 window mousemove（React 根监听先于 window 触发，
      // 这里若抢跑会漏设 dragFloat → 浮卡无 transform，补12 教训）；本卡只更新落点高亮
      if (dragSrc.current && dragOver !== id) setDragOver(id)
    },
    // 拖放结束后 400ms 内的 click 吞掉，避免误展开卡片
    onClickCapture: (e: React.MouseEvent) => {
      if (Date.now() - lastDragEnd.current < 400) { e.stopPropagation(); e.preventDefault() }
    },
  })

  // 逐核常驻热力行（R2.3 #16）：最新帧 per_core

  const CARDS: Record<string, ReactNode> = {
    cpu: (
      <Card
        key="cpu" id="cpu" big={sizeOf('cpu') >= 1} title="CPU" icon={<IconCpu />}
        value={(cpuUtil * 100).toFixed(0)} unit="%"
        sub={
          <>
            P 集群 {(pRes * 100).toFixed(0)}% · E 集群 {(eRes * 100).toFixed(0)}%
            {pkgW != null && <> · package {pkgW.toFixed(1)} W</>}
            {cpuTemp != null && <> · {cpuTemp.toFixed(0)} °C</>}
            {load1 != null && <> · load {load1.toFixed(1)}</>}
            {freqP != null && freqE != null && <> · P {fmtMhz(freqP)} / E {fmtMhz(freqE)}</>}
            {procCount > 0 && <> · {procCount} 进程 / {threadCount} 线程</>}
            {throttled && <span className="warn"> · 降频中</span>}
          </>
        }
        points={points['cpu.util'].map((p) => ({ t: p.t, v: p.v * 100 }))} color={GREEN} formatValue={(v) => `${v.toFixed(0)}%`}
        charts={cpuCharts} chartsCompact={mode === 'core-all'} yDomain={[0, 100]}
        xDomain={xDomain} onClick={() => open('cpu')} onMenu={menuFor('cpu')} onResizeStart={resizeFor('cpu')}
      />
    ),
    mem: (
      <Card
        key="mem" id="mem" big={sizeOf('mem') >= 1} title="统一内存" icon={<IconMem />}
        value={memUsed.toFixed(1)} unit={`/ ${memTotal.toFixed(0)} GB`}
        sub={
          <>
            压力 <span className={pressure === 'critical' ? 'crit' : pressure === 'warn' ? 'warn' : ''}>{pressure}</span>
            {' · '}swap {swap.toFixed(1)} GB
            {cur?.mem.compressed_gb != null && <> · 压缩 {cur.mem.compressed_gb.toFixed(1)} GB</>}
            {(cur?.mem.pagein_ps ?? 0) > 0 && <> · page-in {cur!.mem.pagein_ps!.toFixed(0)}/s</>}
          </>
        }
        extra={cur ? (
          <MemBreakdownBar
            app={cur.mem.app_gb ?? 0} wired={cur.mem.wired_gb ?? 0}
            compressed={cur.mem.compressed_gb ?? 0} cache={cur.mem.cache_gb ?? 0}
            total={memTotal}
          />
        ) : undefined}
        points={points['mem.used_gb']} color={GREEN} formatValue={fmtGb}
        alert={pressAlert}
        xDomain={xDomain} onClick={() => open('mem')} onMenu={menuFor('mem')} onResizeStart={resizeFor('mem')}
      />
    ),
    gpu: (
      <Card
        key="gpu" id="gpu" big={sizeOf('gpu') >= 1} title="GPU" icon={<IconGpu />}
        value={gpuUtil != null ? gpuUtil.toFixed(0) : null} unit="%"
        sub={
          // 用户反馈 2026-12-29：删降级警告文案（"需 powermetrics（sudo）"等）
          gpuPower != null ? <>{gpuPower.toFixed(1)} W{gpuTemp != null && <> · {gpuTemp.toFixed(0)} °C</>}</> : gpuTemp != null ? <>{gpuTemp.toFixed(0)} °C</> : null
        }
        points={points['gpu.power_w']} color={GREEN} formatValue={fmtW}
        xDomain={xDomain} onClick={() => open('gpu')} onMenu={menuFor('gpu')} onResizeStart={resizeFor('gpu')}
      />
    ),
    temp: (
      <Card
        key="temp" id="temp" title="温度" icon={<IconTemp />}
        value={cpuTemp != null ? cpuTemp.toFixed(1) : null} unit="°C"
        sub={
          <>
            {gpuTemp != null ? <>GPU(tdev) {gpuTemp.toFixed(1)} °C</> : null}
            {thermal !== 'nominal' && <span className={thermal === 'critical' ? 'crit' : 'warn'}> · 热状态 {THERMAL_LABEL[thermal] ?? thermal}</span>}
          </>
        }
        points={points['cpu.temp_c']} color={AMBER} threshold={th?.temp_c ?? null} formatValue={fmtC}
        alert={tempAlert}
        xDomain={xDomain} onClick={() => open('temp')} onMenu={menuFor('temp')} onResizeStart={resizeFor('temp')}
      />
    ),
    power: (
      <Card
        key="power" id="power" title="功耗" icon={<IconPower />}
        value={powerW > 0 ? powerW.toFixed(1) : null} unit="W"
        sub={
          pkgTotal > 0
            ? <>cpu {(pkgW ?? 0).toFixed(1)} · gpu {(gpuPower ?? 0).toFixed(1)}{anePower != null && <> · ane {anePower.toFixed(1)}</>}</>
            : null
        }
        points={points['power.board_w']} color={GREEN} threshold={th?.package_w ?? null} formatValue={fmtW}
        yFloor={0} // 功率非负；idle 0.x W 波动要看得见
        alert={powerAlert}
        xDomain={xDomain} onClick={() => open('power')} onMenu={menuFor('power')} onResizeStart={resizeFor('power')}
      />
    ),
    // 逐盘卡由 diskCard() 动态生成（id = disk-<bsd>），不在此表内
    net: (
      <Card
        key="net" id="net" title="网络" icon={<IconNet />}
        value={rateParts(netRx).v} unit={`${rateParts(netRx).u} ↓`}
        sub={
          <>
            ↑ 发送 {fmtRate(netTx)}
            {/* 用户反馈 2026-12-29：macOS 枚举 en0-en6 等 7 个接口，全列太长。
                只列有流量的（≥0.05 MB/s）且 ≥2 个时才显示；全量明细在展开视图。 */}
            {(() => {
              const active = Object.entries(cur?.net ?? {}).filter(([, i]) => i.rx_mbs + i.tx_mbs >= 0.05)
              if (active.length < 2) return null
              return (
                <> · {active.slice(0, 3).map(([k, i]) => `${k} ↓${fmtRate(i.rx_mbs)} ↑${fmtRate(i.tx_mbs)}`).join(' · ')}
                  {active.length > 3 && ` 等 ${active.length} 个`}</>
              )
            })()}
            {wifi && <span> · Wi-Fi{wifi.ssid ? ` ${wifi.ssid}` : ''}{wifi.rssi != null && ` ${wifi.rssi} dBm`}{wifi.channel != null && ` ch${wifi.channel}`}{wifi.tx_rate_mbps != null && ` ${wifi.tx_rate_mbps.toFixed(0)} Mbps`}</span>}
            {tcp > 0 && <span> · TCP {tcp}</span>}
          </>
        }
        points={points['net.rx_mbs']} color={BLUE} formatValue={fmtRate}
        xDomain={xDomain} onClick={() => open('net')} onMenu={menuFor('net')} onResizeStart={resizeFor('net')}
      />
    ),
    battery: (
      <Card
        key="battery" id="battery" title="电池" icon={<IconBattery />}
        value={batt?.pct != null ? (batt.pct * 100).toFixed(0) : null} unit="%"
        sub={
          batt
            ? <>
                {batt.charging ? '充电中' : '放电'}
                {batt.rate_w != null && <> · {Math.abs(batt.rate_w).toFixed(1)} W</>}
                {batt.health_pct != null && <> · 健康 {batt.health_pct.toFixed(0)}%</>}
                {batt.time_min != null && batt.time_min > 0 && <> · {batt.time_min >= 60 ? `${Math.floor(batt.time_min / 60)}h${batt.time_min % 60}m` : `${batt.time_min}m`}</>}
                {batt.cycle_count != null && <> · {batt.cycle_count} 循环</>}
              </>
            : null
        }
        points={points['batt.pct']} color={GREEN} formatValue={(v) => `${(v * 100).toFixed(0)}%`}
        yDomain={[0, 1]} // 用户反馈 2026-12-29：电池纵轴固定 0–100%
        xDomain={xDomain} onClick={() => open('battery')} onMenu={menuFor('battery')} onResizeStart={resizeFor('battery')}
      />
    ),
    fan: (
      <Card
        key="fan" id="fan" title="风扇" icon={<IconFan />}
        value={fan ? fan.rpm.toFixed(0) : null} unit="rpm"
        sub={
          fans.length > 0
            ? <span>{fans.every((f) => f.rpm === 0) ? '静音' : fans.map((f) => `${f.name} ${f.rpm === 0 ? '停转' : `${f.rpm} rpm`}`).join(' · ')}</span>
            : null
        }
        points={points['fan.rpm']} color={GREEN} formatValue={fmtRpm}
        yFloor={0} // 用户反馈 2026-12-29：rpm 非负量，idle 停转全 0 时轴不冒负数
        xDomain={xDomain} onClick={() => open('fan')} onMenu={menuFor('fan')} onResizeStart={resizeFor('fan')}
      />
    ),
    proc: (
      <Card
        key="proc" id="proc" title="进程" icon={<IconCpu />}
        value={procCount > 0 ? String(procCount) : null} unit="个"
        sub={topProc ? <span>Top: {topProc.name} {topProc.cpu_pct.toFixed(1)}% · {topProc.mem_mb.toFixed(0)} MB</span> : <span>—</span>}
        points={points['cpu.proc_count']} color={GREEN} formatValue={(v) => v.toFixed(0)}
        xDomain={xDomain} onClick={() => open('proc')} onMenu={menuFor('proc')} onResizeStart={resizeFor('proc')}
      />
    ),
  }

  // 逐盘卡（用户反馈 2026-12-28：内置+外置全显示，每盘所有信息集中一卡）：
  // IO 读写 + SMART（型号/温度/健康/读写 TB/通电 h）+ 容量（IOMedia Size；根卷 used 挂第一块盘）
  const diskCard = (d: DiskDevIo, idx: number) => {
    const ssd = ssds.find((s) => s.bsd === d.name) ?? null
    const hist = idx === 0 ? points['disk.d0_read_mbs'] : idx === 1 ? points['disk.d1_read_mbs'] : []
    const alert =
      (ssd?.pct_used ?? 0) >= 90 || (ssd?.critical_warning ?? 0) !== 0 || (ssd?.media_errors ?? 0) > 0 || (ssd?.temp_c ?? 0) >= 80
    return (
      <Card
        key={d.name} id={`disk-${d.name}`} title={d.display_name || d.name} icon={<IconDisk />}
        value={rateParts(d.read_mbs).v} unit={`${rateParts(d.read_mbs).u} ↓`}
        sub={
          <>
            {d.name} · ↑ {fmtRate(d.write_mbs)}
            {ssd?.model && <> · {ssd.model}</>}
            {ssd?.temp_c != null && <> · {ssd.temp_c.toFixed(0)} °C</>}
            {ssd?.pct_used != null && <> · 健康 {(100 - ssd.pct_used).toFixed(0)}%</>}
            {ssd?.tb_read != null && ssd.tb_written != null && <> · 读 {ssd.tb_read.toFixed(1)} / 写 {ssd.tb_written.toFixed(1)} TB</>}
            {ssd?.poh != null && <> · {ssd.poh.toFixed(0)} h</>}
            {d.size_gb != null && d.size_gb > 0 && (
              d.vol_used_gb != null
                ? <> · 根卷 {d.vol_used_gb.toFixed(0)}/{d.size_gb.toFixed(0)} GB</>
                : <> · {d.size_gb >= 1000 ? `${(d.size_gb / 1000).toFixed(1)} TB` : `${d.size_gb.toFixed(0)} GB`}</>
            )}
          </>
        }
        points={hist} color={BLUE} formatValue={fmtRate}
        yFloor={0} // 用户反馈 2026-12-29：速率非负量，idle 全 0 时轴不冒负数
        alert={alert}
        xDomain={xDomain} onClick={() => open(`disk-${d.name}`)} onMenu={menuFor(`disk-${d.name}`)} onResizeStart={resizeFor(`disk-${d.name}`)}
      />
    )
  }

  // 自定义序列卡（R2.3 元功能）
  const customCards = (config?.custom_series ?? []).filter((s) => FRAME_SERIES[s]).map((name) => {
    const v = latest(name)
    return (
      <Card
        key={`custom-${name}`} id={`custom-${name}`} title={name} icon={<IconCpu />}
        value={v != null && isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)) : null}
        points={points[name] ?? []} color={BLUE}
        xDomain={xDomain}
      />
    )
  })

  return (
    <div>
      {/* 统一 4 列网格：大卡跨 2 列 → 第二行 GPU + 功耗 + 温度；整卡拖拽排序 */}
      <div className="grid">
        {visible.map((id) => {
          let node: ReactNode = null
          if (id.startsWith('disk-')) {
            const idx = diskIds.indexOf(id)
            const d = cur?.disk.devices?.[idx]
            node = d ? diskCard(d, idx) : null
          } else {
            node = CARDS[id] ?? null
          }
          if (!node) return null
          return (
            <div
              key={id}
              ref={(el) => { if (el) itemRefs.current.set(id, el); else itemRefs.current.delete(id) }}
              className={`grid-item ${SIZE_CLASSES[effSize(id)]}${dragOver === id && dragging !== id ? ' drag-over' : ''}${dragging === id ? ' dragging' : ''}`}
              {...dragProps(id)}
            >
              {node}
            </div>
          )
        })}
        {customCards}
      </div>

      {/* 补19：常驻逐核热力行移除（用户：底部莫名长条方块）——逐核利用率已由 CPU 卡 core 模式承担 */}

      {hidden.size > 0 && (
        <div className="hint" style={{ marginTop: 8 }}>
          {hidden.size} 张卡已隐藏 ·{' '}
          <button className="link-btn" onClick={() => patchCards({ hidden_cards: [] })}>全部恢复</button>
        </div>
      )}
    </div>
  )
}