import { coreCount, tr } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fanSeries } from '../fans'
import { api } from '../api'
import { fanIndexOf, seriesAvailable, seriesInfo, seriesLabel, seriesValue, type SeriesGroup } from '../series'
import { reducedMotion, reorderSpring, settleFrames } from '../motion'
import { IS_COMPACT, IS_GAUGE } from '../panel'
import { CAN_EDIT } from '../appKey'
import { arrange, availableCards, listPatch, SURFACE, withShownOrder } from '../cards'
import { currentRange, useStore } from '../store'
import { everyWhileVisible } from '../visible'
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

function netSum(f: Frame, key: 'rx_mbs' | 'tx_mbs'): number {
  let s = 0
  for (const k in f.net) s += f.net[k][key]
  return s
}

const FRAME_SERIES: Record<string, (f: Frame) => number | null> = {
  'cpu.util': (f) => f.cpu.util,
  'cpu.temp_c': (f) => f.cpu.temp_c,
  'cpu.package_w': (f) => f.cpu.package_w,
  // The SoC total: cpu + gpu + ane, which powermetrics calls "Combined Power"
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
  // The id keeps its historical name so saved configs stay valid; the value is the memory the app
  // is responsible for (its own process plus its WebKit helpers), not the resident set.
  'self.rss_mb': (f) => f.selfmon ? (f.selfmon.footprint_mb ?? f.selfmon.rss_mb) + (f.selfmon.webkit_mb ?? 0) : null,
  'fan.rpm': (f) => f.fans.find(fan => fan.name === 'Fan 0')?.rpm ?? null,
  'ssd.temp_c': (f) => (f.ssds ?? []).reduce((m: number | null, s) => (s.temp_c != null ? (m == null ? s.temp_c : Math.max(m, s.temp_c)) : m), null),
  'ssd.pct_used': (f) => (f.ssds ?? []).reduce((m: number | null, s) => (s.pct_used != null ? (m == null ? s.pct_used : Math.max(m, s.pct_used)) : m), null),
  'thermal': (f) => (f.thermal === 'critical' ? 3 : f.thermal === 'serious' ? 2 : f.thermal === 'fair' ? 1 : 0),
}

type History = Record<string, [number, number][]>

function sampleValue(frame: Frame, name: string): number | null {
  if (FRAME_SERIES[name]) return FRAME_SERIES[name](frame)
  if (name.startsWith('cpu.core.')) return frame.cpu.per_core?.[Number(name.slice(9))] ?? null
  const disk = /^disk\.(disk\d+)\.(read_mbs|write_mbs)$/.exec(name)
  if (disk) {
    const device = frame.disk.devices?.find(d => d.name === disk[1])
    return (disk[2] === 'read_mbs' ? device?.read_mbs : device?.write_mbs) ?? null
  }
  const fan = fanIndexOf(name)
  return fan == null ? null : frame.fans.find(f => f.name === `Fan ${fan}`)?.rpm ?? null
}

function appendSample(rows: History, frame: Frame, seconds: number): History {
  const t = Math.floor(frame.ts_ms / 1000)
  const next: History = {}
  for (const [name, values] of Object.entries(rows)) {
    let first = 0
    while (first < values.length && values[first][0] < t - seconds) first++
    if (values.length && values[values.length - 1][0] >= t) {
      next[name] = first ? values.slice(first) : values
    } else {
      const points = values.slice(first)
      points.push([t, sampleValue(frame, name) ?? NaN])
      next[name] = points
    }
  }
  return next
}

function histToPoints(rows: [number, number][] | undefined): SparkPoint[] {
  if (!rows) return []
  // isFinite(null) === true, so null must be excluded explicitly (fan.rpm without fans, power before it is enabled)
  const result: SparkPoint[] = []
  for (const [t, v] of rows) if (Number.isFinite(v)) result.push({ t, v })
  return result
}

const fmtGb = (v: number) => `${v.toFixed(1)} GB`
const fmtW = (v: number) => `${v.toFixed(1)} W`
const fmtC = (v: number) => `${v.toFixed(1)} °C`
const fmtMhz = (v: number) => `${(v / 1000).toFixed(2)} GHz`
// v is in MB/s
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
// A capacity in GB as value + unit, for the card's large number
const rateless = (gb: number): { v: string; u: string } =>
  gb >= 1000 ? { v: (gb / 1000).toFixed(2), u: 'TB' } : { v: gb.toFixed(0), u: 'GB' }



// Card size steps: 0 = small (1 column), 1 = large (2 columns), 2 = extra large (2 columns, double height).
// config.card_sizes overrides the defaults; the grip in the bottom-right corner changes it.
const SIZE_CLASSES = ['size-small', 'size-big', 'size-tall']
const DEFAULT_SIZES: Record<string, number> = { cpu: 1, mem: 1, gpu: 1 }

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

/** No decimals from three digits up: the unit follows the number, and a narrow card needs the room (100.5°C → 101°C). */
function compact(value: number, decimals = 1) {
  return value.toFixed(Math.abs(value) >= 99.95 ? 0 : decimals)
}

function peak(values: (number | null | undefined)[]) {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v))
  return valid.length ? Math.max(...valid) : null
}

function hardwareTitle(label: string, ...parts: (string | undefined)[]) {
  return IS_GAUGE ? label : [label, ...parts].filter(Boolean).join(' · ')
}

export function Monitor() {
  const snapshot = useStore(s => s.snapshot)
  const timeMode = useStore(s => s.timeMode)
  const config = useStore(s => s.config)
  const { setExpanded, setConfig } = useStore.getState()
  const range = currentRange(timeMode)
  const sampleS = config?.sample_interval_s || 1

  const cpuMode = config?.cpu_display_mode ?? 'total'
  const nowPerCore = snapshot?.cpu.per_core ?? []
  const coreN = nowPerCore.length
  const groupKey = JSON.stringify(snapshot?.device.core_types ?? snapshot?.device.cores ?? null)
  const groups = useMemo(() => coreGroups(snapshot?.device, coreN), [groupKey, coreN]) // eslint-disable-line react-hooks/exhaustive-deps
  const groupsByLevel = useMemo(() => byLevel(groups), [groups])
  const diskNames = (snapshot?.disk.devices ?? []).map((d) => d.name)
  const diskKey = diskNames.join(',')
  const fanKey = snapshot?.fans.map(fan => fan.name).join(',') ?? ''
  const fanLines = useMemo(() => fanSeries(snapshot?.fans ?? []), [fanKey])
  // Numeric labels use the current snapshot. History is fetched for every reading FRAME_SERIES can
  // produce, so a metric added there reaches the charts without a second list to keep in step; the
  // per-core, per-disk and per-fan names are appended below. The extras come from settings.
  const extraSeries = (config?.custom_series ?? []).join(',')
  const series = useMemo(() => [...new Set([
    ...Object.keys(FRAME_SERIES),
    ...fanLines.map(line => line.name), ...(extraSeries ? extraSeries.split(',') : []),
  ])], [fanLines, extraSeries])

  const [hist, setHist] = useState<History | null>(null)
  useEffect(() => {
    let cancelled = false
    let loading = false
    setHist(null)
    const names = [...series]
    if (cpuMode !== 'total') for (let i = 0; i < coreN; i++) names.push(`cpu.core.${i}`)
    for (const n of diskKey ? diskKey.split(',') : []) names.push(`disk.${n}.read_mbs`, `disk.${n}.write_mbs`)
    // Only raw (one-second bucket) ranges can append frames directly. Longer
    // ranges stay on the server's downsampling path and custom ranges stay fixed.
    const live = timeMode.kind === 'preset' && timeMode.seconds <= 600
    const load = async () => {
      if (loading || (document.hidden && timeMode.kind === 'preset')) return
      loading = true
      const { from, to } = currentRange(timeMode)
      try {
        const { series: rows } = await api.history(names, from, to)
        if (!cancelled) {
          const latest = useStore.getState().snapshot
          setHist(live && latest ? appendSample(rows, latest, timeMode.seconds) : rows)
        }
      } catch { /* retried on the next round */ }
      finally { loading = false }
    }
    void load()
    // Reconcile missed samples after reconnect, on return to the window and
    // periodically. Normal dashboard updates do not re-fetch five minutes of data.
    const stop = timeMode.kind === 'preset' ? everyWhileVisible(load, live ? 60000 : Math.max(3, sampleS) * 1000) : undefined
    const unsubscribe = live ? useStore.subscribe((state, prev) => {
      const snap = state.snapshot
      if (!snap || snap === prev.snapshot || document.hidden) return
      if (prev.snapshot && snap.ts_ms - prev.snapshot.ts_ms > sampleS * 1000 + 1500) void load()
      setHist(old => old && appendSample(old, snap, timeMode.seconds))
    }) : undefined
    return () => { cancelled = true; stop?.(); unsubscribe?.() }
  }, [timeMode, cpuMode, coreN, diskKey, series, sampleS])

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

  // per_core is in the order of groups (the server's core_types). Its values are 0..1; the charts show them ×100.
  const avgPct = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length) * 100 : 0)
  const coreColor = (i: number) => coreColorOf(groups, i)
  // CPU display modes: total = one chart; type = one chart of the average per core type;
  // core-type = one chart per core type with its cores overlaid; core-all = one thin chart per core.
  // 'core' is the old name of core-all.
  const mode = cpuMode === 'core' ? 'core-all' : cpuMode
  const { cpuCharts } = useMemo(() => {
    if (mode === 'total' || coreN === 0) return { cpuCharts: undefined as undefined }

    const perCorePts: SparkPoint[][] = []
    for (let i = 0; i < coreN; i++) {
      perCorePts.push((hist?.[`cpu.core.${i}`] ?? []).filter(([, v]) => v != null && isFinite(v)).map(([t, v]) => ({ t, v: v * 100 })))
    }
    if (mode === 'type') {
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
    return {
      cpuCharts: perCorePts.map((pts, i) => ({
        label: coreLabel(groups, i),
        color: coreColor(i),
        series: [{ points: pts, color: coreColor(i) }],
      })),
    }
  }, [mode, hist, coreN, groups]) // eslint-disable-line react-hooks/exhaustive-deps

  const cur = snapshot
  const latest = (name: string) => cur ? sampleValue(cur, name) : null
  const cpuUtil = latest('cpu.util') ?? 0
  const cpuTemp = latest('cpu.temp_c')
  const pkgW = latest('cpu.package_w')
  const typeUtil = groupsByLevel.map((g) => ({ label: g.label, pct: avgPct(pick(g, nowPerCore)) }))
  // The frequency series follow perflevel, not the letters in their names: freq_p_mhz = level 0, freq_e_mhz = level 1
  const lvlLabel = (lvl: number) => groups.find((g) => g.level === lvl)?.label
  const load1 = latest('cpu.load1')
  const freqP = latest('cpu.freq_p_mhz')
  const freqE = latest('cpu.freq_e_mhz')
  // Third level: only chips with three levels have a value (the E cores of an M6)
  const freqL2 = latest('cpu.freq_l2_mhz')
  // Lines of the frequency card: one per core level this Mac has, named and colored like the core types on the CPU card
  const freqLines = ([[0, 'cpu.freq_p_mhz', freqP], [1, 'cpu.freq_e_mhz', freqE], [2, 'cpu.freq_l2_mhz', freqL2]] as const)
    .flatMap(([level, series, now]) => {
      const label = lvlLabel(level) ?? (level === 0 ? 'P' : null)
      return label == null || (level > 0 && now == null) ? [] : [{ label, series, now, color: coreStyle(label).color }]
    })
  const throttled = cur?.cpu.throttled ?? false
  const procCount = cur?.cpu.proc_count ?? 0
  const threadCount = cur?.cpu.thread_count ?? 0
  const memUsed = latest('mem.used_gb') ?? 0
  const memTotal = cur?.mem.total_gb ?? 0
  const pressure = cur?.mem.pressure ?? 'normal'
  const swap = latest('mem.swap_gb') ?? 0
  const gpuUtil = latest('gpu.util')
  const gpuPower = latest('gpu.power_w')
  const gpuTemp = latest('gpu.temp_c')
  const anePower = latest('ane.power_w')
  const netRx = latest('net.rx_mbs') ?? 0
  const netTx = latest('net.tx_mbs') ?? 0
  const batt = cur?.battery ?? null
  const fans = cur?.fans ?? []
  const ssds = cur?.ssds ?? []
  const THERMAL_LABEL: Record<string, string> = { nominal: tr('Normal', '正常'), fair: tr('Elevated', '偏高'), serious: tr('Serious', '严重'), critical: tr('Critical', '危急') }
  const thermal = cur?.thermal ?? 'nominal'
  const processes = cur?.processes ?? []
  const topProc = processes[0] ?? null
  const wifi = cur?.wifi ?? null
  const tcp = cur?.tcp_established ?? 0

  const boardW = latest('power.board_w')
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
    if (l != null) airDetails.push(`${tr('{0} left', '左{1}', label, label[0])} ${l.toFixed(1)}°C`)
    if (r != null) airDetails.push(`${tr('{0} right', '右{1}', label, label[0])} ${r.toFixed(1)}°C`)
    if (l == null && r == null) return []
    const value = l != null && r != null ? (l + r) / 2 : l ?? r!
    return [{ label, value }]
  })
  // Other models (Mac mini, MacBook Pro…) name their airflow sensors differently: the details list
  // them under their own names, and the card shows one "Air" average
  const namedAir = new Set(airGroups.flatMap(g => [g.left, g.right]))
  const otherAir = airflow.filter(t => !namedAir.has(t.name))
  if (otherAir.length > 0) {
    for (const t of otherAir) airDetails.push(`${t.name.replace(/^SMC /, '')} ${t.temp_c.toFixed(1)}°C`)
    airSummary.push({ label: tr('Air', '风道'), value: otherAir.reduce((sum, t) => sum + t.temp_c, 0) / otherAir.length })
  }
  const batteryTemp = batt?.temperature_c ?? peak((cur?.temps ?? []).filter(t => t.group === 'battery').map(t => t.temp_c))
  const cpuDetails = [
    freqP != null && [`${lvlLabel(0) ?? 'P'} ${fmtMhz(freqP)}`,
      freqE != null && lvlLabel(1) && `${lvlLabel(1)} ${fmtMhz(freqE)}`,
      freqL2 != null && lvlLabel(2) && `${lvlLabel(2)} ${fmtMhz(freqL2)}`].filter(Boolean).join(' / '),
    procCount > 0 && `${procCount} ${tr('processes', '进程')} / ${threadCount} ${tr('threads', '线程')}`,
  ].filter(Boolean).join(' · ')

  const open = (id: string) => setExpanded(id)

  const xDomain: [number, number] | undefined = [range.from, range.to]

  // This surface's own card list and order (see cards.ts). The lists in Settings → Cards read and
  // write the same config, so an order dragged here and the order shown there are the same thing.
  const hidden = new Set(config?.hidden_cards ?? [])
  // Optimistic order: applied locally at once, so the reflow animation runs only once, and cleared
  // when the saved config comes back
  const [orderOpt, setOrderOpt] = useState<string[] | null>(null)
  // Clear it only when the lists in the config really change (every fetch makes new arrays, so
  // comparing references will not do), and never during a drag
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
    .filter((id) => (id !== 'battery' || batt != null) && (id !== 'fan' || fans.length > 0))

  const sizeOf = (id: string) => {
    if (IS_COMPACT) return 0
    const v = config?.card_sizes?.[id]
    return v != null ? Math.min(2, Math.max(0, Math.floor(v))) : (DEFAULT_SIZES[id] ?? 0)
  }
  // Only "All cores" forces the CPU card to double height: one row per core does not fit in less.
  // In the other modes a single-height card puts its charts side by side and a double-height card stacks them.
  const effSize = (id: string) => (id === 'cpu' && mode === 'core-all' && !IS_COMPACT ? 2 : sizeOf(id))

  const patchCards = (next: { card_sizes?: Record<string, number>; cpu_display_mode?: string } | Record<string, string[]>) => {
    api.setConfig(next).then(setConfig).catch(() => {})
  }
  const menuFor = (id: string) => {
    if (id !== 'cpu') return undefined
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

  // Drag to reorder is built on mouse events, not HTML5 drag and drop: in WKWebView the drop event
  // never fires. A mousedown arms the drag, a move of more than 6 px starts it, and a mouseup on
  // window ends it. Chromium and WKWebView then behave the same.
  const [dragging, setDragging] = useState<string | null>(null)
  const dragSrc = useRef<string | null>(null)
  const dragPending = useRef<{ id: string; x: number; y: number } | null>(null)
  const lastDragEnd = useRef(0)
  // Drag animation:
  //   · The slot (.grid-item) stays in the grid as the drop target. The card (.card) inside it floats
  //     and eases toward the pointer on every frame, tilting with its horizontal speed.
  //   · When the pointer moves over another card the order changes at once (orderOpt) and the other
  //     cards spring aside, the far ones a little later.
  //   · A reflow that the next swap interrupts continues from where each card appears to be
  //     (prevRects, recorded on every frame), so nothing jumps.
  //   · On release the card lands in its slot on the same spring.
  const itemRefs = useRef(new Map<string, HTMLDivElement>())
  /** Where each card appears to be right now, running animations included. Updated on every frame during an animation or a drag, otherwise on every render. */
  const prevRects = useRef(new Map<string, DOMRect>())
  const drag = useRef<{
    id: string; el: HTMLDivElement; card: HTMLElement
    grabX: number; grabY: number          // grab point, relative to the card's top-left corner
    x: number; y: number                  // latest pointer position
    fx: number; fy: number; tilt: number; at: number // the floating card's position (viewport), its tilt, and the time of the last frame
    swapX: number; swapY: number; swapAt: number // pointer position and time of the last swap, to stop cards swapping back and forth
    undo: string // the order before the last swap: do not swap back while the pointer has barely moved
    startOrder: string; raf: number
  } | null>(null)
  /** Draws the floating card at (fx, fy). Run again when its slot moves (a swap, a scroll), so that the card stays where it is on screen. */
  const renderFloat = () => {
    const d = drag.current
    if (!d) return
    const slot = d.el.getBoundingClientRect()
    d.card.style.transform = `translate(${(d.fx - slot.left).toFixed(1)}px, ${(d.fy - slot.top).toFixed(1)}px) rotate(${d.tilt.toFixed(2)}deg)`
  }
  /** Per frame: ease toward the pointer and set the tilt from the horizontal speed. */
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
  // While an animation runs (or during a drag or a resize), record on every frame where each card appears to be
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
  /** After a resize is released, the card keeps its dragged size until the new size step takes effect at the next layout change. */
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
  // The entrance animation plays once, when the page opens. A later reorder makes React move card
  // DOM nodes, and the browser restarts the CSS animation of a moved node: a yielding card would
  // flash and fade in again. So `entered` is set once the animation has played (or when a drag
  // starts before that), and the CSS then turns the entrance animation off.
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
  // When the layout changes (card order or size steps, not the 1 Hz data refresh), each card springs
  // from where it appeared to be to its new place. The dragged card takes no part: its slot goes
  // straight to the new place and renderFloat keeps the card where it is.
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
    // Cancel unfinished reflow animations first, so that the measurement gives each card's real place in the new layout
    for (const [, el] of items) el.getAnimations().forEach((a) => { if (a.id === 'reflow') a.cancel() })
    const layout = measureRects()
    const from = prevRects.current
    prevRects.current = layout
    // Use the existing layout measurement. Off-screen entrances and reorders
    // would allocate backing layers just to animate cards nobody can see.
    const outside = (r: DOMRect) => r.top > innerHeight + 48 || r.bottom < -48
    if (!entered) {
      for (const [id, el] of items) {
        const rect = layout.get(id)
        if (rect && outside(rect)) el.dataset.skipEntrance = ''
      }
    }
    // Right after the page opens the layout is still settling (the config and the disk list arrive
    // one after the other): no animation, the cards appear in place
    if (reducedMotion() || (!entered && !resized && !dragId)) { renderFloat(); return }
    const s = reorderSpring()
    const origin = dragId ? layout.get(dragId) : undefined
    for (const [id, el] of items) {
      const prev = from.get(id)
      const now = layout.get(id)
      if (!prev || !now) continue // a new card plays the entrance animation
      if ((prev.top > innerHeight + 48 && now.top > innerHeight + 48) || (prev.bottom < -48 && now.bottom < -48)) continue
      const dx = prev.left - now.left
      const dy = prev.top - now.top
      const sx = prev.width / Math.max(1, now.width)
      const sy = prev.height / Math.max(1, now.height)
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) <= 0.01 && Math.abs(sy - 1) <= 0.01) continue
      // Cards near the drop slot move first and far ones a little later, like a ripple
      const delay = origin ? Math.min(70, Math.hypot(now.left - origin.left, now.top - origin.top) / 14) : 0
      el.style.transformOrigin = '0 0'
      el.animate(settleFrames(s, { dx, dy, sx, sy }), { duration: s.duration, delay, fill: 'backwards', id: 'reflow' })
    }
    renderFloat()
    trackRects(s.duration + 150)
  })

  // The window mousemove / mouseup listeners stay attached for the life of the component, not only
  // while dragging: in a fast drag a React effect can be too late for the mouseup. They read the
  // latest values through these refs.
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
  // Resize with the grip in the bottom-right corner. During the drag the card's width and height
  // follow the pointer 1:1 (inline px, clamped to the size-step bounds). On release the final size
  // picks the step, and the card animates from the dragged size to the step size.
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
    // Guide: a dashed frame with the size the card will snap to, and a label with the name of the
    // step. Both are removed when the drag ends.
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
    // The drag start is detected on window, not on the source card: in a fast drag the first move
    // after the mousedown can already be over another card.

    // The element's rect at rest, without the reflow transform that slides it from its old place
    // (transform origin: top-left)
    const settledRect = (el: HTMLElement) => {
      const r = el.getBoundingClientRect()
      const t = getComputedStyle(el).transform
      if (!t || t === 'none') return r
      const m = new DOMMatrixReadOnly(t)
      return new DOMRect(r.left - m.e, r.top - m.f, r.width / (m.a || 1), r.height / (m.d || 1))
    }
    // When the pointer is over another card, the dragged card takes its place and the others make
    // room. Yielding cards slide under the pointer, so two swaps must be some time and some
    // distance apart, or the cards swap back and forth.
    const reorderUnderPointer = () => {
      const d = drag.current
      if (!d) return
      const now = performance.now()
      const moved = Math.hypot(d.x - d.swapX, d.y - d.swapY)
      if (now - d.swapAt < 120 || moved < 14) return
      // Hit-test against where each card will come to rest, not where it is mid-slide: otherwise a
      // card that has just yielded is hit again as it slides under the pointer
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
      // With cards of different sizes a swap shifts the whole layout, and another card can end up
      // under the pointer: do not swap back unless the pointer has clearly moved
      if (next.join('|') === d.undo && moved < 60) return
      d.undo = order.join('|')
      d.swapAt = now; d.swapX = d.x; d.swapY = d.y
      setOrderOptRef.current(next)
    }
    // Auto-scroll near the top and bottom edges, so the drag can reach cards that are off screen
    const autoScroll = () => {
      const d = drag.current
      if (!d) return
      const main = d.el.closest<HTMLElement>('.main')
      if (main) {
        const r = main.getBoundingClientRect()
        const edge = 70
        const speed = d.y < r.top + edge ? -(r.top + edge - d.y) / 5 : d.y > r.bottom - edge ? (d.y - (r.bottom - edge)) / 5 : 0
        if (speed) {
          main.scrollTop += Math.max(-18, Math.min(18, speed))
        }
      }
      stepFloat()
      // Checked on every frame: when the pointer rests on the target card during the swap cooldown,
      // the swap still happens once the cooldown is over
      reorderUnderPointer()
      d.raf = requestAnimationFrame(autoScroll)
    }
    // fly = a normal release; otherwise the drag was cancelled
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
      // Cancelled (Esc, or the mouseup was lost): with the order unchanged the card lands in its slot
      // as on a normal release. Otherwise the order is about to revert and the slot with it: record
      // the floating position as where the card appeared to be, and the layout-change spring
      // carries it back.
      const moved = visibleRef.current.join('|') !== d.startOrder
      if (!fly && moved) prevRects.current.set(d.id, new DOMRect(d.fx, d.fy, slot.width, slot.height))
      if ((fly || !moved) && !reducedMotion()) {
        // Landing: spring from the floating position into the slot. Until it ends the slot must stay
        // above the other cards; the .dragging class goes away at once, so inline styles hold it there.
        const s = reorderSpring()
        el.style.position = 'relative'
        el.style.zIndex = '60'
        card.getAnimations().forEach((a) => { if (a.id === 'land') a.cancel() })
        const landing = card.animate(settleFrames(s, rest), { duration: s.duration, id: 'land' })
        landing.onfinish = landing.oncancel = () => {
          if (drag.current?.el === el) return // picked up again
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
        // Width and height follow the pointer, clamped between the smallest and the largest step
        const w = Math.min(rs.w2, Math.max(rs.w1, rs.w0 + (e.clientX - rs.startX)))
        const h = Math.min(rs.h3, Math.max(rs.h1, rs.h0 + (e.clientY - rs.startY)))
        rs.card.style.flex = 'none'
        rs.card.style.width = `${w.toFixed(0)}px`
        rs.card.style.height = `${h.toFixed(0)}px`
        rs.card.style.transition = 'none'
        const wide = w >= (rs.w1 + rs.w2) / 2
        const tallH = h >= rs.h2 + 60
        rs.tier = wide ? (tallH ? 2 : 1) : (tallH ? 2 : 0)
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
        // Only the pointer is recorded here; stepFloat moves the card on every frame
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
          // Start at the card's own position and ease toward the pointer, without a jump
          fx: r.left, fy: r.top, tilt: 0, at: performance.now(),
          swapX: p.x, swapY: p.y, swapAt: 0, undo: '', startOrder: visibleRef.current.join('|'), raf: 0,
        }
        el.style.pointerEvents = 'none' // pointer events pass through the dragged item to the cards under it
        card.getAnimations().forEach((a) => { if (a.id === 'land') a.cancel() })
        setEnteredRef.current(true)
        setDragging(p.id)
        renderFloat()
        trackRects(0)
        drag.current.raf = requestAnimationFrame(autoScroll)
      }
    }
    const up = (e: MouseEvent) => {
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
          // New step: the card keeps its dragged size until the step takes effect at the layout
          // change, then springs from that size to the step size without flashing back to the old
          // one. If the save fails, the timeout lets it go.
          releaseHeldSizeRef.current()
          heldSize.current = { card: rs.card, timer: window.setTimeout(() => releaseHeldSizeRef.current(), 600) }
          prevRects.current.set(rs.id, liveRect)
          patchCardsRef.current({ card_sizes: { ...configSizesRef.current, [rs.id]: rs.tier } })
        } else if (reducedMotion()) {
          clear()
        } else {
          // Same step: spring back from the dragged size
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
      // The order already changed live during the drag; the release only saves it
      const order = visibleRef.current
      // The full list is saved: hidden cards keep their places (the list in Settings still has them)
      // and the shown cards take the dragged order
      if (d && order.join('|') !== d.startOrder) {
        const { all, shown } = arrangedRef.current
        patchCardsRef.current(listPatch(SURFACE, configRef.current, withShownOrder(all, shown, order), shown))
      }
    }
    // A mouseup can be lost (a release outside the window or in another app), which leaves the
    // inline size, the floating card and the guide stuck. Any new mousedown clears the leftovers.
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
        setOrderOptRef.current(null) // the mouseup was lost: back to the order before the drag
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

  const dragProps = (id: string) => IS_COMPACT || !CAN_EDIT ? {} : ({
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button !== 0) return
      dragPending.current = { id, x: e.clientX, y: e.clientY }
    },
    // Swallow a click within 400 ms of the end of a drag, so the card does not expand by mistake
    onClickCapture: (e: React.MouseEvent) => {
      if (Date.now() - lastDragEnd.current < 400) { e.stopPropagation(); e.preventDefault() }
    },
  })

  const device = cur?.device
  const chip = device?.chip === 'Unknown chip' ? '' : device?.chip
  const cpuCores = device && groupsByLevel.map(g => `${g.count}${g.label}`).join(' + ')
  const memory = device?.memory_type && device.memory_speed
    ? `${device.memory_type} (${device.memory_speed})` : device?.memory_type || device?.memory_speed
  const gpuCores = device?.gpu_cores
  const gpuCount = gpuCores ? coreCount(gpuCores) : ''
  const CARDS: Record<string, ReactNode> = {
    cpu: (
      <Card
        key="cpu" id="cpu" big={sizeOf('cpu') >= 1} title={hardwareTitle('CPU', chip, cpuCores)} icon={<IconCpu />}
        value={(cpuUtil * 100).toFixed(0)} unit="%"
        valueMeta={<>
          <span className="cluster-values">
            {typeUtil.map(t => (
              <span key={t.label}><span>{t.label}</span> {t.pct.toFixed(0)}<span className="cluster-unit">%</span></span>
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
        key="mem" id="mem" big={sizeOf('mem') >= 1} icon={<IconMem />}
        title={hardwareTitle(tr('Unified memory', '统一内存'), memory)}
        value={memUsed.toFixed(1)} unit={`/ ${memTotal.toFixed(0)} GB`}
        sub={
          <>
            {tr('Pressure', '压力')} <span className={pressure === 'critical' ? 'crit' : pressure === 'warn' ? 'warn' : ''}>{pressure === 'critical' ? tr('Critical', '严重') : pressure === 'warn' ? tr('Warning', '警告') : tr('Normal', '正常')}</span>
            {' · '}{tr('Swap', '交换')} {swap.toFixed(1)} GB
            {cur?.mem.compressed_gb != null && <> · {tr('Compressed', '压缩')} {cur.mem.compressed_gb.toFixed(1)} GB</>}
            {(cur?.mem.pagein_ps ?? 0) > 0 && <> · {tr('Page-ins', '换入')} {cur!.mem.pagein_ps!.toFixed(0)}/s</>}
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
        yDomain={memTotal > 0 ? [0, memTotal] : undefined} yFloor={memTotal > 0 ? undefined : 0}
        danger={pressure === 'critical'}
        xDomain={xDomain} onClick={() => open('mem')} onMenu={menuFor('mem')} onResizeStart={resizeFor('mem')}
      />
    ),
    gpu: (
      <Card
        key="gpu" id="gpu" big={sizeOf('gpu') >= 1} title={hardwareTitle('GPU', chip, gpuCount)} icon={<IconGpu />}
        value={gpuUtil != null ? gpuUtil.toFixed(0) : null} unit="%"
        valueMeta={<PowerTemp watts={gpuPower} temp={gpuTemp} />}
        // Chart: utilization first; without it fall back to power, then to temperature, so the chart is never empty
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
        multi={[
          { points: points['cpu.temp_c'], color: AMBER, label: 'CPU' },
          ...(points['gpu.temp_c'].length ? [{ points: points['gpu.temp_c'], color: BLUE, label: 'GPU' }] : []),
        ]}
        color={AMBER} formatValue={fmtC}
        xDomain={xDomain} onClick={() => open('temp')} onMenu={menuFor('temp')} onResizeStart={resizeFor('temp')}
      />
    ),
    // Frequency card: on by default in the floating window; the dashboard and the panel turn it on in Settings
    freq: (
      <Card
        key="freq" id="freq" title={tr('CPU frequency', 'CPU 频率')} icon={<IconCpu />}
        value={<Readings unit="GHz" decimals={2} items={freqLines.map((l) => ({ label: l.label, value: l.now == null ? null : l.now / 1000, color: l.color }))} />}
        multi={freqLines.map((l) => ({ points: points[l.series].map((p) => ({ t: p.t, v: p.v / 1000 })), color: l.color, label: l.label }))}
        color={BLUE} formatValue={(v) => `${v.toFixed(1)} GHz`} yFloor={0}
        xDomain={xDomain} onClick={() => open('cpu')} onResizeStart={resizeFor('freq')}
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
        yFloor={0}
        xDomain={xDomain} onClick={() => open('power')} onMenu={menuFor('power')} onResizeStart={resizeFor('power')}
      />
    ),
    // The per-disk cards (id = disk-<bsd>) are built by diskCard(), not in this table
    net: (
      <Card
        key="net" id="net" title={tr('Network', '网络')} icon={<IconNet />}
        value={rateParts(netRx).v} unit={`${rateParts(netRx).u} ↓`}
        // In the floating window a card shows the value row only (no sub row), so the upload rate follows the download rate
        valueMeta={IS_GAUGE && <span className="cluster-values"><span>↑ {fmtRate(netTx)}</span></span>}
        sub={
          <>
            ↑ {tr('Sent', '发送')} {fmtRate(netTx)}
            {/* macOS lists many interfaces (en0–en6…). Only those with traffic (≥ 0.05 MB/s) are named,
                and only when there are at least 2; the expanded view lists them all. */}
            {(() => {
              const active = Object.entries(cur?.net ?? {}).filter(([, i]) => i.rx_mbs + i.tx_mbs >= 0.05)
              if (active.length < 2) return null
              return (
                <> · {active.slice(0, 3).map(([k, i]) => `${k} ↓${fmtRate(i.rx_mbs)} ↑${fmtRate(i.tx_mbs)}`).join(' · ')}
                  {active.length > 3 && tr(' of {0}', ' 等 {0} 个', active.length)}</>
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
        yDomain={[0, 1]}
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
        yFloor={0}
        xDomain={xDomain} onClick={() => open('fan')} onMenu={menuFor('fan')} onResizeStart={resizeFor('fan')}
      />
    ),
    proc: (
      <Card
        key="proc" id="proc" title={tr('Processes', '进程')} icon={<IconCpu />}
        value={procCount > 0 ? String(procCount) : null} unit={tr('', '个')}
        sub={topProc ? <span>{tr('Top', '最高')} · {topProc.name} {topProc.cpu_pct.toFixed(1)}% · {topProc.mem_mb.toFixed(0)} MB</span> : <span>—</span>}
        points={points['cpu.proc_count']} color={GREEN} formatValue={(v) => v.toFixed(0)} yFloor={0}
        xDomain={xDomain} onClick={() => open('proc')} onMenu={menuFor('proc')} onResizeStart={resizeFor('proc')}
      />
    ),
  }

  // Per-disk card: the large number is the free space. The sub row is cut to one line, so the
  // most useful items come first.
  const fmtCap = (gb: number) => (gb >= 1000 ? `${(gb / 1000).toFixed(gb >= 10000 ? 1 : 2)} TB` : `${gb.toFixed(0)} GB`)
  const diskCard = (d: DiskDevIo) => {
    const ssd = ssds.find((s) => s.bsd === d.name) ?? null
    const size = d.size_gb ?? 0
    const free = d.free_gb ?? null
    const life = ssd?.life_pct ?? (ssd?.pct_used != null ? 100 - ssd.pct_used : null)
    // The state color follows only faults the disk itself reports: a failed SMART self-test,
    // a critical warning, media errors, or a used-up life
    const failing =
      ssd?.overall === 'FAILED' || (ssd?.critical_warning ?? 0) !== 0 || (ssd?.media_errors ?? 0) > 0 || (life != null && life <= 5)
    const pts = diskPoints[d.name] ?? { r: [], w: [] }
    const capParts = free != null ? rateless(free) : size > 0 ? rateless(size) : null
    // Title: volume name · model · BSD name, without duplicates (the display name falls back to the
    // BSD name when the metadata is missing). SMART is mentioned only when it failed or is absent.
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
        yFloor={0}
        danger={failing}
        xDomain={xDomain} onClick={() => open(`disk-${d.name}`)} onMenu={menuFor(`disk-${d.name}`)} onResizeStart={resizeFor(`disk-${d.name}`)}
      />
    )
  }

  // The compact surfaces put all disks in one card: one card per disk takes too much height there.
  // Disks that are turned off in Settings are not shown.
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
  // Extra metric cards: one per metric chosen in Settings → Cards. Name, unit and icon come from
  // series.ts. A metric without its hardware gets no card, the same rule as the fan and battery cards.
  const customCards: Record<string, ReactNode> = {}
  for (const name of config?.custom_series ?? []) {
    const info = seriesInfo(name)
    if (!info || !seriesAvailable(name, cur)) continue
    const scale = info.scale ?? 1
    const pts = points[name] ?? []
    const shown = seriesValue(info, latest(name) ?? hist?.[name]?.at(-1)?.[1])
    const Icon = GROUP_ICONS[info.group]
    customCards[`custom-${name}`] = (
      <Card
        key={`custom-${name}`} id={`custom-${name}`} title={seriesLabel(info, cur?.device)} icon={<Icon />}
        value={shown.value} unit={shown.unit}
        points={scale === 1 ? pts : pts.map((p) => ({ t: p.t, v: p.v * scale }))} color={GROUP_COLORS[info.group]}
        formatValue={(v) => {
          const f = seriesValue({ ...info, scale: 1 }, v)
          return f.value == null ? '—' : f.unit ? `${f.value}${f.unit === '%' || f.unit === '°C' ? '' : ' '}${f.unit}` : f.value
        }}
        yDomain={info.domain ?? (info.states ? [0, info.states.length - 1] : undefined)}
        yFloor={info.domain || info.states ? undefined : 0}
        xDomain={xDomain} onResizeStart={resizeFor(`custom-${name}`)}
      />
    )
  }

  return (
    <div>
      <div className={`grid${entered ? ' entered' : ''}`}>
        {visible.map((id) => {
          let node: ReactNode = null
          if (id === 'disks') {
            node = disksCard || null
          } else if (id.startsWith('disk-')) {
            // Find by disk name, not by index: indices change when disks are plugged in or out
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
    </div>
  )
}
