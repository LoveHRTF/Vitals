import { tr } from '../i18n'
// Expanded card view (uPlot). Quantities with different units get stacked charts on a shared
// x axis, not a dual axis.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { fanSeries } from '../fans'
import { api } from '../api'
import { currentRange, useStore } from '../store'
import { coreGroups, coreStyle } from '../cores'
import { alpha, palette } from '../theme'
import { gapThreshold } from '../gaps'
import type { Annotation, DeviceInfo } from '../types'
import { Heatmap } from './Heatmap'
import { SmartDetails } from './SmartDetails'
import { Timeline } from './Timeline'


interface SeriesDef {
  name: string       // API series name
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
  /** The y axis starts at 0: for non-negative quantities (power, fans, disk, network) */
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
function fmtMhz(v: number) { return `${(v / 1000).toFixed(2)} GHz` }
function fmtLoad(v: number) { return v.toFixed(2) }

// The charts of each expanded card. One chart holds one unit. Nothing that another card shows
// is repeated. States that are nearly always flat are not lines: memory pressure and battery
// charging use the band below. A title says what the chart is, not how the data is measured.
const chartDefinitions = (): Record<string, ChartBlock[]> => {
  // Series colors follow the theme; a theme change remounts the tree, so this runs again
  const { green: GREEN, amber: AMBER, blue: BLUE, violet: VIOLET } = palette()
  return {
  cpu: [
    { title: tr('Utilization', '利用率'), series: [{ name: 'cpu.util', label: 'CPU', color: GREEN, unit: '%', fmt: fmtPct }], height: 180 },
    // cpuBlocks() relabels and recolors the two by-core-type charts with this Mac's core types
    { title: tr('Utilization by core type', '各核心类型利用率'), series: [
      { name: 'cpu.p_residency', label: 'P', color: GREEN, unit: '%', fmt: fmtPct },
      { name: 'cpu.e_residency', label: 'E', color: BLUE, unit: '%', fmt: fmtPct },
      { name: 'cpu.l2_residency', label: 'E', color: BLUE, unit: '%', fmt: fmtPct },
    ], height: 160 },
    { title: tr('Load averages', '平均负载'), series: [
      { name: 'cpu.load1', label: tr('1 min', '1 分钟'), color: GREEN, unit: '', fmt: fmtLoad },
      { name: 'cpu.load5', label: tr('5 min', '5 分钟'), color: AMBER, unit: '', fmt: fmtLoad },
      { name: 'cpu.load15', label: tr('15 min', '15 分钟'), color: BLUE, unit: '', fmt: fmtLoad },
    ], height: 160 },
    { title: tr('Frequency by core type', '各核心类型频率'), series: [
      { name: 'cpu.freq_p_mhz', label: 'P', color: GREEN, unit: 'GHz', fmt: fmtMhz },
      { name: 'cpu.freq_e_mhz', label: 'E', color: BLUE, unit: 'GHz', fmt: fmtMhz },
      { name: 'cpu.freq_l2_mhz', label: 'E', color: BLUE, unit: 'GHz', fmt: fmtMhz },
    ], height: 160 },
  ],
  mem: [
    { title: tr('Memory', '内存'), series: [
      { name: 'mem.used_gb', label: tr('Used', '已用'), color: GREEN, unit: 'GB', fmt: fmtGb },
      { name: 'mem.swap_gb', label: tr('Swap', '交换'), color: BLUE, unit: 'GB', fmt: fmtGb },
    ], height: 180, zeroBase: true },
    { title: tr('Memory breakdown', '内存分解'), series: [
      { name: 'mem.app_gb', label: 'App', color: GREEN, unit: 'GB', fmt: fmtGb },
      { name: 'mem.wired_gb', label: tr('Wired', '联动'), color: BLUE, unit: 'GB', fmt: fmtGb },
      { name: 'mem.compressed_gb', label: tr('Compressed', '压缩'), color: AMBER, unit: 'GB', fmt: fmtGb },
      { name: 'mem.cache_gb', label: tr('Cache', '缓存'), color: VIOLET, unit: 'GB', fmt: fmtGb },
    ], height: 180 },
  ],
  temp: [
    { title: tr('CPU / GPU', 'CPU / GPU'), series: [
      { name: 'cpu.temp_c', label: 'CPU', color: AMBER, unit: '°C', fmt: fmtC },
      { name: 'gpu.temp_c', label: 'GPU', color: BLUE, unit: '°C', fmt: fmtC },
    ], height: 220 },
  ],
  power: [
    { title: tr('System power', '整机功耗'), series: [
      { name: 'power.board_w', label: tr('System', '整机'), color: GREEN, unit: 'W', fmt: fmtW },
    ], height: 200, zeroBase: true },
    { title: tr('Chip power breakdown', '芯片分项功耗'), series: [
      { name: 'cpu.package_w', label: 'CPU', color: GREEN, unit: 'W', fmt: fmtW },
      { name: 'gpu.power_w', label: 'GPU', color: BLUE, unit: 'W', fmt: fmtW },
      { name: 'ane.power_w', label: tr('Neural Engine', '神经引擎'), color: AMBER, unit: 'W', fmt: fmtW },
    ], height: 220, zeroBase: true },
  ],
  gpu: [
    // GPU HW active residency is already 0–100: the CPU's 0–1 formatter does not apply
    { title: tr('GPU utilization', 'GPU 利用率'), series: [
      { name: 'gpu.util', label: 'GPU', color: GREEN, unit: '%', fmt: v => `${v.toFixed(1)}%` },
    ], height: 200, percentAxis: true },
    { title: tr('GPU power', 'GPU 功耗'), series: [
      { name: 'gpu.power_w', label: tr('Power', '功耗'), color: BLUE, unit: 'W', fmt: fmtW },
    ], height: 160, zeroBase: true },
    { title: tr('GPU temperature', 'GPU 温度'), series: [
      { name: 'gpu.temp_c', label: tr('Temperature', '温度'), color: AMBER, unit: '°C', fmt: fmtC },
    ], height: 160 },
  ],
  net: [
    { title: tr('Network (all interfaces)', '网络（全部接口合计）'), series: [
      { name: 'net.rx_mbs', label: tr('↓ Received', '↓ 收'), color: BLUE, unit: 'MB/s', fmt: fmtMbs },
      { name: 'net.tx_mbs', label: tr('↑ Sent', '↑ 发'), color: GREEN, unit: 'MB/s', fmt: fmtMbs },
    ], height: 200, zeroBase: true },
  ],
  battery: [
    // The charging state is in the band below; this chart is the charge only
    { title: tr('Charge', '电量'), series: [
      { name: 'batt.pct', label: tr('Charge', '电量'), color: GREEN, unit: '%', fmt: (v) => `${(v * 100).toFixed(1)}%` },
    ], height: 200 },
    { title: tr('Charge rate', '充放电功率'), series: [
      { name: 'batt.rate_w', label: tr('Rate', '功率'), color: AMBER, unit: 'W', fmt: (v) => `${v.toFixed(1)} W` },
    ], height: 160 },
  ],
  }
}

// Labels and colors the by-core-type series with the machine's real core types (P/E, S/P, S/P/E).
// The series names are fixed: p_* = perflevel0 (fastest), e_* = perflevel1, l2_* = perflevel2
// (chips with three levels only).
function cpuBlocks(blocks: ChartBlock[], device: DeviceInfo | undefined): ChartBlock[] {
  const groups = coreGroups(device, 0)
  const lvl = (n: number) => groups.find((g) => g.level === n)
  const relabel = (sr: SeriesDef): SeriesDef | null => {
    const m = /^cpu\.(p|e|l2)_residency$|^cpu\.freq_(p|e|l2)_mhz$/.exec(sr.name)
    if (!m) return sr
    const key = m[1] ?? m[2]
    const g = lvl(key === 'p' ? 0 : key === 'e' ? 1 : 2)
    // No cores at this level on this machine: drop the series. With an unknown topology,
    // keep the first two levels with their default labels.
    if (!g) return groups.length || key === 'l2' ? null : sr
    return { ...sr, label: `${g.label} ${tr('cores', '核')}`, color: coreStyle(g.label).color }
  }
  return blocks.map((b) => ({
    ...b,
    series: b.series.map(relabel).filter((x): x is SeriesDef => x != null),
  }))
}

const cardTitles = (): Record<string, string> => ({
  cpu: 'CPU', mem: tr('Unified memory', '统一内存'), gpu: 'GPU', temp: tr('Temperature', '温度'), power: tr('Power', '功耗'),
  net: tr('Network', '网络'), battery: tr('Battery', '电池'), fan: tr('Fans', '风扇'), proc: tr('Processes', '进程'),
})

function makePlugins(annotations: Annotation[], from: number, to: number, onZoom: (from: number, to: number) => void): uPlot.Plugin[] {
  return [
    {
      hooks: {
      draw: (u: uPlot) => {
        const { ctx, bbox, scales } = u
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
              ctx.fillStyle = palette().blue
              ctx.beginPath()
              ctx.arc(px, bbox.top + 4, 3, 0, Math.PI * 2)
              ctx.fill()
            }
          }
          ctx.restore()
        }
      },
      // Every x-scale change is written back to the top bar's time range. It must be a hook:
      // drag zoom goes through uPlot's internal _setScale, which a patched setScale would miss.
      setScale: (u: uPlot) => {
        const s = u.scales.x
        if (s && s.min != null && s.max != null) onZoom(s.min, s.max)
      },
      },
    },
  ]
}

function ChartBlockView({ block, from, to, annotations, onZoom, onAddPoint, onAddRegion }: {
  block: ChartBlock
  from: number
  to: number
  annotations: Annotation[]
  onZoom: (from: number, to: number) => void
  onAddPoint: (ts: number) => void
  onAddRegion: (from: number, to: number) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)
  const [data, setData] = useState<Record<string, [number, number][]>>({})
  const [width, setWidth] = useState(800)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    const names = block.series.map((s) => s.name)
    api.history(names, from, to)
      .then((r) => { if (!cancelled) setData(r.series) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [from, to, block.series.map((s) => s.name).join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = wrapRef.current
    if (!el || block.series.length === 0) return
    const plotSeries = block.series.map((s) => ({ key: s.name, label: s.label, color: s.color, fmt: s.fmt, dash: s.dash }))
    const xs: number[][] = [[]]
    const ys: (number | null | undefined)[][] = plotSeries.map(() => [])
    // x is the union of every series' timestamps; each series is aligned to it (uPlot needs equal lengths)
    const allTs = new Set<number>()
    // No line across missing data: each series finds its own gaps from its sample interval and
    // gets a null at a timestamp added in the middle of each gap. For uPlot, null breaks the line;
    // undefined means only that this series has no value at this timestamp, and the line continues.
    const breaks: Set<number>[] = plotSeries.map(() => new Set<number>())
    plotSeries.forEach((ps, si) => {
      const rows = (data[ps.key] ?? []).filter(([, v]) => v != null && isFinite(v))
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
      const m = new Map((data[plotSeries[si].key] ?? []).filter(([, v]) => v != null && isFinite(v)).map(([t, v]) => [t, v]))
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
          points: { size: 5, fill: (_u, seriesIdx) => plotSeries[seriesIdx - 1]?.color ?? palette().green },
        },
        scales: {
          // x is fixed to the selected window [from, to]: missing data leaves a blank, and the
          // data that exists is not stretched to the full width
          x: { time: true, min: from, max: to },
          y: {
            auto: true,
            range: block.percentAxis ? [0, 100] : block.zeroBase
              // Start at 0 and pad the top only (all-zero data → [0, 1])
              ? (_self, _initMin, initMax) => { const pad = initMax * 0.08 || 1; return [0, initMax + pad] }
              : (_self, initMin, initMax) => { const pad = (initMax - initMin) * 0.08 || 1; return [initMin - pad, initMax + pad] },
          },
        },
        axes: [
          {
            stroke: palette().text2, grid: { stroke: palette().grid, width: 1 }, ticks: { stroke: palette().grid, width: 1 },
            // The minimum tick spacing follows the label width, or time labels overlap on a narrow screen
            space: multiDay ? 84 : narrow ? 50 : 90,
            values: (_u, values) => values.map((v) => {
              if (v == null || isNaN(v)) return ''
              const d = new Date(v * 1000)
              const p2 = (n: number) => String(n).padStart(2, '0')
              if (multiDay) return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:00`
              // "10:01:00 PM" does not fit a phone width: use 24-hour time and drop the seconds on whole minutes
              if (narrow) return `${p2(d.getHours())}:${p2(d.getMinutes())}${d.getSeconds() ? `:${p2(d.getSeconds())}` : ''}`
              return d.toLocaleTimeString(tr('en-US', 'zh-CN'))
            }),
          },
          {
            stroke: palette().text2, grid: { stroke: palette().grid, width: 1 }, ticks: { stroke: palette().grid, width: 1 },
            ...(block.percentAxis ? { splits: [0, 20, 40, 60, 80, 100] } : {}),
            // uPlot passes null ticks for degenerate or empty data
            values: (_u, values) => values.map((v) => (v == null || isNaN(v) ? '' : block.percentAxis ? `${v}%` : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)))),
          },
        ],
        series: [
          {}, // x
          ...plotSeries.map((ps) => ({
            label: ps.label,
            stroke: ps.color,
            width: 2,
            dash: ps.dash,
            fill: alpha(ps.color, 0.12),
            spanGaps: false,
            points: { show: false },
            value: (_u: uPlot, v: number) => (v == null || isNaN(v) ? '—' : ps.fmt(v)),
          })),
        ],
        legend: { show: false },
      },
      uplotData as uPlot.AlignedData,
      el, // parent: without it uPlot builds its DOM in a detached div and the wrapper stays empty
    )
    plotRef.current = u

    // Double-click resets to the whole window
    const dbl = () => { u.setScale('x', { min: from, max: to }) }
    el.addEventListener('dblclick', dbl)

    // ⌘/Ctrl-click adds a point annotation; ⌘/Ctrl-drag adds a region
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

    // Shift-drag pans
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
  }, [data, width, block, from, to, annotations])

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

export function ExpandedView() {
  const { expanded, setExpanded, timeMode, setTimeMode, annotations, setAnnotations, snapshot, config } = useStore()
  const language = config?.language
  // In-page annotation input: window.prompt is not available in WKWebView / Tauri
  const [prompt, setPrompt] = useState<{ a: number; b: number | null; text: string } | null>(null)
  // Close: play the exit animation, then unmount
  const [closing, setClosing] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  const close = () => {
    if (closing) return
    setClosing(true)
    window.setTimeout(() => { setClosing(false); setExpanded(null) }, 150)
  }
  // Open: grow from the position of the clicked card
  useLayoutEffect(() => {
    const modal = modalRef.current
    if (!expanded || !modal) return
    const card = document.querySelector(`.card[data-card="${CSS.escape(expanded)}"]`)
    if (!card) return
    const c = card.getBoundingClientRect(), m = modal.getBoundingClientRect()
    modal.style.transformOrigin = `${c.left + c.width / 2 - m.left}px ${c.top + c.height / 2 - m.top}px`
  }, [expanded])
  const { from, to } = useMemo(() => currentRange(timeMode), [timeMode, expanded])

  // Hooks must come before the early return below (React error #310)
  useEffect(() => {
    if (!expanded) return
    api.annotations(from - 86400, to + 86400).then(setAnnotations).catch(() => {})
  }, [expanded, from, to, setAnnotations])

  // useMemo keeps the identity stable: a new array on each render would rerun ChartBlockView's
  // build effect (annotations is a dependency) and rebuild uPlot
  const inRange = useMemo(() => annotations.filter((a) => a.ts >= from - 1 && a.ts <= to + 1), [annotations, from, to])
  const fanKey = snapshot?.fans.map(f => f.name).join(',')
  const fanBlocks = useMemo<ChartBlock[]>(() => [{
    title: tr('Fans', '风扇'), height: 180, zeroBase: true,
    series: fanSeries(snapshot?.fans ?? []).map(line => ({ ...line, unit: 'rpm', fmt: fmtRpm })),
  }], [fanKey, language])
  const charts = useMemo(chartDefinitions, [language])
  // The chart definitions must keep their identity too: the build effect depends on block, so a
  // new object on each render would destroy and rebuild every uPlot on each 1 Hz snapshot, and a
  // selection in progress would be lost.
  const coreKey = JSON.stringify(snapshot?.device?.core_types ?? snapshot?.device?.cores ?? null)
  const cpuChartBlocks = useMemo(() => cpuBlocks(charts.cpu, snapshot?.device), [charts, coreKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // An expanded disk card (id = disk-<bsd>) shows that disk's I/O chart, SMART table and capacity
  const diskMatch = expanded?.startsWith('disk-') ? expanded.slice(5) : null
  const diskBlocks = useMemo<ChartBlock[]>(() => diskMatch ? [{
    title: tr('Read / write', '读写速率'),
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
  // Series to export: every chart series of this card, with a fallback for cards without charts
  const exportNames = (() => {
    const names = blocks.flatMap((b) => b.series.map((s) => s.name))
    if (expanded === 'proc') return ['cpu.proc_count', 'cpu.util']
    if (diskMatch) return names.length ? names : ['disk.read_mbs', 'disk.write_mbs']
    return [...new Set(names)]
  })()

  const onZoom = (f: number, t: number) => {
    const nf = Math.floor(f), nt = Math.floor(t)
    // Do not set an unchanged value: uPlot fires the setScale hook on every init, so an
    // unconditional set would loop rendering forever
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
              block={b} from={from} to={to} annotations={inRange}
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
        {/* Annotations are marked on charts: a view without charts (processes) lists none */}
        {blocks.length > 0 && inRange.length > 0 && (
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
        {blocks.length > 0 && (
          <div className="hint pointer-hint">{tr('Drag to zoom · Double-click to reset · ⌘-click to annotate, ⌘-drag to mark a range', '拖拽缩放 · 双击还原 · ⌘ 点击加注释，⌘ 拖拽标记区间')}</div>
        )}
      </div>
    </div>
  )
}
function ProcessTable() {
  const { snapshot } = useStore()
  const procs = snapshot?.processes ?? []
  if (!procs.length) return <div className="hint" style={{ marginTop: 12 }}>{tr('No data yet', '暂无数据')}</div>
  return (
    <div className="proc-table-wrap" style={{ marginTop: 12 }}>
      <div className="section-title">{tr(`Top ${procs.length} processes`, `占用最高的 ${procs.length} 个进程`)}</div>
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
      <div className="section-title">{tr('Network interfaces', '各网络接口')}</div>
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
