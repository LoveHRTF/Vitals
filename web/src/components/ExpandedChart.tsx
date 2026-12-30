import { tr } from '../i18n'
// 卡片展开视图（DESIGN §6：uPlot 范围图 — 拖拽 zoom/双击缩小/平移、共享 crosshair tooltip、
// legend min/max/mean、annotations 垂直线/区域、zoom 回写顶栏时间范围、
// 不同量纲用共享 x 轴的 stacked small multiples，不做双轴）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { fanSeries } from '../fans'
import { api } from '../api'
import { currentRange, useStore } from '../store'
import { byLevel, coreGroups, coreStyle } from '../cores'
import { alpha, palette } from '../theme'
import { gapThreshold } from '../gaps'
import type { Annotation, DeviceInfo } from '../types'
import { Heatmap } from './Heatmap'
import { SmartDetails } from './SmartDetails'
import { Timeline } from './Timeline'


interface SeriesDef {
  name: string       // API series 名
  label: string
  color: string
  unit: string
  fmt: (v: number) => string
  dash?: number[]
}

interface ChartBlock {
  title: string
  series: SeriesDef[]
  height: number
  /// 纵轴从 0 起（用户反馈 2026-12-29：功耗/风扇/磁盘/网络等非负量）
  zeroBase?: boolean
  percentAxis?: boolean
}

function fmtPct(v: number) { return `${(v * 100).toFixed(1)}%` }
function fmtGb(v: number) { return `${v.toFixed(2)} GB` }
function fmtW(v: number) { return `${v.toFixed(2)} W` }
function fmtC(v: number) { return `${v.toFixed(1)} °C` }
function fmtMbs(v: number) {
  if (v >= 1000) return `${(v / 1000).toFixed(2)} GB/s`
  if (v >= 1) return `${v.toFixed(2)} MB/s`
  if (v > 0) return `${(v * 1000).toFixed(0)} KB/s`
  return '0 KB/s'
}
function fmtRpm(v: number) { return `${v.toFixed(0)} rpm` }
function fmtLvl(v: number) { return ['normal', 'warn', 'critical'][Math.round(v)] ?? String(v) }
function fmtThermal(v: number) { return ['nominal', 'fair', 'serious', 'critical'][Math.round(v)] ?? String(v) }
function fmtMhz(v: number) { return `${(v / 1000).toFixed(2)} GHz` }
function fmtLoad(v: number) { return v.toFixed(2) }

const chartDefinitions = (): Record<string, ChartBlock[]> => {
  // 序列色跟随界面风格（换风格时整棵树重新挂载，这里会重算）
  const { green: GREEN, amber: AMBER, blue: BLUE, violet: VIOLET } = palette()
  return {
  cpu: [
    { title: tr('Utilization', '利用率'), series: [{ name: 'cpu.util', label: 'CPU', color: GREEN, unit: '%', fmt: fmtPct }], height: 180 },
    { title: tr('Temperature / package power', '温度 / package 功耗'), series: [
      { name: 'cpu.temp_c', label: tr('Temperature', '温度'), color: AMBER, unit: '°C', fmt: fmtC },
      { name: 'cpu.package_w', label: 'package', color: GREEN, unit: 'W', fmt: fmtW },
    ], height: 200 },
    { title: tr('P/E cluster residency (estimated)', 'P/E 集群 residency（推导）'), series: [
      { name: 'cpu.p_residency', label: tr('P cluster', 'P 集群'), color: GREEN, unit: '%', fmt: fmtPct },
      { name: 'cpu.e_residency', label: tr('E cluster', 'E 集群'), color: BLUE, unit: '%', fmt: fmtPct },
      { name: 'cpu.l2_residency', label: tr('E cluster', 'E 集群'), color: BLUE, unit: '%', fmt: fmtPct },
    ], height: 160 },
    { title: tr('Load averages', '负载平均（getloadavg）'), series: [
      { name: 'cpu.load1', label: '1min', color: GREEN, unit: '', fmt: fmtLoad },
      { name: 'cpu.load5', label: '5min', color: AMBER, unit: '', fmt: fmtLoad },
      { name: 'cpu.load15', label: '15min', color: BLUE, unit: '', fmt: fmtLoad },
    ], height: 160 },
    { title: tr('Cluster frequency (requires the privileged helper)', '集群频率（powermetrics，需特权助手）'), series: [
      { name: 'cpu.freq_p_mhz', label: tr('P cluster', 'P 集群'), color: GREEN, unit: 'GHz', fmt: fmtMhz },
      { name: 'cpu.freq_e_mhz', label: tr('E cluster', 'E 集群'), color: BLUE, unit: 'GHz', fmt: fmtMhz },
      { name: 'cpu.freq_l2_mhz', label: tr('E cluster', 'E 集群'), color: BLUE, unit: 'GHz', fmt: fmtMhz },
    ], height: 160 },
  ],
  mem: [
    { title: tr('Memory', '内存'), series: [
      { name: 'mem.used_gb', label: 'used', color: GREEN, unit: 'GB', fmt: fmtGb },
      { name: 'mem.swap_gb', label: 'swap', color: BLUE, unit: 'GB', fmt: fmtGb },
    ], height: 180, zeroBase: true },
    { title: tr('Memory breakdown (GB)', '内存分解（GB）'), series: [
      { name: 'mem.app_gb', label: 'App', color: GREEN, unit: 'GB', fmt: fmtGb },
      { name: 'mem.wired_gb', label: 'Wired', color: BLUE, unit: 'GB', fmt: fmtGb },
      { name: 'mem.compressed_gb', label: tr('Compressed', '压缩'), color: AMBER, unit: 'GB', fmt: fmtGb },
      { name: 'mem.cache_gb', label: tr('Cache', '缓存'), color: VIOLET, unit: 'GB', fmt: fmtGb },
    ], height: 180 },
    { title: tr('Paging rate (pages/s)', '换页速率（页/秒）'), series: [
      { name: 'mem.pagein_ps', label: 'page-in', color: BLUE, unit: '/s', fmt: (v) => v.toFixed(0) },
      { name: 'mem.pageout_ps', label: 'page-out', color: AMBER, unit: '/s', fmt: (v) => v.toFixed(0) },
    ], height: 140 },
    { title: tr('Memory pressure (0 normal / 1 warning / 2 critical)', '内存压力（0 normal / 1 warn / 2 critical）'), series: [
      { name: 'mem.pressure', label: 'pressure', color: AMBER, unit: '', fmt: fmtLvl },
    ], height: 120 },
  ],
  temp: [
    { title: tr('CPU / GPU (hottest sensor)', 'CPU / GPU（各取最热传感器）'), series: [
      { name: 'cpu.temp_c', label: 'CPU', color: AMBER, unit: '°C', fmt: fmtC },
      { name: 'gpu.temp_c', label: 'GPU', color: BLUE, unit: '°C', fmt: fmtC },
    ], height: 220 },
    { title: tr('Thermal state', '热状态（NSProcessInfo.thermalState）'), series: [
      { name: 'thermal', label: 'thermal', color: AMBER, unit: '', fmt: fmtThermal },
    ], height: 120 },
  ],
  power: [
    { title: tr('System power (SMC)', '整机功耗（SMC 板级）'), series: [
      { name: 'power.board_w', label: tr('System', '整机'), color: GREEN, unit: 'W', fmt: fmtW },
    ], height: 200, zeroBase: true },
    { title: tr('SoC power breakdown (requires the privileged helper)', 'SoC 分项功耗（powermetrics，需特权助手）'), series: [
      { name: 'cpu.package_w', label: 'CPU', color: GREEN, unit: 'W', fmt: fmtW },
      { name: 'gpu.power_w', label: 'GPU', color: BLUE, unit: 'W', fmt: fmtW },
      { name: 'ane.power_w', label: 'ANE', color: AMBER, unit: 'W', fmt: fmtW },
    ], height: 220, zeroBase: true },
  ],
  gpu: [
    // GPU HW active residency 已经是 0–100，不能套用 CPU 的 0–1 格式化。
    { title: tr('GPU utilization', 'GPU 利用率'), series: [
      { name: 'gpu.util', label: 'GPU', color: GREEN, unit: '%', fmt: v => `${v.toFixed(1)}%` },
    ], height: 200, percentAxis: true },
    { title: tr('GPU power (W)', 'GPU 功耗（W）'), series: [
      { name: 'gpu.power_w', label: tr('Power', '功耗'), color: BLUE, unit: 'W', fmt: fmtW },
    ], height: 160, zeroBase: true },
    { title: tr('GPU temperature (°C)', 'GPU 温度（°C）'), series: [
      { name: 'gpu.temp_c', label: tr('Temperature', '温度'), color: AMBER, unit: '°C', fmt: fmtC },
    ], height: 160 },
  ],
  ane: [
    { title: tr('ANE power', 'ANE 功耗'), series: [
      { name: 'ane.power_w', label: 'ANE power', color: GREEN, unit: 'W', fmt: fmtW },
    ], height: 180 },
  ],
  disk: [
    { title: tr('Disk I/O (all drives)', '磁盘 IO（聚合）'), series: [
      { name: 'disk.read_mbs', label: tr('Read', '读'), color: BLUE, unit: 'MB/s', fmt: fmtMbs },
      { name: 'disk.write_mbs', label: tr('Write', '写'), color: GREEN, unit: 'MB/s', fmt: fmtMbs },
    ], height: 200, zeroBase: true },
  ],
  net: [
    { title: tr('Network (all interfaces)', '网络（全接口合计；逐接口明细见下表）'), series: [
      { name: 'net.rx_mbs', label: tr('↓ Received', '↓ 收'), color: BLUE, unit: 'MB/s', fmt: fmtMbs },
      { name: 'net.tx_mbs', label: tr('↑ Sent', '↑ 发'), color: GREEN, unit: 'MB/s', fmt: fmtMbs },
    ], height: 200, zeroBase: true },
  ],
  battery: [
    { title: tr('Battery', '电池'), series: [
      { name: 'batt.pct', label: tr('Charge', '电量'), color: GREEN, unit: '%', fmt: (v) => `${(v * 100).toFixed(1)}%` },
      { name: 'batt.charging', label: tr('Charging (1/0)', '充电 (1/0)'), color: BLUE, unit: '', fmt: (v) => (v >= 0.5 ? tr('Charging', '充电') : tr('Discharging', '放电')) },
    ], height: 200 },
    { title: tr('Health / charge rate', '健康 / 充放电速率'), series: [
      { name: 'batt.health_pct', label: tr('Health %', '健康 %'), color: GREEN, unit: '%', fmt: (v) => v.toFixed(0) },
      { name: 'batt.rate_w', label: tr('Rate W', '速率 W'), color: AMBER, unit: 'W', fmt: (v) => v.toFixed(1) },
    ], height: 160 },
  ],
  ssd: [
    { title: tr('SSD temperature (hottest drive)', 'SSD 温度（最热盘）'), series: [
      { name: 'ssd.temp_c', label: tr('Temperature', '温度'), color: AMBER, unit: '°C', fmt: fmtC },
    ], height: 160 },
  ],
  }
}

/// CPU 展开图：集群利用率 / 频率两张图的序列标签按机器实际核心类型（P/E、S/P…）。
/// 序列名是历史遗留：p_* = perflevel0（性能最高），e_* = perflevel1，l2_* = perflevel2（只有三级机型有）。
function cpuBlocks(blocks: ChartBlock[], device: DeviceInfo | undefined): ChartBlock[] {
  const groups = coreGroups(device, 0)
  const lvl = (n: number) => groups.find((g) => g.level === n)
  const relabel = (sr: SeriesDef): SeriesDef | null => {
    const m = /^cpu\.(p|e|l2)_residency$|^cpu\.freq_(p|e|l2)_mhz$/.exec(sr.name)
    if (!m) return sr
    const key = m[1] ?? m[2]
    const g = lvl(key === 'p' ? 0 : key === 'e' ? 1 : 2)
    // 这台机器没有这一级核心 → 去掉该序列（拓扑未知时保留前两级的旧标签）
    if (!g) return groups.length || key === 'l2' ? null : sr
    return { ...sr, label: `${g.label} ${tr('cluster', '集群')}`, color: coreStyle(g.label).color }
  }
  const names = byLevel(groups).map((g) => g.label).join('/') || 'P/E'
  return blocks.map((b) => ({
    ...b,
    title: b.title.replace('P/E', names),
    series: b.series.map(relabel).filter((x): x is SeriesDef => x != null),
  }))
}

const cardTitles = (): Record<string, string> => ({
  cpu: 'CPU', mem: tr('Unified memory', '统一内存'), gpu: 'GPU', temp: tr('Temperature', '温度'), power: tr('Power', '功耗'),
  ane: 'ANE', disk: tr('Disk', '磁盘'), net: tr('Network', '网络'), battery: tr('Battery', '电池'), fan: tr('Fans', '风扇'),
  ssd: 'SSD', capacity: tr('Disk capacity', '磁盘容量'), proc: tr('Processes', '进程'),
})

// ---- uPlot 注释插件 ----

function makePlugins(annotations: Annotation[], from: number, to: number, onZoom: (from: number, to: number) => void): uPlot.Plugin[] {
  return [
    {
      hooks: {
      draw: (u: uPlot) => {
        const { ctx, bbox, scales } = u
        // annotations：垂直线 + 区域阴影
        if (annotations.length && scales.x) {
          ctx.save()
          for (const a of annotations) {
            if (a.region_from != null && a.region_to != null) {
              const x1 = u.valToPos(a.region_from, 'x', true)
              const x2 = u.valToPos(a.region_to, 'x', true)
              ctx.fillStyle = alpha(palette().blue, 0.1)
              ctx.fillRect(x1, bbox.top, x2 - x1, bbox.height)
              ctx.strokeStyle = alpha(palette().blue, 0.5)
              ctx.setLineDash([3, 3])
              ctx.beginPath(); ctx.moveTo(x1, bbox.top); ctx.lineTo(x1, bbox.top + bbox.height); ctx.stroke()
              ctx.beginPath(); ctx.moveTo(x2, bbox.top); ctx.lineTo(x2, bbox.top + bbox.height); ctx.stroke()
              ctx.setLineDash([])
            } else if (a.ts >= from && a.ts <= to) {
              const px = u.valToPos(a.ts, 'x', true)
              ctx.strokeStyle = palette().blue
              ctx.lineWidth = 1
              ctx.setLineDash([4, 3])
              ctx.beginPath()
              ctx.moveTo(px, bbox.top)
              ctx.lineTo(px, bbox.top + bbox.height)
              ctx.stroke()
              ctx.setLineDash([])
              // 顶部小圆点
              ctx.fillStyle = palette().blue
              ctx.beginPath()
              ctx.arc(px, bbox.top + 4, 3, 0, Math.PI * 2)
              ctx.fill()
            }
          }
          ctx.restore()
        }
      },
      // 任何 scale 变化（含 drag zoom / _setScale）都回写顶栏时间范围
      setScale: (u: uPlot) => {
        const s = u.scales.x
        if (s && s.min != null && s.max != null) onZoom(s.min, s.max)
      },
      },
    },
  ]
}

// ---- 单块图 ----

function ChartBlockView({ block, from, to, annotations, onZoom, onAddPoint, onAddRegion, compare }: {
  block: ChartBlock
  from: number
  to: number
  annotations: Annotation[]
  onZoom: (from: number, to: number) => void
  onAddPoint: (ts: number) => void
  onAddRegion: (from: number, to: number) => void
  compare?: boolean
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)
  const [data, setData] = useState<Record<string, [number, number][]>>({})
  const [prevData, setPrevData] = useState<Record<string, [number, number][]> | null>(null)
  const [width, setWidth] = useState(800)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  // 拉数据（compare = 叠上一周期同长度窗口，R2.2 追加 D 时间位移对比）
  useEffect(() => {
    let cancelled = false
    const names = block.series.map((s) => s.name)
    api.history(names, from, to)
      .then((r) => { if (!cancelled) setData(r.series) })
      .catch(() => {})
    if (compare) {
      const span = to - from
      api.history(names, from - span, to - span)
        .then((r) => { if (!cancelled) setPrevData(r.series) })
        .catch(() => { if (!cancelled) setPrevData(null) })
    } else {
      setPrevData(null)
    }
    return () => { cancelled = true }
  }, [from, to, block.series.map((s) => s.name).join(','), compare])

  // 建图
  useEffect(() => {
    const el = wrapRef.current
    if (!el || block.series.length === 0) return
    // compare：每个 block 序列追加一条虚线"上一周期"
    const plotSeries: { key: string; base?: string; label: string; color: string; fmt: (v: number) => string; dash?: number[]; src: Record<string, [number, number][]> }[] = []
    for (const s of block.series) {
      plotSeries.push({ key: s.name, label: s.label, color: s.color, fmt: s.fmt, dash: s.dash, src: data })
      if (compare && prevData) {
        plotSeries.push({ key: `${s.name}__prev`, base: s.name, label: `${s.label} ${tr('previous', '上一周期')}`, color: s.color, fmt: s.fmt, dash: [5, 4], src: prevData })
      }
    }
    const xs: number[][] = [[]]
    const ys: (number | null | undefined)[][] = plotSeries.map(() => [])
    // 用所有序列的时间轴并集；各序列独立对齐到共享轴（uPlot 要求同长或 null 填充）
    const allTs = new Set<number>()
    // 缺数据的那一段不连线：每条序列按自己的采样间隔找缺口，在缺口中间补一个时间点、值填 null。
    // uPlot 的约定：null = 这里断开；undefined = 这条序列在这个时间点没有值（别的序列有），照常连过去。
    const breaks: Set<number>[] = plotSeries.map(() => new Set<number>())
    plotSeries.forEach((ps, si) => {
      const rows = (ps.src[ps.base ?? ps.key] ?? []).filter(([, v]) => v != null && isFinite(v))
      const limit = gapThreshold(rows.map(([t]) => t))
      for (let i = 0; i < rows.length; i++) {
        allTs.add(rows[i][0])
        if (i > 0 && rows[i][0] - rows[i - 1][0] > limit) {
          const mid = (rows[i][0] + rows[i - 1][0]) / 2
          allTs.add(mid)
          breaks[si].add(mid)
        }
      }
    })
    const tsArr = [...allTs].sort((a, b) => a - b)
    if (tsArr.length === 0) return
    xs[0] = tsArr
    for (let si = 0; si < plotSeries.length; si++) {
      const ps = plotSeries[si]
      const key = ps.base ?? ps.key
      const m = new Map((ps.src[key] ?? []).filter(([, v]) => v != null && isFinite(v)).map(([t, v]) => [t, v]))
      ys[si] = tsArr.map((t) => (breaks[si].has(t) ? null : m.get(t)))
    }
    const uplotData = [xs[0], ...ys]
    const multiDay = to - from > 86400
    const narrow = width < 520
    const u = new uPlot(
      {
        width,
        height: block.height,
        plugins: makePlugins(annotations, from, to, onZoom),
        cursor: {
          sync: { key: 'vitals-expand' },
          drag: { x: true, y: false, setScale: true },
          points: { size: 5, fill: (self, seriesIdx) => plotSeries[seriesIdx - 1]?.color ?? palette().green },
        },
        scales: {
          // x 轴固定到选中窗口 [from, to]：数据不足时缺失部分留空，而非把现有数据拉伸满宽
          x: { time: true, min: from, max: to },
          y: {
            auto: true,
            range: block.percentAxis ? [0, 100] : block.zeroBase
              // 从 0 起轴，只给顶部留 padding（全 0 数据 → [0,1]）
              ? (_self, _initMin, initMax) => { const pad = initMax * 0.08 || 1; return [0, initMax + pad] }
              : (_self, initMin, initMax) => { const pad = (initMax - initMin) * 0.08 || 1; return [initMin - pad, initMax + pad] },
          },
        },
        axes: [
          {
            stroke: palette().text2, grid: { stroke: palette().grid, width: 1 }, ticks: { stroke: palette().grid, width: 1 },
            // 刻度最小间距按标签宽度给，否则窄屏上相邻时间标签叠在一起
            space: multiDay ? 84 : narrow ? 50 : 90,
            values: (u2, values) => values.map((v) => {
              if (v == null || isNaN(v)) return ''
              const d = new Date(v * 1000)
              const p2 = (n: number) => String(n).padStart(2, '0')
              if (multiDay) return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:00`
              // 手机宽度放不下 "10:01:00 PM"：改 24 小时制，整分刻度省掉秒
              if (narrow) return `${p2(d.getHours())}:${p2(d.getMinutes())}${d.getSeconds() ? `:${p2(d.getSeconds())}` : ''}`
              return d.toLocaleTimeString(tr('en-US', 'zh-CN'))
            }),
          },
          {
            stroke: palette().text2, grid: { stroke: palette().grid, width: 1 }, ticks: { stroke: palette().grid, width: 1 },
            ...(block.percentAxis ? { splits: [0, 20, 40, 60, 80, 100] } : {}),
            // uPlot 对退化/空数据会传 null tick，必须显式挡
            values: (u2, values) => values.map((v) => (v == null || isNaN(v) ? '' : block.percentAxis ? `${v}%` : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)))),
          },
        ],
        series: [
          {}, // x
          ...plotSeries.map((ps) => ({
            label: ps.label,
            stroke: ps.color,
            width: ps.base ? 1.5 : 2,
            dash: ps.dash,
            fill: ps.base ? undefined : alpha(ps.color, 0.12),
            spanGaps: false,
            points: { show: false },
            value: (u3: uPlot, v: number) => (v == null || isNaN(v) ? '—' : ps.fmt(v)),
          })),
        ],
        legend: { show: false },
      },
      uplotData as uPlot.AlignedData,
      el, // parent：不传 uPlot 会把 DOM 建在游离 div 里（wrap 永远空）
    )
    plotRef.current = u

    // 双击缩小：重置到全范围
    const dbl = () => { u.setScale('x', { min: from, max: to }) }
    el.addEventListener('dblclick', dbl)

    // Cmd+click 加点注释；Cmd+drag 加区域
    let regionStart: number | null = null
    const down = (e: MouseEvent) => {
      if (!e.metaKey && !e.ctrlKey) return
      const rect = el.getBoundingClientRect()
      regionStart = u.posToVal(e.clientX - rect.left, 'x')
    }
    const up = (e: MouseEvent) => {
      if (regionStart == null) return
      const rect = el.getBoundingClientRect()
      const end = u.posToVal(e.clientX - rect.left, 'x')
      const [a, b] = regionStart < end ? [regionStart, end] : [end, regionStart]
      regionStart = null
      if (b - a < 2) onAddPoint(a)
      else onAddRegion(a, b)
    }
    el.addEventListener('mousedown', down)
    el.addEventListener('mouseup', up)

    // zoom 回写顶栏：由插件 hooks.setScale 承担（drag zoom 走内部 _setScale，monkey-patch 拦不到）

    // shift+drag 平移
    let panStart: number | null = null
    let panMin = 0, panMax = 0
    const pdown = (e: MouseEvent) => {
      if (!e.shiftKey || e.metaKey || e.ctrlKey) return
      panStart = e.clientX
      panMin = u.scales.x.min ?? from
      panMax = u.scales.x.max ?? to
    }
    const pmove = (e: MouseEvent) => {
      if (panStart == null) return
      const rect = el.getBoundingClientRect()
      const dx = e.clientX - panStart
      const span = panMax - panMin
      const shift = -(dx / rect.width) * span
      u.setScale('x', { min: panMin + shift, max: panMax + shift })
    }
    const pup = () => { panStart = null }
    el.addEventListener('mousedown', pdown)
    el.addEventListener('mousemove', pmove)
    el.addEventListener('mouseup', pup)
    el.addEventListener('mouseleave', pup)

    return () => {
      el.removeEventListener('dblclick', dbl)
      el.removeEventListener('mousedown', down)
      el.removeEventListener('mouseup', up)
      el.removeEventListener('mousedown', pdown)
      el.removeEventListener('mousemove', pmove)
      el.removeEventListener('mouseup', pup)
      el.removeEventListener('mouseleave', pup)
      u.destroy()
      plotRef.current = null
    }
  }, [data, prevData, width, block, from, to, annotations, compare])

  // legend min/max/mean（Grafana legend calculations）
  const legends = block.series.map((s) => {
    const rows = data[s.name] ?? []
    const vals = rows.map(([, v]) => v).filter((v) => v != null && isFinite(v))
    if (!vals.length) return { s, min: null, max: null, avg: null }
    const min = Math.min(...vals), max = Math.max(...vals)
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length
    return { s, min, max, avg }
  })

  return (
    <div className="chart-block">
      <div className="chart-label">
        <span>{block.title}</span>
        <span className="stat pointer-hint" style={{ color: 'var(--text2)' }}>{tr('Drag to zoom · Double-click to reset · Shift-drag to pan · Cmd-click to annotate', '拖拽 zoom · 双击缩小 · Shift+拖拽平移 · Cmd+点击加注释')}</span>
      </div>
      <div className="uplot-wrap" ref={wrapRef} />
      <div className="legend-row">
        {legends.map(({ s, min, max, avg }) => (
          <span key={s.name}>
            <b style={{ color: s.color }}>{s.label}</b>{' '}
            {min != null ? <>min <b>{s.fmt(min)}</b> · max <b>{s.fmt(max)}</b> · avg <b>{s.fmt(avg)}</b></> : '—'}
          </span>
        ))}
      </div>
    </div>
  )
}

// ---- 展开模态 ----

export function ExpandedView() {
  const { expanded, setExpanded, timeMode, setTimeMode, annotations, setAnnotations, snapshot, config } = useStore()
  const language = config?.language
  // 应用内注释输入（WKWebView/Tauri 里 window.prompt 不可用）
  const [prompt, setPrompt] = useState<{ a: number; b: number | null; text: string } | null>(null)
  // 时间位移对比（R2.2 追加 D）
  const [compare, setCompare] = useState(false)
  // 关闭：先播退场动画，再真正卸载
  const [closing, setClosing] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  const close = () => {
    if (closing) return
    setClosing(true)
    window.setTimeout(() => { setClosing(false); setExpanded(null) }, 150)
  }
  // 打开：从被点的那张卡片的位置放大出来
  useLayoutEffect(() => {
    const modal = modalRef.current
    if (!expanded || !modal) return
    const card = document.querySelector(`.card[data-card="${CSS.escape(expanded)}"]`)
    if (!card) return
    const c = card.getBoundingClientRect(), m = modal.getBoundingClientRect()
    modal.style.transformOrigin = `${c.left + c.width / 2 - m.left}px ${c.top + c.height / 2 - m.top}px`
  }, [expanded])
  const { from, to } = useMemo(() => currentRange(timeMode), [timeMode, expanded])

  // annotations 拉取（hooks 必须在任何 early return 之前——React #310）
  useEffect(() => {
    if (!expanded) return
    api.annotations(from - 86400, to + 86400).then(setAnnotations).catch(() => {})
  }, [expanded, from, to, setAnnotations])

  // useMemo 稳定 identity：否则每次渲染新数组 → ChartBlockView 创建 effect（deps 含 annotations）重跑 → uPlot 重建
  const inRange = useMemo(() => annotations.filter((a) => a.ts >= from - 1 && a.ts <= to + 1), [annotations, from, to])
  const fanKey = snapshot?.fans.map(f => f.name).join(',')
  const fanBlocks = useMemo<ChartBlock[]>(() => [{
    title: tr('Fans', '风扇'), height: 180, zeroBase: true,
    series: fanSeries(snapshot?.fans ?? []).map(line => ({ ...line, unit: 'rpm', fmt: fmtRpm })),
  }], [fanKey, language])
  const charts = useMemo(chartDefinitions, [language])
  // 图表定义必须 identity 稳定：ChartBlockView 的建图 effect 依赖 block，每次渲染给新对象
  // 就会每秒（快照轮询）把 uPlot 全部销毁重建，拖到一半的选区也跟着丢。
  const coreKey = JSON.stringify(snapshot?.device?.core_types ?? snapshot?.device?.cores ?? null)
  const cpuChartBlocks = useMemo(() => cpuBlocks(charts.cpu, snapshot?.device), [charts, coreKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // 逐盘卡展开（id = disk-<bsd>）：该盘 IO 图（按盘名的序列，每块盘都有）+ SMART 表 + 容量
  const diskMatch = expanded?.startsWith('disk-') ? expanded.slice(5) : null
  const diskBlocks = useMemo<ChartBlock[]>(() => diskMatch ? [{
    title: `${diskMatch} IO`,
    series: [
      { name: `disk.${diskMatch}.read_mbs`, label: tr('Read', '读'), color: palette().blue, unit: 'MB/s', fmt: fmtMbs },
      { name: `disk.${diskMatch}.write_mbs`, label: tr('Write', '写'), color: palette().green, unit: 'MB/s', fmt: fmtMbs },
    ],
    height: 200,
    zeroBase: true,
  }] : [], [diskMatch, language])
  if (!expanded) return null
  const diskDevices = snapshot?.disk.devices ?? []
  const disk = diskDevices.find(d => d.name === diskMatch)
  const diskTitle = disk?.display_name && disk.display_name !== diskMatch ? `${disk.display_name} (${diskMatch})` : diskMatch
  const blocks: ChartBlock[] = diskMatch
    ? diskBlocks
    : expanded === 'cpu'
      ? cpuChartBlocks
      : expanded === 'fan' ? fanBlocks : charts[expanded] ?? []
  // 导出序列名（R2.3 功能 #4）：本卡全部图序列；无图卡给兜底
  const exportNames = (() => {
    const names = blocks.flatMap((b) => b.series.map((s) => s.name))
    if (expanded === 'proc') return ['cpu.proc_count', 'cpu.util']
    if (diskMatch) return names.length ? names : ['disk.read_mbs', 'disk.write_mbs']
    return [...new Set(names)]
  })()

  const onZoom = (f: number, t: number) => {
    const nf = Math.floor(f), nt = Math.floor(t)
    // 值未变就不再 set：uPlot 每次 init 都 fire setScale hook，无条件 set 会引发渲染死循环（renderer 饿死）
    if (nf === from && nt === to) return
    setTimeMode({ kind: 'custom', from: nf, to: nt })
  }
  const onAddPoint = (ts: number) => {
    setPrompt({ a: Math.floor(ts), b: null, text: '' })
  }
  const onAddRegion = (f: number, t: number) => {
    setPrompt({ a: Math.floor(f), b: Math.floor(t), text: '' })
  }
  const submitPrompt = async () => {
    if (!prompt) return
    const text = prompt.text.trim() || (prompt.b != null ? tr('Region annotation', '区域注释') : tr('Manual annotation', '手动注释'))
    const tags = prompt.b != null ? ['manual', 'region'] : ['manual']
    await api.addAnnotation(prompt.a, text, tags, prompt.b != null ? prompt.a : null, prompt.b ?? null)
    setAnnotations(await api.annotations(from - 86400, to + 86400))
    setPrompt(null)
  }


  return (
    <div className={`modal-backdrop${closing ? ' closing' : ''}`} onClick={close}>
      <div ref={modalRef} className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="close-row">
          <button className="icon-btn win-close" title={tr('Close', '关闭')} onClick={close}>✕</button>
        </div>
        <h2>{diskTitle ?? cardTitles()[expanded] ?? expanded}</h2>
        <div className="modal-sub">
          {new Date(from * 1000).toLocaleString(tr('en-US', 'zh-CN'))} → {new Date(to * 1000).toLocaleString(tr('en-US', 'zh-CN'))}
          <span className="modal-actions">
            <button className={`chip ${compare ? 'on' : ''}`} onClick={() => setCompare((v) => !v)}>{tr('Compare previous period', '对比上一周期')}</button>
            {exportNames.length > 0 && (<>
              <a className="chip" href={api.exportUrl(exportNames, from, to, 'csv', `vitals-${expanded}.csv`)}>{tr('Export CSV', '导出 CSV')}</a>
              <a className="chip" href={api.exportUrl(exportNames, from, to, 'json', `vitals-${expanded}.json`)}>{tr('Export JSON', '导出 JSON')}</a>
            </>)}
          </span>
        </div>
        <div className="chart-stack">
          {blocks.map((b, i) => (
            <ChartBlockView
              key={`${expanded}-${i}-${b.title}`}
              block={b} from={from} to={to} annotations={inRange} compare={compare}
              onZoom={onZoom} onAddPoint={onAddPoint} onAddRegion={onAddRegion}
            />
          ))}
        </div>

        {expanded === 'cpu' && <Heatmap from={from} to={to} />}
        {expanded === 'mem' && <Timeline key={language} kind="pressure" from={from} to={to} />}
        {expanded === 'battery' && <Timeline key={language} kind="battery" from={from} to={to} />}

        {expanded === 'proc' && <ProcessTable />}
        {expanded === 'net' && <NetIfaceTable />}
        {diskMatch && <SmartDetails key={diskMatch} bsd={diskMatch} disk={snapshot?.ssds?.find(s => s.bsd === diskMatch)} />}
        {disk && <DiskCapacityInfo dev={disk} />}
        {!diskMatch && expanded === 'capacity' && <CapacityInfo />}

        {prompt && (
          <div className="prompt-overlay" onClick={() => setPrompt(null)}>
            <div className="prompt-box" onClick={(e) => e.stopPropagation()}>
              <div className="section-title">{prompt.b != null ? tr('Region annotation', '区域注释') : tr('Point annotation', '点注释')}</div>
              <input
                autoFocus
                value={prompt.text}
                onChange={(e) => setPrompt({ ...prompt, text: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') submitPrompt(); if (e.key === 'Escape') setPrompt(null) }}
                placeholder={prompt.b != null ? tr('e.g. Build session', '如：一次编译会话') : tr('Annotation text', '注释内容')}
              />
              <div className="prompt-actions">
                <button className="icon-btn" onClick={() => setPrompt(null)}>{tr('Cancel', '取消')}</button>
                <button className="icon-btn primary" onClick={submitPrompt}>{tr('Add', '添加')}</button>
              </div>
            </div>
          </div>
        )}
        {inRange.length > 0 && (
          <div className="annot-list">
            <div className="section-title">{tr('Annotations', '注释')} ({inRange.length})</div>
            {inRange.map((a) => (
              <div className="annot" key={a.id}>
                <span className="ts">{new Date(a.ts * 1000).toLocaleString(tr('en-US', 'zh-CN'))}</span>
                <span>{a.text}</span>
                {a.region_from != null && a.region_to != null && (
                  <span style={{ color: 'var(--text2)' }}>
                    [{new Date(a.region_from * 1000).toLocaleTimeString(tr('en-US', 'zh-CN'))}–{new Date(a.region_to * 1000).toLocaleTimeString(tr('en-US', 'zh-CN'))}]
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="hint pointer-hint">{tr('Cmd-click to annotate a point or Cmd-drag to mark a region.', 'Cmd+点击图表加点注释，Cmd+拖拽加区域注释。')}</div>
      </div>
    </div>
  )
}
// ---- R2.2：进程 Top 表 / SSD 逐盘表 / 容量信息 ----

function ProcessTable() {
  const { snapshot } = useStore()
  const procs = snapshot?.processes ?? []
  if (!procs.length) return <div className="hint" style={{ marginTop: 12 }}>{tr('No data yet', '暂无数据')}</div>
  return (
    <div className="proc-table-wrap" style={{ marginTop: 12 }}>
      <div className="section-title">{tr(`Top ${procs.length} processes (updated every 2s)`, `进程 Top ${procs.length}（2s 刷新）`)}</div>
      <table className="proc-table">
        <thead>
          <tr><th>PID</th><th>{tr('Name', '名称')}</th><th>CPU %</th><th>{tr('Memory MB', '内存 MB')}</th><th>{tr('Read MB/s', '读 MB/s')}</th><th>{tr('Write MB/s', '写 MB/s')}</th></tr>
        </thead>
        <tbody>
          {procs.map((p) => (
            <tr key={p.pid}>
              <td>{p.pid}</td>
              <td className="proc-name">{p.name}</td>
              <td>{p.cpu_pct.toFixed(1)}</td>
              <td>{p.mem_mb.toFixed(0)}</td>
              <td>{p.disk_read_mbs.toFixed(2)}</td>
              <td>{p.disk_write_mbs.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function NetIfaceTable() {
  const { snapshot } = useStore()
  const net = snapshot?.net ?? {}
  const rows = Object.entries(net).sort((a, b) => (b[1].rx_mbs + b[1].tx_mbs) - (a[1].rx_mbs + a[1].tx_mbs))
  if (!rows.length) return <div className="hint" style={{ marginTop: 12 }}>{tr('No network interfaces', '暂无接口数据')}</div>
  return (
    <div className="proc-table-wrap" style={{ marginTop: 12 }}>
      <div className="section-title">{tr('Network interfaces by traffic', '逐接口（if_data 计数差分，按流量排序）')}</div>
      <table className="proc-table">
        <thead>
          <tr><th>{tr('Interface', '接口')}</th><th>↓ MB/s</th><th>↑ MB/s</th><th>{tr('Errors/s', '错/秒')}</th><th>{tr('Drops/s', '丢/秒')}</th></tr>
        </thead>
        <tbody>
          {rows.map(([k, i]) => (
            <tr key={k}>
              <td className="proc-name">{k}</td>
              <td>{i.rx_mbs.toFixed(2)}</td>
              <td>{i.tx_mbs.toFixed(2)}</td>
              <td>{((i.rx_err_ps ?? 0) + (i.tx_err_ps ?? 0)).toFixed(1)}</td>
              <td>{((i.rx_drop_ps ?? 0) + (i.tx_drop_ps ?? 0)).toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CapacityInfo() {
  const { snapshot } = useStore()
  const d = snapshot?.device
  if (!d?.storage_total_gb) return <div className="hint" style={{ marginTop: 12 }}>—</div>
  const used = d.storage_total_gb - (d.storage_free_gb ?? 0)
  return (
    <div style={{ marginTop: 12 }}>
      <div className="section-title">{tr('Startup volume', '根卷容量（statfs "/"）')}</div>
      <div className="kv"><span className="k">{tr('Total space', '总容量')}</span><span className="v">{d.storage_total_gb.toFixed(0)} GB</span></div>
      <div className="kv"><span className="k">{tr('Used', '已用')}</span><span className="v">{used.toFixed(0)} GB ({((used / d.storage_total_gb) * 100).toFixed(1)}%)</span></div>
      <div className="kv"><span className="k">{tr('Available', '可用')}</span><span className="v">{(d.storage_free_gb ?? 0).toFixed(0)} GB</span></div>
      <div className="hint">{tr('Space usage is a current snapshot. Open a drive card for I/O history.', '容量历史不入 SQLite（每日快照未建）；IO 历史见磁盘卡展开。')}</div>
    </div>
  )
}

/// 逐盘容量（展开视图）：整盘容量 + 该物理盘上的可用空间
function DiskCapacityInfo({ dev }: { dev: { name: string; size_gb?: number; free_gb?: number | null; external?: boolean } }) {
  const size = dev.size_gb ?? 0
  const cap = (gb: number) => (gb >= 1000 ? `${(gb / 1000).toFixed(2)} TB` : `${gb.toFixed(0)} GB`)
  return (
    <div style={{ marginTop: 12 }}>
      <div className="section-title">{tr(`Capacity (${dev.name})`, `容量（${dev.name}）`)}</div>
      {size > 0 ? (
        <>
          <div className="kv"><span className="k">{tr('Drive capacity', '整盘容量')}</span><span className="v">{cap(size)}{dev.external ? tr(' (external)', '（外置）') : ''}</span></div>
          {dev.free_gb != null ? (
            <>
              <div className="kv"><span className="k">{tr('Used', '已用')}</span><span className="v">{cap(Math.max(0, size - dev.free_gb))} ({((Math.max(0, size - dev.free_gb) / size) * 100).toFixed(1)}%)</span></div>
              <div className="kv"><span className="k">{tr('Available', '可用')}</span><span className="v">{cap(dev.free_gb)}</span></div>
            </>
          ) : (
            <div className="hint">{tr('Free space unavailable (no mounted volumes)', '可用空间未知（盘上没有已挂载的卷）')}</div>
          )}
        </>
      ) : (
        <div className="hint">{tr('Unknown capacity', '容量未知')}</div>
      )}
    </div>
  )
}
