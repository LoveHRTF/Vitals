import { isZh, tr } from '../i18n'
// Monitor 页：Strata 复刻布局（DESIGN §6）——2 大卡 + 小卡网格（R2 扩到 13 卡 + 自定义序列卡）。

// R2.1：per-interface 网络分解、内存分解条、负载平均、热状态、磁盘容量卡、逐盘 IO、风扇全量、
//       卡片 hide/show + 排序（config 持久化）、进程/线程总数。
// R2.2：进程 Top 卡、CPU 频率、GPU 利用率、电池健康、SSD 卡、接口 errors/drops、充放电速率、节流指示。
// R2.3：Wi-Fi 链路、常驻逐核热力图行、TCP 连接数、自定义序列卡。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fanSeries } from '../fans'
import { api } from '../api'
import { fanIndexOf, seriesAvailable, seriesInfo, seriesLabel, seriesValue, type SeriesGroup } from '../series'
import { reducedMotion, reorderSpring, settleFrames } from '../motion'
import { IS_COMPACT, IS_GAUGE, IS_PANEL } from '../panel'
import { arrange, availableCards, listPatch, SURFACE, withShownOrder } from '../cards'
import { currentRange, useStore } from '../store'
import type { DiskDevIo, Frame } from '../types'
import { byLevel, coreColor as coreColorOf, coreGroups, coreLabel, coreStyle, pick, type CoreGroup } from '../cores'
import { Card, MemBreakdownBar, UsageBar } from './Card'
import type { SparkPoint } from './Sparkline'
import {
  IconBattery, IconCpu, IconDisk, IconFan, IconGpu, IconMem, IconNet, IconPower, IconTemp,
} from './icons'

const GROUP_ICONS: Record<SeriesGroup, typeof IconCpu> = {
  cpu: IconCpu, gpu: IconGpu, mem: IconMem, disk: IconDisk, net: IconNet,
  power: IconPower, temp: IconTemp, fan: IconFan, batt: IconBattery, sys: IconCpu,
}
const GROUP_COLORS: Record<SeriesGroup, string> = {
  cpu: 'var(--green)', gpu: 'var(--blue)', mem: 'var(--green)', disk: 'var(--blue)', net: 'var(--blue)',
  power: 'var(--amber)', temp: 'var(--amber)', fan: 'var(--blue)', batt: 'var(--green)', sys: 'var(--blue)',
}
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
  'power.board_w': (f) => f.cpu.board_w ?? null,
  'cpu.p_residency': (f) => f.cpu.p_residency,
  'cpu.e_residency': (f) => f.cpu.e_residency,
  'cpu.l2_residency': (f) => f.cpu.l2_residency ?? null,
  'cpu.load1': (f) => f.cpu.load?.[0] ?? null,
  'cpu.load5': (f) => f.cpu.load?.[1] ?? null,
  'cpu.load15': (f) => f.cpu.load?.[2] ?? null,
  'cpu.freq_p_mhz': (f) => f.cpu.freq_p_mhz ?? null,
  'cpu.freq_e_mhz': (f) => f.cpu.freq_e_mhz ?? null,
  'cpu.freq_l2_mhz': (f) => f.cpu.freq_l2_mhz ?? null,
  'cpu.throttled': (f) => (f.cpu.throttled ? 1 : 0),
  'cpu.proc_count': (f) => f.cpu.proc_count ?? null,
  'cpu.thread_count': (f) => f.cpu.thread_count ?? null,
  'gpu.util': (f) => f.gpu.util,
  'gpu.power_w': (f) => f.gpu.power_w,
  'gpu.temp_c': (f) => f.gpu.temp_c,
  'ane.util': (f) => f.ane.util,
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
  'net.rx_mbs': (f) => netSum(f, 'rx_mbs'),
  'net.tx_mbs': (f) => netSum(f, 'tx_mbs'),
  'batt.pct': (f) => f.battery?.pct ?? null,
  'batt.health_pct': (f) => f.battery?.health_pct ?? null,
  'batt.rate_w': (f) => f.battery?.rate_w ?? null,
  'batt.charging': (f) => (f.battery ? (f.battery.charging ? 1 : 0) : null),
  'self.cpu_pct': (f) => f.selfmon?.cpu_pct ?? null,
  'self.rss_mb': (f) => f.selfmon?.rss_mb ?? null,
  'fan.rpm': (f) => f.fans.find(fan => fan.name === 'Fan 0')?.rpm ?? null,
  'ssd.temp_c': (f) => (f.ssds ?? []).reduce((m: number | null, s) => (s.temp_c != null ? (m == null ? s.temp_c : Math.max(m, s.temp_c)) : m), null),
  'ssd.pct_used': (f) => (f.ssds ?? []).reduce((m: number | null, s) => (s.pct_used != null ? (m == null ? s.pct_used : Math.max(m, s.pct_used)) : m), null),
  'thermal': (f) => (f.thermal === 'critical' ? 3 : f.thermal === 'serious' ? 2 : f.thermal === 'fair' ? 1 : 0),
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
// 容量拆成 数值 + 单位（卡片大数字用）
const rateless = (gb: number): { v: string; u: string } =>
  gb >= 1000 ? { v: (gb / 1000).toFixed(2), u: 'TB' } : { v: gb.toFixed(0), u: 'GB' }



// 默认卡序（R2.1 功能 #2：config.card_order 覆盖，hidden_cards 隐藏）。
// 'disk' 是占位 token：渲染时展开为逐盘卡（disk-<bsd>，内置+外置全显示，每盘一卡含全部信息）。
// 用户反馈 2026-12-29：删 ANE 卡（功率并在功耗卡主行）；GPU 升大卡；风扇紧跟功耗；
// 电池/风扇条件显示（无电池/无风扇机型不占位）。
const DEFAULT_ORDER = ['cpu', 'mem', 'gpu', 'power', 'temp', 'fan', 'disk', 'net', 'battery', 'proc']
// 卡片大小档位（用户反馈 2026-12-29）：0=小(1列) 1=大(2列) 2=特大(2列×2倍高)；
// 默认 cpu/mem/gpu=大，其余=小；config.card_sizes 可覆盖（右下角拖拽调整）。
const SIZE_CLASSES = ['size-small', 'size-big', 'size-tall']
const DEFAULT_SIZES: Record<string, number> = { cpu: 1, mem: 1, gpu: 1 }

// ---- 组件 ----

type Reading = { label: string; value: number | null; color?: string }

function PowerTemp({ watts, temp }: { watts: number | null; temp: number | null }) {
  if (watts == null && temp == null) return null
  return (
    <span className="inline-stats">
      {watts != null && <span>{watts.toFixed(1)} <span>W</span></span>}
      {watts != null && temp != null && <span className="stats-dot"> · </span>}
      {temp != null && <span>{temp.toFixed(0)} <span>°C</span></span>}
    </span>
  )
}

function Readings({ items, unit, decimals = 1 }: { items: Reading[]; unit?: string; decimals?: number }) {
  return (
    <span className={`readings${items.length > 2 ? ' compact' : ''}`}>
      {items.map(({ label, value, color }) => (
        <span className="reading" key={label}>
          {/* 标签 + 数值横排；读数之间只留间距，不放分隔点（用户反馈 2026-12-29） */}
          <span className="reading-label">
            {color && <span className="reading-dot" style={{ background: color }} />}
            {label}
          </span>
          <span className="reading-number">
            {value == null ? '—' : compact(value, decimals)}
            {value != null && unit && <span className="reading-unit">{unit}</span>}
          </span>
        </span>
      ))}
    </span>
  )
}

/** 三位数起不再带小数：单位跟在数值后面，窄卡要给它留位置（100.5°C → 101°C，111.3 → 111） */
function compact(value: number, decimals = 1) {
  return value.toFixed(Math.abs(value) >= 99.95 ? 0 : decimals)
}

function peak(values: (number | null | undefined)[]) {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v))
  return valid.length ? Math.max(...valid) : null
}

export function Monitor() {
  const { frame, snapshot, timeMode, config, setExpanded, setConfig } = useStore()
  const range = currentRange(timeMode)

  // 补17：CPU 卡三模式（total/type/core）；逐核序列名 cpu.core.<i>（ring + 历史 blob 两路已支持）
  const cpuMode = config?.cpu_display_mode ?? 'total'
  const livePerCore = frame && Date.now() - frame.ts_ms <= 3000 ? frame.cpu.per_core ?? [] : []
  const curPerCore = snapshot?.cpu.per_core ?? []
  const coreN = Math.max(livePerCore.length, curPerCore.length)
  // 核心分组来自服务端 device.core_types（P/E、S/P…按机器实际类型），不写死 P/E
  const groupKey = JSON.stringify(snapshot?.device.core_types ?? snapshot?.device.cores ?? null)
  const groups = useMemo(() => coreGroups(snapshot?.device, coreN), [groupKey, coreN]) // eslint-disable-line react-hooks/exhaustive-deps
  const groupsByLevel = useMemo(() => byLevel(groups), [groups])
  // 逐盘序列按盘名取（disk.<bsd>.read_mbs），盘数不限
  const diskNames = (snapshot?.disk.devices ?? []).map((d) => d.name)
  const diskKey = diskNames.join(',')
  const fanKey = snapshot?.fans.map(fan => fan.name).join(',') ?? ''
  const fanLines = useMemo(() => fanSeries(snapshot?.fans ?? []), [fanKey])
  const series = useMemo(() => [...new Set([...Object.keys(FRAME_SERIES), ...fanLines.map(line => line.name)])], [fanLines])

  // 历史模式：拉全部卡片序列（CPU 非 total 模式加逐核序列）
  const [hist, setHist] = useState<Record<string, [number, number][]> | null>(null)
  useEffect(() => {
    let cancelled = false
    setHist(null)
    const load = () => {
      const names = [...series]
      if (cpuMode !== 'total') for (let i = 0; i < coreN; i++) names.push(`cpu.core.${i}`)
      for (const n of diskKey ? diskKey.split(',') : []) names.push(`disk.${n}.read_mbs`, `disk.${n}.write_mbs`)
      const { from, to } = currentRange(timeMode)
      api.history(names, from, to)
        .then((r) => { if (!cancelled) setHist(r.series) })
        .catch(() => { /* 下轮重试 */ })
    }
    load()
    const iv = timeMode.kind === 'preset' ? setInterval(load, 3000) : undefined
    return () => { cancelled = true; clearInterval(iv) }
  }, [timeMode, cpuMode, coreN, diskKey, series])

  const points = useMemo(() => {
    const out: Record<string, SparkPoint[]> = {}
    for (const name of series) out[name] = histToPoints(hist?.[name])
    return out
  }, [hist, series])

  const diskPoints = useMemo(() => {
    const out: Record<string, { r: SparkPoint[]; w: SparkPoint[] }> = {}
    for (const n of diskKey ? diskKey.split(',') : []) {
      out[n] = { r: histToPoints(hist?.[`disk.${n}.read_mbs`]), w: histToPoints(hist?.[`disk.${n}.write_mbs`]) }
    }
    return out
  }, [hist, diskKey])

  // 补17：CPU 多序列（type = 各核心类型均值；core = 逐核）。Y 轴固定 0–100%（yDomain）。
  // per_core 的排列 = groups 的顺序（服务端 core_types）；值 0..1 → ×100。
  const avgPct = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length) * 100 : 0)
  const coreColor = (i: number) => coreColorOf(groups, i)
  // 补18 四模式：total 单图；type 每种核心类型一张均值图；core-type 每种类型一张逐核重合图；
  // core-all 每核一张细图。'core' 为旧值，按 core-all 处理。
  const mode = cpuMode === 'core' ? 'core-all' : cpuMode
  const { cpuCharts } = useMemo(() => {
    if (mode === 'total' || coreN === 0) return { cpuCharts: undefined as undefined }

    const perCorePts: SparkPoint[][] = []
    for (let i = 0; i < coreN; i++) {
      perCorePts.push((hist?.[`cpu.core.${i}`] ?? []).filter(([, v]) => v != null && isFinite(v)).map(([t, v]) => ({ t, v: v * 100 })))
    }
    if (mode === 'type') {
      // 类型均值
      const typePts = (g: CoreGroup): SparkPoint[] => {
        const byTs = new Map<number, number[]>()
        for (const i of g.indices) {
          for (const p of perCorePts[i] ?? []) {
            let row = byTs.get(p.t)
            if (!row) { row = []; byTs.set(p.t, row) }
            row.push(p.v)
          }
        }
        return [...byTs.keys()].sort((a, b) => a - b).map((t) => {
          const r = byTs.get(t)!
          return { t, v: r.reduce((a, b) => a + b, 0) / r.length }
        })
      }
      return {
        cpuCharts: groupsByLevel.map((g) => {
          const color = coreStyle(g.label).color
          return { label: `${g.label} ×${g.count}`, color, series: [{ points: typePts(g), color }] }
        }),
      }
    }
    if (mode === 'core-type') {
      return {
        cpuCharts: groupsByLevel.map((g) => ({
          label: `${g.label} ×${g.count}`,
          color: coreStyle(g.label).color,
          series: g.indices.filter((ci) => ci < perCorePts.length).map((ci, i) => ({ points: perCorePts[ci], color: coreColor(ci), label: `${g.label}${i}` })),
        })),
      }
    }
    // core-all（补18b）：每核一张细图，上下排不重叠，各自 0–100%
    return {
      cpuCharts: perCorePts.map((pts, i) => ({
        label: coreLabel(groups, i),
        color: coreColor(i),
        series: [{ points: pts, color: coreColor(i) }],
      })),
    }
  }, [mode, hist, coreN, groups]) // eslint-disable-line react-hooks/exhaustive-deps

  const cur = snapshot
  const latest = (name: string): number | null => {
    if (!frame || Date.now() - frame.ts_ms > 3000) return null
    if (FRAME_SERIES[name]) return FRAME_SERIES[name](frame)
    const fan = fanIndexOf(name)
    if (fan != null) return frame.fans.find((f) => f.name === `Fan ${fan}`)?.rpm ?? null
    return null
  }

  const lv = <T,>(frameVal: T | null | undefined, curVal: T | null | undefined, dflt: T): T =>
    frameVal ?? curVal ?? dflt

  const cpuUtil = lv(latest('cpu.util'), cur?.cpu.util, 0)
  const cpuTemp = lv(latest('cpu.temp_c'), cur?.cpu.temp_c, null)
  const pkgW = lv(latest('cpu.package_w'), cur?.cpu.package_w, null)
  // 各核心类型当前利用率：直接由逐核数据按分组求均值
  const nowPerCore = livePerCore.length ? livePerCore : curPerCore
  const typeUtil = groupsByLevel.map((g) => ({ label: g.label, pct: avgPct(pick(g, nowPerCore)) }))
  // 频率序列按 perflevel：freq_p_mhz = level 0，freq_e_mhz = level 1（名字是历史遗留）
  const lvlLabel = (lvl: number) => groups.find((g) => g.level === lvl)?.label
  const load1 = lv(latest('cpu.load1'), cur?.cpu.load?.[0], null)
  const freqP = lv(latest('cpu.freq_p_mhz'), cur?.cpu.freq_p_mhz, null)
  const freqE = lv(latest('cpu.freq_e_mhz'), cur?.cpu.freq_e_mhz, null)
  // 第三级：只有三级机型（M6 的 E 核）有值
  const freqL2 = lv(latest('cpu.freq_l2_mhz'), cur?.cpu.freq_l2_mhz, null)
  // 频率卡的线：本机有几级核心就几条，名字和颜色跟 CPU 卡的核心类型一致
  const freqLines = ([[0, 'cpu.freq_p_mhz', freqP], [1, 'cpu.freq_e_mhz', freqE], [2, 'cpu.freq_l2_mhz', freqL2]] as const)
    .flatMap(([level, series, now]) => {
      const label = lvlLabel(level) ?? (level === 0 ? 'P' : null)
      return label == null || (level > 0 && now == null) ? [] : [{ label, series, now, color: coreStyle(label).color }]
    })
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
  const ssds = cur?.ssds ?? []
  const THERMAL_LABEL: Record<string, string> = { nominal: tr('Normal', '正常'), fair: tr('Elevated', '偏高'), serious: tr('Serious', '严重'), critical: tr('Critical', '危急') }
  const thermal = cur?.thermal ?? 'nominal'
  const processes = cur?.processes ?? []
  const topProc = processes[0] ?? null
  const wifi = cur?.wifi ?? null
  const tcp = cur?.tcp_established ?? 0

  const boardW = lv(latest('power.board_w'), cur?.cpu.board_w, null)
  const useSoc = boardW == null && (pkgW != null || gpuPower != null)
  const powerLabel = useSoc ? 'SoC' : tr('System', '整机')
  const powerW = useSoc ? (pkgW ?? 0) + (gpuPower ?? 0) + (anePower ?? 0) : boardW
  const airflow = (cur?.temps ?? []).filter(t => t.group === 'airflow')
  const airGroups = [
    { label: tr('Front', '前风道'), left: 'SMC TaFL', right: 'SMC TaFR' },
    { label: tr('Rear', '后风道'), left: 'SMC TaRL', right: 'SMC TaRR' },
  ]
  const airDetails: string[] = []
  const airSummary = airGroups.flatMap(({ label, left, right }) => {
    const l = airflow.find(t => t.name === left)?.temp_c
    const r = airflow.find(t => t.name === right)?.temp_c
    if (l != null) airDetails.push(`${tr(label + ' left', '左' + label[0])} ${l.toFixed(1)}°C`)
    if (r != null) airDetails.push(`${tr(label + ' right', '右' + label[0])} ${r.toFixed(1)}°C`)
    if (l == null && r == null) return []
    const value = l != null && r != null ? (l + r) / 2 : l ?? r!
    return [{ label, value }]
  })
  // 别的机型（Mac mini、MacBook Pro……）的风道传感器不叫这四个名字：详情里按原名列出，
  // 卡片上合成一个“风道”均值
  const namedAir = new Set(airGroups.flatMap(g => [g.left, g.right]))
  const otherAir = airflow.filter(t => !namedAir.has(t.name))
  if (otherAir.length > 0) {
    for (const t of otherAir) airDetails.push(`${t.name.replace(/^SMC /, '')} ${t.temp_c.toFixed(1)}°C`)
    airSummary.push({ label: tr('Air', '风道'), value: otherAir.reduce((sum, t) => sum + t.temp_c, 0) / otherAir.length })
  }
  const batteryTemp = batt?.temperature_c ?? peak((cur?.temps ?? []).filter(t => t.group === 'battery').map(t => t.temp_c))
  const cpuDetails = [
    load1 != null && `load ${load1.toFixed(1)}`,
    freqP != null && [`${lvlLabel(0) ?? 'P'} ${fmtMhz(freqP)}`,
      freqE != null && lvlLabel(1) && `${lvlLabel(1)} ${fmtMhz(freqE)}`,
      freqL2 != null && lvlLabel(2) && `${lvlLabel(2)} ${fmtMhz(freqL2)}`].filter(Boolean).join(' / '),
    procCount > 0 && `${procCount} ${tr('processes', '进程')} / ${threadCount} ${tr('threads', '线程')}`,
  ].filter(Boolean).join(' · ')

  const subStats = (name: string, fmt: (v: number) => string) => {
    const s = stats(points[name] ?? [])
    if (!s) return null
    return <span>min {fmt(s.min)} · max {fmt(s.max)} · avg {fmt(s.avg)}</span>
  }

  const open = (id: string) => setExpanded(id)

  const xDomain: [number, number] | undefined = [range.from, range.to]

  // ---- 卡片排序/隐藏（R2.1 功能 #2；用户反馈 2026-12-29：上移/下移 → 整卡拖拽）----
  // 这个界面（主界面 / 菜单栏面板 / 悬浮窗）自己的卡片清单和顺序，见 cards.ts。三个界面各存各的；
  // 设置页“卡片”里的三张列表读写的是同一份，所以主界面上拖出来的顺序和列表里的顺序是一回事。
  const hidden = new Set(config?.hidden_cards ?? [])
  // 乐观序（补12）：drop 后立刻本地换位（FLIP 动画一次到位），config 回包后清除
  const [orderOpt, setOrderOpt] = useState<string[] | null>(null)
  // 配置里的清单真的变了才清（每次重新取配置都会换一个新数组，不能按引用比）；拖动中不清
  const savedOrder = JSON.stringify([config?.card_order, config?.hidden_cards, config?.panel_order, config?.panel_hidden, config?.gauge_order, config?.gauge_hidden, config?.custom_series])
  useEffect(() => { if (!dragSrc.current) setOrderOpt(null) }, [savedOrder])
  const availableKey = availableCards(SURFACE, cur, config).map((c) => c.id).join('|')
  const arranged = useMemo(
    () => arrange(SURFACE, config, availableKey ? availableKey.split('|') : []),
    [savedOrder, availableKey], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const arrangedRef = useRef(arranged)
  arrangedRef.current = arranged
  const visible = (orderOpt
    ? [...orderOpt.filter((id) => arranged.shown.includes(id)), ...arranged.shown.filter((id) => !orderOpt.includes(id))]
    : arranged.shown)
    // 条件卡（用户反馈 2026-12-29）：电池仅当真有电池；风扇仅当真有风扇（fanless 机型服务端不合成）
    .filter((id) => (id !== 'battery' || batt != null) && (id !== 'fan' || fans.length > 0))

  // 大小档位：config 覆盖 > 内置默认 > 小
  const sizeOf = (id: string) => {
    if (IS_COMPACT) return 0 // 菜单栏面板和悬浮窗里一律小卡
    const v = config?.card_sizes?.[id]
    return v != null ? Math.min(2, Math.max(0, Math.floor(v))) : (DEFAULT_SIZES[id] ?? 0)
  }
  // CPU 卡的高度：只有“逐核心·全部”固定用双倍高（一核一行，单倍高放不下）；
  // 其余三种模式都可以是单倍高（用户反馈 2026-12-30）——单倍高时几张图横着并排，双倍高时上下排。
  const effSize = (id: string) => (id === 'cpu' && mode === 'core-all' && !IS_COMPACT ? 2 : sizeOf(id))

  const patchCards = (next: { card_sizes?: Record<string, number>; cpu_display_mode?: string } | Record<string, string[]>) => {
    api.setConfig(next).then(setConfig).catch(() => {})
  }
  const menuFor = (id: string) => {
    if (id !== 'cpu') return undefined
    // 补17/18：CPU 显示模式切换（DESIGN「CPU 卡显示模式」）
    const mode = cpuMode === 'core' ? 'core-all' : cpuMode
    return {
      items: [
        { label: tr('Total utilization', '总利用率'), active: mode === 'total', onClick: () => patchCards({ cpu_display_mode: 'total' }) },
        { label: tr('By core type', '分核心类型'), active: mode === 'type', onClick: () => patchCards({ cpu_display_mode: 'type' }) },
        { label: tr('Per core by type', '逐核心·分类型'), active: mode === 'core-type', onClick: () => patchCards({ cpu_display_mode: 'core-type' }) },
        { label: tr('All cores', '逐核心·全部'), active: mode === 'core-all', onClick: () => patchCards({ cpu_display_mode: 'core-all' }) },
      ],
    }
  }

  // 拖拽排序（用户反馈 2026-12-29；补10/补11：WKWebView 的 HTML5 DnD 整个不可靠
  // ——drop 事件根本不触发——改为指针事件自实现：mousedown 起步、移动 >6px 开拖、
  // 全局 mouseup 用 elementFromPoint 找落点卡。Chromium/WKWebView 行为一致。）
  const [dragging, setDragging] = useState<string | null>(null)
  const dragSrc = useRef<string | null>(null)
  const dragPending = useRef<{ id: string; x: number; y: number } | null>(null)
  const lastDragEnd = useRef(0)
  // 拖拽动画（2026-12-30 第二次重做，用户反馈“还是过于生硬”）：
  //   · 格子（.grid-item）留在网格里当落点，里面的卡片（.card）浮起来跟着光标——每帧朝光标靠近一截，
  //     有一点惯性；横向甩得快时顺势倾斜，停下来回正；
  //   · 光标移到别的卡片上就实时换位（乐观序 orderOpt），其余卡片用弹簧动画滑着让位，离得远的晚一点动；
  //   · 让位动画被下一次换位打断时，从卡片“此刻看上去在哪”接着走（rectsNow 每帧记录），不会跳一下；
  //   · 松手后卡片从手里的位置用同一根弹簧落进格子。
  const itemRefs = useRef(new Map<string, HTMLDivElement>())
  /** 每张卡此刻看上去的位置（含进行中的动画）。有动画或在拖的时候每帧更新，否则每次渲染更新 */
  const prevRects = useRef(new Map<string, DOMRect>())
  const drag = useRef<{
    id: string; el: HTMLDivElement; card: HTMLElement
    grabX: number; grabY: number          // 抓住卡片的哪个位置（相对卡片左上角）
    x: number; y: number                  // 光标最新位置
    fx: number; fy: number; tilt: number; at: number // 浮起的卡片此刻的位置（视口坐标）、倾角、上一帧的时间
    swapX: number; swapY: number; swapAt: number // 上一次换位时的光标位置和时间，防止来回抖
    undo: string // 上一次换位之前的顺序：光标没怎么动就别换回去
    startOrder: string; raf: number
  } | null>(null)
  /** 把浮起的卡片画在 (fx, fy)：落点格子换了位置（换位、滚动）之后要重算，卡片在屏幕上不动 */
  const renderFloat = () => {
    const d = drag.current
    if (!d) return
    const slot = d.el.getBoundingClientRect()
    d.card.style.transform = `translate(${(d.fx - slot.left).toFixed(1)}px, ${(d.fy - slot.top).toFixed(1)}px) rotate(${d.tilt.toFixed(2)}deg)`
  }
  /** 每帧：朝光标靠近一截，按横向速度定倾角 */
  const stepFloat = () => {
    const d = drag.current
    if (!d) return
    const now = performance.now()
    const dt = Math.min(64, Math.max(1, now - d.at))
    d.at = now
    const still = reducedMotion()
    const k = still ? 1 : 1 - Math.exp(-dt / 50)
    const before = d.fx
    d.fx += (d.x - d.grabX - d.fx) * k
    d.fy += (d.y - d.grabY - d.fy) * k
    const want = still ? 0 : Math.max(-6, Math.min(6, ((d.fx - before) / dt) * 7))
    d.tilt += (want - d.tilt) * (1 - Math.exp(-dt / 120))
    renderFloat()
  }

  const measureRects = () => {
    const next = new Map<string, DOMRect>()
    itemRefs.current.forEach((el, id) => { if (el) next.set(id, el.getBoundingClientRect()) })
    return next
  }
  // 有动画在跑（或正在拖 / 正在调大小）时每帧记一次各卡片看上去的位置
  const tracking = useRef({ until: 0, raf: 0 })
  const trackRects = (ms: number) => {
    const t = tracking.current
    t.until = Math.max(t.until, performance.now() + ms)
    if (t.raf) return
    const tick = () => {
      prevRects.current = measureRects()
      t.raf = performance.now() < t.until || drag.current ? requestAnimationFrame(tick) : 0
    }
    t.raf = requestAnimationFrame(tick)
  }
  useEffect(() => () => cancelAnimationFrame(tracking.current.raf), [])
  /** 调大小松手后，卡片先保持手里的尺寸，等新档位生效（下一次版面变化）再放开 */
  const heldSize = useRef<{ card: HTMLElement; timer: number } | null>(null)
  const releaseHeldSize = () => {
    const h = heldSize.current
    if (!h) return
    heldSize.current = null
    window.clearTimeout(h.timer)
    h.card.style.flex = ''
    h.card.style.width = ''
    h.card.style.height = ''
    h.card.style.transition = ''
  }
  // 进场动画只在刚打开页面时播一次。之后换位时 React 会把卡片的 DOM 节点挪位置，浏览器会把挪过的节点的
  // CSS 动画从头再播——让位的卡片会“闪一下再淡入”。播完就标记 entered，样式里据此关掉进场动画。
  // 一开始拖也立刻标记（进场还没播完就上手拖的情况）。
  const [entered, setEntered] = useState(false)
  const hasCards = snapshot != null
  useEffect(() => {
    if (!hasCards) return
    const t = window.setTimeout(() => setEntered(true), 1200)
    return () => window.clearTimeout(t)
  }, [hasCards])
  const setEnteredRef = useRef(setEntered)
  setEnteredRef.current = setEntered
  const flipKeyRef = useRef<string | null>(null)
  // 版面变了（卡片顺序、大小档位——每秒的数据刷新不算）：每张卡从“刚才看上去的位置”用弹簧滑到新位置。
  // 正在拖的那张不参与——它的格子直接到新位置，卡片由 renderFloat 留在原地。
  useLayoutEffect(() => {
    const key = visible.join('|') + '#' + visible.map((id) => effSize(id)).join('')
    const keyChanged = flipKeyRef.current !== key
    flipKeyRef.current = key
    if (!keyChanged) {
      if (!tracking.current.raf) prevRects.current = measureRects()
      return
    }
    const resized = heldSize.current != null
    releaseHeldSize()
    const dragId = drag.current?.id
    const items = [...itemRefs.current].filter(([id, el]) => el && id !== dragId)
    // 先停掉还没走完的让位动画，量出每张卡在新版面里真正的位置
    for (const [, el] of items) el.getAnimations().forEach((a) => { if (a.id === 'reflow') a.cancel() })
    const layout = measureRects()
    const from = prevRects.current
    prevRects.current = layout
    // 页面刚打开的那一会儿（配置、硬盘列表陆续到，版面还在定型）不滑：卡片直接出现在该在的位置
    if (reducedMotion() || (!entered && !resized && !dragId)) { renderFloat(); return }
    const s = reorderSpring()
    const origin = dragId ? layout.get(dragId) : undefined
    for (const [id, el] of items) {
      const prev = from.get(id)
      const now = layout.get(id)
      if (!prev || !now) continue // 新出现的卡片走进场动画
      const dx = prev.left - now.left
      const dy = prev.top - now.top
      const sx = prev.width / Math.max(1, now.width)
      const sy = prev.height / Math.max(1, now.height)
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) <= 0.01 && Math.abs(sy - 1) <= 0.01) continue
      // 离落点近的先让，远的晚一点：一圈一圈荡开
      const delay = origin ? Math.min(70, Math.hypot(now.left - origin.left, now.top - origin.top) / 14) : 0
      el.style.transformOrigin = '0 0'
      el.animate(settleFrames(s, { dx, dy, sx, sy }), { duration: s.duration, delay, fill: 'backwards', id: 'reflow' })
    }
    renderFloat()
    trackRects(s.duration + 150)
  })

  // window mousemove/mouseup 常挂（不随 dragging 状态挂/摘）：快速拖拽时 React effect
  // 可能赶不上 mouseup（补11 Chromium 回归教训）；latest visible/patchCards 走 ref。
  const visibleRef = useRef<string[]>([])
  visibleRef.current = visible
  const patchCardsRef = useRef(patchCards)
  const configRef = useRef(config)
  configRef.current = config
  patchCardsRef.current = patchCards
  const setOrderOptRef = useRef(setOrderOpt)
  setOrderOptRef.current = setOrderOpt
  const releaseHeldSizeRef = useRef(releaseHeldSize)
  releaseHeldSizeRef.current = releaseHeldSize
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
    // 光标移到另一张卡片上：把拖着的卡片挪到它的位置，其余卡片让位。
    // 让位动画期间卡片会从光标下滑过，所以两次换位之间要隔一小段时间和一小段距离，不然会来回抖。
    // 元素不算过渡动画时的位置（FLIP 用 transform 把它从旧位置滑过来，原点在左上角）
    const settledRect = (el: HTMLElement) => {
      const r = el.getBoundingClientRect()
      const t = getComputedStyle(el).transform
      if (!t || t === 'none') return r
      const m = new DOMMatrixReadOnly(t)
      return new DOMRect(r.left - m.e, r.top - m.f, r.width / (m.a || 1), r.height / (m.d || 1))
    }
    const reorderUnderPointer = () => {
      const d = drag.current
      if (!d) return
      const now = performance.now()
      const moved = Math.hypot(d.x - d.swapX, d.y - d.swapY)
      if (now - d.swapAt < 120 || moved < 14) return
      // 按每张卡“最终落在哪”来判断光标在谁上面，而不是按它滑到一半的位置——
      // 否则刚让开的卡片滑过光标时会被再次命中，两张卡来回换
      let under: string | null = null
      for (const item of Array.from(d.el.parentElement?.children ?? []) as HTMLElement[]) {
        if (item === d.el) continue
        const r = settledRect(item)
        if (d.x >= r.left && d.x <= r.right && d.y >= r.top && d.y <= r.bottom) {
          under = item.querySelector('[data-card]')?.getAttribute('data-card') ?? null
          break
        }
      }
      if (!under || under === d.id) return
      const order = visibleRef.current
      const to = order.indexOf(under)
      if (to < 0 || order.indexOf(d.id) < 0) return
      const next = order.filter((id) => id !== d.id)
      next.splice(to, 0, d.id)
      // 大小不一的卡片换位后版面会整体挪动，光标下可能又是另一张卡：没明显移动就不往回换
      if (next.join('|') === d.undo && moved < 60) return
      d.undo = order.join('|')
      d.swapAt = now; d.swapX = d.x; d.swapY = d.y
      setOrderOptRef.current(next)
    }
    // 拖到窗口上下边缘时自动滚动，够得着屏幕外的卡片
    const autoScroll = () => {
      const d = drag.current
      if (!d) return
      const main = d.el.closest<HTMLElement>('.main')
      if (main) {
        const r = main.getBoundingClientRect()
        const edge = 70
        const speed = d.y < r.top + edge ? -(r.top + edge - d.y) / 5 : d.y > r.bottom - edge ? (d.y - (r.bottom - edge)) / 5 : 0
        if (speed) {
          const before = main.scrollTop
          main.scrollTop += Math.max(-18, Math.min(18, speed))
        }
      }
      stepFloat()
      // 每帧都看一眼：光标停在目标卡片上不动（换位的冷却时间刚好没过）时，也能在冷却结束后换过去
      reorderUnderPointer()
      d.raf = requestAnimationFrame(autoScroll)
    }
    // 结束拖拽：fly = 卡片飞进落点（正常松手）；否则立刻归位（取消）
    const endDrag = (fly: boolean) => {
      const d = drag.current
      drag.current = null
      dragSrc.current = null
      dragPending.current = null
      if (!d) return null
      cancelAnimationFrame(d.raf)
      d.el.style.pointerEvents = ''
      const { el, card } = d
      const slot = el.getBoundingClientRect()
      const rest = { dx: d.fx - slot.left, dy: d.fy - slot.top, tilt: d.tilt, lift: 1.035 }
      card.style.transform = ''
      // 取消（Esc / 松手事件丢了）：顺序没动过就和正常松手一样落回格子；动过的话顺序马上会退回去，
      // 这张卡的格子也跟着走——把它“刚才看上去的位置”记成手里的位置，让版面变化的弹簧动画把它送回去
      const moved = visibleRef.current.join('|') !== d.startOrder
      if (!fly && moved) prevRects.current.set(d.id, new DOMRect(d.fx, d.fy, slot.width, slot.height))
      if ((fly || !moved) && !reducedMotion()) {
        // 落地：从手里的位置用弹簧落进格子。期间格子要压在别的卡片上面；.dragging 类马上就摘了，用内联样式顶一会儿
        const s = reorderSpring()
        el.style.position = 'relative'
        el.style.zIndex = '60'
        card.getAnimations().forEach((a) => { if (a.id === 'land') a.cancel() })
        const landing = card.animate(settleFrames(s, rest), { duration: s.duration, id: 'land' })
        landing.onfinish = landing.oncancel = () => {
          if (drag.current?.el === el) return // 又被拖起来了
          el.style.position = ''
          el.style.zIndex = ''
        }
      }
      setDragging(null)
      lastDragEnd.current = Date.now()
      return d
    }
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
        rs.tip.textContent = [tr('Small', '小'), tr('Large', '大'), tr('Extra large', '特大')][rs.tier]
        return
      }
      const d = drag.current
      if (d) {
        // 位置由每帧的 stepFloat 跟上，这里只记光标
        d.x = e.clientX; d.y = e.clientY
        reorderUnderPointer()
        return
      }
      const p = dragPending.current
      if (!p) return
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) {
        const el = itemRefs.current.get(p.id)
        const card = el?.querySelector<HTMLElement>(':scope > .card')
        if (!el || !card) return
        const r = el.getBoundingClientRect()
        dragSrc.current = p.id
        drag.current = {
          id: p.id, el, card, grabX: p.x - r.left, grabY: p.y - r.top, x: e.clientX, y: e.clientY,
          // 从卡片原来的位置出发，朝光标靠过去（不是一下子跳到光标下）
          fx: r.left, fy: r.top, tilt: 0, at: performance.now(),
          swapX: p.x, swapY: p.y, swapAt: 0, undo: '', startOrder: visibleRef.current.join('|'), raf: 0,
        }
        el.style.pointerEvents = 'none' // elementFromPoint 能看穿浮起的卡片找到下面那张
        card.getAnimations().forEach((a) => { if (a.id === 'land') a.cancel() })
        setEnteredRef.current(true)
        setDragging(p.id)
        renderFloat()
        trackRects(0)
        drag.current.raf = requestAnimationFrame(autoScroll)
      }
    }
    const up = (e: MouseEvent) => {
      // 大小调整落定：清跟手内联样式 → FLIP prev 记为松手时的跟手尺寸（动画从它出发）→ 持久化档位
      const rs = resizeState.current
      if (rs) {
        resizeState.current = null
        const liveRect = rs.card.getBoundingClientRect()
        rs.guide.remove()
        rs.tip.remove()
        lastDragEnd.current = Date.now()
        const clear = () => {
          rs.card.style.flex = ''
          rs.card.style.width = ''
          rs.card.style.height = ''
          rs.card.style.transition = ''
        }
        if (rs.tier !== (configSizesRef.current[rs.id] ?? DEFAULT_SIZES[rs.id] ?? 0)) {
          // 换档：卡片保持手里的尺寸，等新档位生效时（版面变化的那一刻）再放开，从这个尺寸弹到档位尺寸——
          // 中间不闪回旧尺寸。保存失败的话半秒后自己放开。
          releaseHeldSizeRef.current()
          heldSize.current = { card: rs.card, timer: window.setTimeout(() => releaseHeldSizeRef.current(), 600) }
          prevRects.current.set(rs.id, liveRect)
          patchCardsRef.current({ card_sizes: { ...configSizesRef.current, [rs.id]: rs.tier } })
        } else if (reducedMotion()) {
          clear()
        } else {
          // 档位没变：从手里的尺寸弹回原尺寸
          clear()
          const home = rs.card.getBoundingClientRect()
          rs.card.style.transformOrigin = '0 0'
          const s = reorderSpring()
          rs.card.animate(settleFrames(s, { dx: 0, dy: 0, sx: liveRect.width / Math.max(1, home.width), sy: liveRect.height / Math.max(1, home.height) }), { duration: s.duration, id: 'land' })
        }
        return
      }
      dragPending.current = null
      if (!drag.current) return
      drag.current.x = e.clientX; drag.current.y = e.clientY
      const d = endDrag(true)
      // 顺序在拖的过程中已经实时换好了，松手只是保存
      const order = visibleRef.current
      // 存的是完整清单：没显示的卡片留在原来的位置上（设置页的列表里它们还在），显示的按拖出来的顺序排
      if (d && order.join('|') !== d.startOrder) {
        const { all, shown } = arrangedRef.current
        patchCardsRef.current(listPatch(SURFACE, configRef.current, withShownOrder(all, shown, order), shown))
      }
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
      const d = drag.current
      if (d && !(e.target instanceof Node && d.el.contains(e.target))) {
        endDrag(false)
        setOrderOptRef.current(null) // mouseup 丢了：顺序退回拖之前
      }
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) { endDrag(false); setOrderOptRef.current(null) }
    }
    window.addEventListener('keydown', key)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('mousedown', down, true)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('mousedown', down, true)
    }
  }, [])

  const dragProps = (id: string) => IS_COMPACT ? {} : ({
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button !== 0) return
      dragPending.current = { id, x: e.clientX, y: e.clientY }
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
        valueMeta={<>
          <span className="cluster-values">
            {typeUtil.map(t => (
              <span key={t.label}><span>{t.label}<span className="cluster-word"> {tr('cluster', '集群')}</span></span> {t.pct.toFixed(0)}<span className="cluster-unit">%</span></span>
            ))}
          </span>
          <PowerTemp watts={pkgW} temp={cpuTemp} />
        </>}
        sub={<>{cpuDetails}{throttled && <span className="warn"> · {tr('Throttling', '降频中')}</span>}</>}
        points={points['cpu.util'].map((p) => ({ t: p.t, v: p.v * 100 }))} color={GREEN} formatValue={(v) => `${v.toFixed(0)}%`}
        charts={cpuCharts} chartsCompact={mode === 'core-all'} yDomain={[0, 100]}
        xDomain={xDomain} onClick={() => open('cpu')} onMenu={menuFor('cpu')} onResizeStart={resizeFor('cpu')}
      />
    ),
    mem: (
      <Card
        key="mem" id="mem" big={sizeOf('mem') >= 1} title={tr('Unified memory', '统一内存')} icon={<IconMem />}
        value={memUsed.toFixed(1)} unit={`/ ${memTotal.toFixed(0)} GB`}
        sub={
          <>
            {tr('Pressure', '压力')} <span className={pressure === 'critical' ? 'crit' : pressure === 'warn' ? 'warn' : ''}>{pressure}</span>
            {' · '}swap {swap.toFixed(1)} GB
            {cur?.mem.compressed_gb != null && <> · {tr('Compressed', '压缩')} {cur.mem.compressed_gb.toFixed(1)} GB</>}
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
        // 用户反馈 2026-12-29：内存轴 0–总内存（固定上限 → 带 20% 虚线网格）
        points={points['mem.used_gb']} color={GREEN} formatValue={fmtGb}
        yDomain={memTotal > 0 ? [0, memTotal] : undefined} yFloor={memTotal > 0 ? undefined : 0}
        danger={pressure === 'critical'}
        xDomain={xDomain} onClick={() => open('mem')} onMenu={menuFor('mem')} onResizeStart={resizeFor('mem')}
      />
    ),
    gpu: (
      <Card
        key="gpu" id="gpu" big={sizeOf('gpu') >= 1} title="GPU" icon={<IconGpu />}
        value={gpuUtil != null ? gpuUtil.toFixed(0) : null} unit="%"
        valueMeta={<PowerTemp watts={gpuPower} temp={gpuTemp} />}
        // 图表：GPU 卡主指标是用率（用户反馈 2026-12-29）→ 利用率优先；没有退到功耗，再退到温度——不留空图
        {...(points['gpu.util'].length
          ? { points: points['gpu.util'], formatValue: (v: number) => `${v.toFixed(0)}%`, yDomain: [0, 100] }
          : points['gpu.power_w'].length
            ? { points: points['gpu.power_w'], formatValue: fmtW, yFloor: 0 }
            : { points: points['gpu.temp_c'], formatValue: fmtC })}
        color={GREEN}
        xDomain={xDomain} onClick={() => open('gpu')} onMenu={menuFor('gpu')} onResizeStart={resizeFor('gpu')}
      />
    ),
    temp: (
      <Card
        key="temp" id="temp" title={tr('Temperature', '温度')} icon={<IconTemp />}
        value={<Readings unit="°C" items={[
          { label: 'CPU', value: cpuTemp, color: AMBER },
          { label: 'GPU', value: gpuTemp, color: BLUE },
        ]} />}
        valueMeta={airSummary.length > 0 && (
          <span className="airflow-values" title={`${tr('Airflow', '风道')} · ${airDetails.join(' · ')}`}>
            {airSummary.map(({ label, value }, i) => (
              <span key={label}>
                {i > 0 && <span aria-hidden="true"> · </span>}
                <span className="airflow-label">{label[0]}<span>{label.slice(1)}</span></span>{' '}
                <span className="airflow-number">{value.toFixed(1)}</span>
              </span>
            ))}
          </span>
        )}
        sub={
          <>
            {thermal !== 'nominal' && <span className={thermal === 'critical' ? 'crit' : 'warn'}>
              {tr('Thermal state', '热状态')} {THERMAL_LABEL[thermal]}{batteryTemp != null && ' · '}
            </span>}
            {batteryTemp != null && <>{tr('Battery', '电池')} {batteryTemp.toFixed(0)}°C</>}
          </>
        }
        // 用户反馈 2026-12-29：温度卡 CPU + GPU 重叠显示（同功耗卡 multi；GPU 无数据时只画 CPU）
        multi={[
          { points: points['cpu.temp_c'], color: AMBER, label: 'CPU' },
          ...(points['gpu.temp_c'].length ? [{ points: points['gpu.temp_c'], color: BLUE, label: 'GPU' }] : []),
        ]}
        color={AMBER} formatValue={fmtC}
        xDomain={xDomain} onClick={() => open('temp')} onMenu={menuFor('temp')} onResizeStart={resizeFor('temp')}
      />
    ),
    // 频率卡：各核心类型的当前频率，一类一条线。悬浮窗默认显示；主界面和面板在设置里打开。
    freq: (
      <Card
        key="freq" id="freq" title={tr('CPU frequency', 'CPU 频率')} icon={<IconCpu />}
        value={<Readings unit="GHz" decimals={2} items={freqLines.map((l) => ({ label: l.label, value: l.now == null ? null : l.now / 1000, color: l.color }))} />}
        multi={freqLines.map((l) => ({ points: points[l.series].map((p) => ({ t: p.t, v: p.v / 1000 })), color: l.color, label: l.label }))}
        color={BLUE} formatValue={(v) => `${v.toFixed(1)} GHz`} yFloor={0}
        xDomain={xDomain} onClick={() => open('cpu')}
      />
    ),
    power: (
      <Card
        key="power" id="power" title={IS_GAUGE ? tr('Power', '功耗') : `${tr('Power', '功耗')} · ${powerLabel}`} icon={<IconPower />}
        value={powerW?.toFixed(1) ?? null} unit="W"
        valueMeta={
          <span className="cluster-values power-values">
            {Object.entries({ CPU: pkgW, GPU: gpuPower, ANE: anePower }).map(([label, watts]) => (
              <span key={label}><span>{label}</span> <span>{watts != null ? compact(watts) : '—'}</span></span>
            ))}
          </span>
        }
        multi={[
          { points: points[useSoc ? 'power.total_w' : 'power.board_w'], color: GREEN, label: powerLabel },
          { points: points['cpu.package_w'], color: BLUE, label: 'CPU' },
          { points: points['gpu.power_w'], color: AMBER, label: 'GPU' },
        ]}
        color={GREEN} formatValue={fmtW}
        yFloor={0} // 功率非负；idle 0.x W 波动要看得见
        xDomain={xDomain} onClick={() => open('power')} onMenu={menuFor('power')} onResizeStart={resizeFor('power')}
      />
    ),
    // 逐盘卡由 diskCard() 动态生成（id = disk-<bsd>），不在此表内
    net: (
      <Card
        key="net" id="net" title={tr('Network', '网络')} icon={<IconNet />}
        value={rateParts(netRx).v} unit={`${rateParts(netRx).u} ↓`}
        // 悬浮窗里卡片只有一行读数（下面那行说明不显示）：上传速率跟在下载后面
        valueMeta={IS_GAUGE && <span className="cluster-values"><span>↑ {fmtRate(netTx)}</span></span>}
        sub={
          <>
            ↑ {tr('Sent', '发送')} {fmtRate(netTx)}
            {/* 用户反馈 2026-12-29：macOS 枚举 en0-en6 等 7 个接口，全列太长。
                只列有流量的（≥0.05 MB/s）且 ≥2 个时才显示；全量明细在展开视图。 */}
            {(() => {
              const active = Object.entries(cur?.net ?? {}).filter(([, i]) => i.rx_mbs + i.tx_mbs >= 0.05)
              if (active.length < 2) return null
              return (
                <> · {active.slice(0, 3).map(([k, i]) => `${k} ↓${fmtRate(i.rx_mbs)} ↑${fmtRate(i.tx_mbs)}`).join(' · ')}
                  {active.length > 3 && tr(` of ${active.length}`, ` 等 ${active.length} 个`)}</>
              )
            })()}
            {wifi && <span> · Wi-Fi{wifi.ssid ? ` ${wifi.ssid}` : ''}{wifi.rssi != null && ` ${wifi.rssi} dBm`}{wifi.channel != null && ` ch${wifi.channel}`}{wifi.tx_rate_mbps != null && ` ${wifi.tx_rate_mbps.toFixed(0)} Mbps`}</span>}
            {tcp > 0 && <span> · TCP {tcp}</span>}
          </>
        }
        points={points['net.rx_mbs']} color={BLUE} formatValue={fmtRate} yFloor={0}
        xDomain={xDomain} onClick={() => open('net')} onMenu={menuFor('net')} onResizeStart={resizeFor('net')}
      />
    ),
    battery: (
      <Card
        key="battery" id="battery" title={tr('Battery', '电池')} icon={<IconBattery />}
        value={batt?.pct != null ? (batt.pct * 100).toFixed(0) : null} unit="%"
        sub={
          batt
            ? <>
                {batt.charging ? tr('Charging', '充电中') : tr('Discharging', '放电')}
                {batt.rate_w != null && <> · {Math.abs(batt.rate_w).toFixed(1)} W</>}
                {batt.health_pct != null && <> · {tr('Health', '健康')} {batt.health_pct.toFixed(0)}%</>}
                {batt.time_min != null && batt.time_min > 0 && <> · {batt.time_min >= 60 ? `${Math.floor(batt.time_min / 60)}h${batt.time_min % 60}m` : `${batt.time_min}m`}</>}
                {batt.cycle_count != null && <> · {batt.cycle_count} {tr('cycles', '循环')}</>}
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
        key="fan" id="fan" title={fans.length > 2 ? tr('Fans · rpm', '风扇 · rpm') : tr('Fans', '风扇')} icon={<IconFan />}
        value={<Readings decimals={0} unit={fans.length <= 2 ? 'rpm' : undefined}
          items={fanLines.map((line, i) => ({ ...line, value: fans[i].rpm }))} />}
        multi={fanLines.map(line => ({ ...line, points: points[line.name] }))}
        color={GREEN} formatValue={fmtRpm}
        yFloor={0} // 用户反馈 2026-12-29：rpm 非负量，idle 停转全 0 时轴不冒负数
        xDomain={xDomain} onClick={() => open('fan')} onMenu={menuFor('fan')} onResizeStart={resizeFor('fan')}
      />
    ),
    proc: (
      <Card
        key="proc" id="proc" title={tr('Processes', '进程')} icon={<IconCpu />}
        value={procCount > 0 ? String(procCount) : null} unit={tr('', '个')}
        sub={topProc ? <span>Top: {topProc.name} {topProc.cpu_pct.toFixed(1)}% · {topProc.mem_mb.toFixed(0)} MB</span> : <span>—</span>}
        points={points['cpu.proc_count']} color={GREEN} formatValue={(v) => v.toFixed(0)} yFloor={0}
        xDomain={xDomain} onClick={() => open('proc')} onMenu={menuFor('proc')} onResizeStart={resizeFor('proc')}
      />
    ),
  }

  // 逐盘卡：大数字 = 可用空间；副行 = 健康度 · 温度 · SMART 结论 · 读写速率（有意义的放最前，
  // 副行是单行截断的）；占用条；图表 = 该盘读/写两条线（按盘名取序列，每块盘都有）。
  const fmtCap = (gb: number) => (gb >= 1000 ? `${(gb / 1000).toFixed(gb >= 10000 ? 1 : 2)} TB` : `${gb.toFixed(0)} GB`)
  const diskCard = (d: DiskDevIo) => {
    const ssd = ssds.find((s) => s.bsd === d.name) ?? null
    const size = d.size_gb ?? 0
    const free = d.free_gb ?? null
    const life = ssd?.life_pct ?? (ssd?.pct_used != null ? 100 - ssd.pct_used : null)
    // 状态着色只看盘自己报告的故障：SMART 自检失败 / critical warning / 介质错误 / 寿命耗尽
    const failing =
      ssd?.overall === 'FAILED' || (ssd?.critical_warning ?? 0) !== 0 || (ssd?.media_errors ?? 0) > 0 || (life != null && life <= 5)
    const pts = diskPoints[d.name] ?? { r: [], w: [] }
    const capParts = free != null ? rateless(free) : size > 0 ? rateless(size) : null
    // 用户反馈 2026-12-29：型号进标题行（卷名 · 型号 · 外置）；健康/温度与容量同行（valueMeta）；
    // "SMART 正常"不显示——只在失败或完全没有 SMART 数据时出现。
    // 用户反馈 2026-12-29：diskX 进标题——实际名称后方、"外置"前方；去重（meta 缺失时 display 回退 BSD 名）
    const title = [d.display_name || d.name, ssd?.model, d.name]
      .filter((x, i, a) => x && a.indexOf(x) === i)
      .join(' · ') + (d.external ? tr(' · External', ' · 外置') : '')
    return (
      <Card
        key={d.name} id={`disk-${d.name}`} title={title} icon={<IconDisk />}
        value={capParts ? capParts.v : null}
        unit={capParts ? (free != null ? `${capParts.u} ${tr('free', '可用')}${size > 0 ? ` / ${fmtCap(size)}` : ''}` : `${capParts.u} ${tr('capacity', '容量')}`) : undefined}
        valueMeta={
          (life != null || ssd?.temp_c != null) ? (
            <span className="card-value-meta">
              {' · '}
              {life != null && <span className={life <= 5 ? 'crit' : life <= 20 ? 'warn' : ''}>{tr('Health', '健康')} {life.toFixed(0)}%</span>}
              {life != null && ssd?.temp_c != null && ' · '}
              {ssd?.temp_c != null && <>{ssd.temp_c.toFixed(0)} °C</>}
            </span>
          ) : undefined
        }
        sub={
          <>
            {!ssd && <>{tr('No SMART', '无 SMART')} · </>}
            {ssd && ssd.overall === 'FAILED' && <><span className="crit">{tr('SMART failed', 'SMART 失败')}</span> · </>}
            ↓ {fmtRate(d.read_mbs)} ↑ {fmtRate(d.write_mbs)}
            {ssd?.tb_written != null && <> · {tr('Written', '已写')} {ssd.tb_written.toFixed(1)} TB</>}
            {ssd?.poh != null && <> · {tr('Power on', '通电')} {ssd.poh.toFixed(0)} h</>}
          </>
        }
        extra={free != null && size > 0 ? <UsageBar used={Math.max(0, size - free)} total={size} /> : undefined}
        multi={[
          { points: pts.r, color: BLUE, label: tr('Read', '读') },
          { points: pts.w, color: GREEN, label: tr('Write', '写') },
        ]}
        color={BLUE} formatValue={fmtRate}
        yFloor={0} // 用户反馈 2026-12-29：速率非负量，idle 全 0 时轴不冒负数
        danger={failing}
        xDomain={xDomain} onClick={() => open(`disk-${d.name}`)} onMenu={menuFor(`disk-${d.name}`)} onResizeStart={resizeFor(`disk-${d.name}`)}
      />
    )
  }

  // 菜单栏面板：所有硬盘合在一张卡里，一块盘两行（名字 + 可用 / 总量，占用条 + 读写速率 · 温度 · 健康度）。
  // 一盘一卡在面板里太占纵向空间。设置里没勾选的盘这里也不显示。
  const panelDisks = (cur?.disk.devices ?? []).filter((d) => !hidden.has(`disk-${d.name}`))
  const disksCard = panelDisks.length > 0 && (
    <div className="card small disks-card" data-card="disks">
      <div className="card-head">
        <span className="card-icon" style={{ color: BLUE }}><IconDisk /></span>
        <span className="card-title">{tr('Disks', '硬盘')}</span>
      </div>
      <div className="disk-rows">
        {panelDisks.map((d) => {
          const ssd = ssds.find((x) => x.bsd === d.name) ?? null
          const size = d.size_gb ?? 0
          const free = d.free_gb ?? null
          const life = ssd?.life_pct ?? (ssd?.pct_used != null ? 100 - ssd.pct_used : null)
          const failing =
            ssd?.overall === 'FAILED' || (ssd?.critical_warning ?? 0) !== 0 || (ssd?.media_errors ?? 0) > 0 || (life != null && life <= 5)
          return (
            <div className={`disk-row${failing ? ' danger' : ''}`} key={d.name} data-disk={d.name}>
              <div className="disk-line">
                <span className="disk-name" title={[d.display_name || d.name, ssd?.model, d.name].filter(Boolean).join(' · ')}>{d.display_name || d.name}</span>
                <span className="disk-space">
                  {free != null ? <><b>{fmtCap(free)}</b> {tr('free', '可用')}{size > 0 && ` / ${fmtCap(size)}`}</> : size > 0 ? fmtCap(size) : '—'}
                </span>
              </div>
              {free != null && size > 0 && <UsageBar used={Math.max(0, size - free)} total={size} />}
              <div className="disk-line disk-meta">
                <span>↓ {fmtRate(d.read_mbs)} ↑ {fmtRate(d.write_mbs)}</span>
                <span>
                  {ssd?.temp_c != null && <>{ssd.temp_c.toFixed(0)} °C</>}
                  {ssd?.temp_c != null && life != null && ' · '}
                  {life != null && <span className={life <= 5 ? 'crit' : life <= 20 ? 'warn' : ''}>{tr('Health', '健康')} {life.toFixed(0)}%</span>}
                  {ssd && ssd.overall === 'FAILED' && <span className="crit"> · {tr('SMART failed', 'SMART 失败')}</span>}
                </span>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
  // 附加指标卡：设置页“卡片 → 附加指标卡”里选的指标，一项一张卡。名字、单位、图标都按指标来（series.ts）。
  // 没有的硬件不出卡：与风扇卡 / 电池卡同一条规则（以前选过 fan.rpm 的配置换到无风扇机型上也不显示）
  const zh = isZh()
  const customCards: Record<string, ReactNode> = {}
  for (const name of config?.custom_series ?? []) {
    const info = seriesInfo(name)
    if (!info || !seriesAvailable(name, cur)) continue
    const scale = info.scale ?? 1
    const pts = points[name] ?? []
    const shown = seriesValue(info, latest(name) ?? hist?.[name]?.at(-1)?.[1], zh)
    const Icon = GROUP_ICONS[info.group]
    customCards[`custom-${name}`] = (
      <Card
        key={`custom-${name}`} id={`custom-${name}`} title={seriesLabel(info, cur?.device, zh)} icon={<Icon />}
        value={shown.value} unit={shown.unit}
        points={scale === 1 ? pts : pts.map((p) => ({ t: p.t, v: p.v * scale }))} color={GROUP_COLORS[info.group]}
        formatValue={(v) => {
          const f = seriesValue({ ...info, scale: 1 }, v, zh)
          return f.value == null ? '—' : f.unit ? `${f.value}${f.unit === '%' || f.unit === '°C' ? '' : ' '}${f.unit}` : f.value
        }}
        yDomain={info.domain ?? (info.states ? [0, info.states.length - 1] : undefined)}
        yFloor={info.domain || info.states ? undefined : 0}
        xDomain={xDomain}
      />
    )
  }

  return (
    <div>
      {/* 统一 4 列网格：大卡跨 2 列 → 第二行 GPU + 功耗 + 温度；整卡拖拽排序 */}
      <div className={`grid${entered ? ' entered' : ''}`}>
        {visible.map((id) => {
          let node: ReactNode = null
          if (id === 'disks') {
            node = disksCard || null
          } else if (id.startsWith('disk-')) {
            // 按盘名找，不按序号（插拔后序号会变）
            const d = cur?.disk.devices?.find((x) => `disk-${x.name}` === id)
            node = d ? diskCard(d) : null
          } else if (id.startsWith('custom-')) {
            node = customCards[id] ?? null
          } else {
            node = CARDS[id] ?? null
          }
          if (!node) return null
          return (
            <div
              key={id}
              ref={(el) => { if (el) itemRefs.current.set(id, el); else itemRefs.current.delete(id) }}
              className={`grid-item ${SIZE_CLASSES[effSize(id)]}${dragging === id ? ' dragging' : ''}${id === 'disks' ? ' auto-height' : ''}`}
              {...dragProps(id)}
            >
              {node}
            </div>
          )
        })}
      </div>

      {/* 补19：常驻逐核热力行移除（用户：底部莫名长条方块）——逐核利用率已由 CPU 卡 core 模式承担 */}
    </div>
  )
}
