// 卡片展开视图（DESIGN §6：uPlot 范围图 — 拖拽 zoom/双击缩小/平移、共享 crosshair tooltip、
// legend min/max/mean、阈值线、annotations 垂直线/区域、zoom 回写顶栏时间范围、
// 不同量纲用共享 x 轴的 stacked small multiples，不做双轴）。
import { useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { api } from '../api'
import { currentRange, useStore } from '../store'
import type { Annotation } from '../types'
import { Heatmap } from './Heatmap'
import { Timeline } from './Timeline'

const GREEN = '#10b981'
const AMBER = '#d97706'
const BLUE = '#3b82f6'
const RED = '#ef4444'

interface SeriesDef {
  name: string       // API series 名
  label: string
  color: string
  unit: string
  fmt: (v: number) => string
}

interface ChartBlock {
  title: string
  series: SeriesDef[]
  height: number
  threshold?: number | null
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

const CARD_CHARTS: Record<string, ChartBlock[]> = {
  cpu: [
    { title: '利用率', series: [{ name: 'cpu.util', label: 'CPU', color: GREEN, unit: '%', fmt: fmtPct }], height: 180 },
    { title: '温度 / package 功耗', series: [
      { name: 'cpu.temp_c', label: '温度', color: AMBER, unit: '°C', fmt: fmtC },
      { name: 'cpu.package_w', label: 'package', color: GREEN, unit: 'W', fmt: fmtW },
    ], height: 200, threshold: 95 },
    { title: 'P/E 集群 residency（推导）', series: [
      { name: 'cpu.p_residency', label: 'P 集群', color: GREEN, unit: '%', fmt: fmtPct },
      { name: 'cpu.e_residency', label: 'E 集群', color: BLUE, unit: '%', fmt: fmtPct },
    ], height: 160 },
    { title: '负载平均（getloadavg）', series: [
      { name: 'cpu.load1', label: '1min', color: GREEN, unit: '', fmt: fmtLoad },
      { name: 'cpu.load5', label: '5min', color: AMBER, unit: '', fmt: fmtLoad },
      { name: 'cpu.load15', label: '15min', color: BLUE, unit: '', fmt: fmtLoad },
    ], height: 160 },
    { title: '集群频率（powermetrics，需 sudo）', series: [
      { name: 'cpu.freq_p_mhz', label: 'P 集群', color: GREEN, unit: 'GHz', fmt: fmtMhz },
      { name: 'cpu.freq_e_mhz', label: 'E 集群', color: BLUE, unit: 'GHz', fmt: fmtMhz },
    ], height: 160 },
  ],
  mem: [
    { title: '内存', series: [
      { name: 'mem.used_gb', label: 'used', color: GREEN, unit: 'GB', fmt: fmtGb },
      { name: 'mem.swap_gb', label: 'swap', color: BLUE, unit: 'GB', fmt: fmtGb },
    ], height: 180 },
    { title: '内存分解（GB）', series: [
      { name: 'mem.app_gb', label: 'App', color: GREEN, unit: 'GB', fmt: fmtGb },
      { name: 'mem.wired_gb', label: 'Wired', color: BLUE, unit: 'GB', fmt: fmtGb },
      { name: 'mem.compressed_gb', label: '压缩', color: AMBER, unit: 'GB', fmt: fmtGb },
      { name: 'mem.cache_gb', label: '缓存', color: '#8b5cf6', unit: 'GB', fmt: fmtGb },
    ], height: 180 },
    { title: '换页速率（页/秒）', series: [
      { name: 'mem.pagein_ps', label: 'page-in', color: BLUE, unit: '/s', fmt: (v) => v.toFixed(0) },
      { name: 'mem.pageout_ps', label: 'page-out', color: AMBER, unit: '/s', fmt: (v) => v.toFixed(0) },
    ], height: 140 },
    { title: '内存压力（0 normal / 1 warn / 2 critical）', series: [
      { name: 'mem.pressure', label: 'pressure', color: AMBER, unit: '', fmt: fmtLvl },
    ], height: 120 },
  ],
  temp: [
    { title: 'CPU (tdie max) / GPU (tdev max)', series: [
      { name: 'cpu.temp_c', label: 'CPU', color: AMBER, unit: '°C', fmt: fmtC },
      { name: 'gpu.temp_c', label: 'GPU', color: BLUE, unit: '°C', fmt: fmtC },
    ], height: 220, threshold: 95 },
    { title: '热状态（NSProcessInfo.thermalState）', series: [
      { name: 'thermal', label: 'thermal', color: AMBER, unit: '', fmt: fmtThermal },
    ], height: 120 },
  ],
  power: [
    { title: '功耗（powermetrics，需 sudo）', series: [
      { name: 'cpu.package_w', label: 'CPU', color: GREEN, unit: 'W', fmt: fmtW },
      { name: 'gpu.power_w', label: 'GPU', color: BLUE, unit: 'W', fmt: fmtW },
      { name: 'ane.power_w', label: 'ANE', color: AMBER, unit: 'W', fmt: fmtW },
    ], height: 220, threshold: 150 },
  ],
  gpu: [
    { title: 'GPU 功耗 / 利用率（powermetrics）', series: [
      { name: 'gpu.power_w', label: 'GPU power', color: GREEN, unit: 'W', fmt: fmtW },
      { name: 'gpu.util', label: 'GPU 利用率', color: BLUE, unit: '%', fmt: fmtPct },
      { name: 'gpu.temp_c', label: 'GPU temp (tdev)', color: AMBER, unit: '°C', fmt: fmtC },
    ], height: 220 },
  ],
  ane: [
    { title: 'ANE 功耗', series: [
      { name: 'ane.power_w', label: 'ANE power', color: GREEN, unit: 'W', fmt: fmtW },
    ], height: 180 },
  ],
  disk: [
    { title: '磁盘 IO（聚合）', series: [
      { name: 'disk.read_mbs', label: '读', color: BLUE, unit: 'MB/s', fmt: fmtMbs },
      { name: 'disk.write_mbs', label: '写', color: GREEN, unit: 'MB/s', fmt: fmtMbs },
    ], height: 200 },
    { title: '逐盘 IO（disk0 = 内置 NVMe；disk1 = 第二块/外置）', series: [
      { name: 'disk.d0_read_mbs', label: 'disk0 读', color: BLUE, unit: 'MB/s', fmt: fmtMbs },
      { name: 'disk.d0_write_mbs', label: 'disk0 写', color: GREEN, unit: 'MB/s', fmt: fmtMbs },
      { name: 'disk.d1_read_mbs', label: 'disk1 读', color: AMBER, unit: 'MB/s', fmt: fmtMbs },
      { name: 'disk.d1_write_mbs', label: 'disk1 写', color: '#8b5cf6', unit: 'MB/s', fmt: fmtMbs },
    ], height: 200 },
  ],
  net: [
    { title: '网络（全接口合计；逐接口明细见下表）', series: [
      { name: 'net.rx_mbs', label: '↓ 收', color: BLUE, unit: 'MB/s', fmt: fmtMbs },
      { name: 'net.tx_mbs', label: '↑ 发', color: GREEN, unit: 'MB/s', fmt: fmtMbs },
    ], height: 200 },
  ],
  battery: [
    { title: '电池', series: [
      { name: 'batt.pct', label: '电量', color: GREEN, unit: '%', fmt: (v) => `${(v * 100).toFixed(1)}%` },
      { name: 'batt.charging', label: '充电 (1/0)', color: BLUE, unit: '', fmt: (v) => (v >= 0.5 ? '充电' : '放电') },
    ], height: 200 },
    { title: '健康 / 充放电速率', series: [
      { name: 'batt.health_pct', label: '健康 %', color: GREEN, unit: '%', fmt: (v) => v.toFixed(0) },
      { name: 'batt.rate_w', label: '速率 W', color: AMBER, unit: 'W', fmt: (v) => v.toFixed(1) },
    ], height: 160 },
  ],
  fan: [
    { title: '风扇', series: [
      { name: 'fan.rpm', label: 'RPM', color: GREEN, unit: 'rpm', fmt: fmtRpm },
    ], height: 180 },
  ],
  ssd: [
    { title: 'SSD 温度（最热盘）', series: [
      { name: 'ssd.temp_c', label: '温度', color: AMBER, unit: '°C', fmt: fmtC },
    ], height: 160 },
  ],
}

const CARD_TITLES: Record<string, string> = {
  cpu: 'CPU', mem: '统一内存', gpu: 'GPU', temp: '温度', power: '功耗',
  ane: 'ANE', disk: '磁盘', net: '网络', battery: '电池', fan: '风扇',
  ssd: 'SSD', capacity: '磁盘容量', proc: '进程',
}

// ---- uPlot 阈值线/注释插件 ----

function makePlugins(threshold: number | null, annotations: Annotation[], from: number, to: number, onZoom: (from: number, to: number) => void): uPlot.Plugin[] {
  return [
    {
      hooks: {
      draw: (u: uPlot) => {
        const { ctx, bbox, scales } = u
        // 阈值虚线
        if (threshold != null && scales.y) {
          const py = u.valToPos(threshold, 'y', true)
          if (py >= bbox.top && py <= bbox.top + bbox.height) {
            ctx.save()
            ctx.setLineDash([5, 4])
            ctx.strokeStyle = RED
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.moveTo(bbox.left, py)
            ctx.lineTo(bbox.left + bbox.width, py)
            ctx.stroke()
            ctx.restore()
          }
        }
        // annotations：垂直线 + 区域阴影
        if (annotations.length && scales.x) {
          ctx.save()
          for (const a of annotations) {
            if (a.region_from != null && a.region_to != null) {
              const x1 = u.valToPos(a.region_from, 'x', true)
              const x2 = u.valToPos(a.region_to, 'x', true)
              ctx.fillStyle = 'rgba(59,130,246,0.10)'
              ctx.fillRect(x1, bbox.top, x2 - x1, bbox.height)
              ctx.strokeStyle = 'rgba(59,130,246,0.5)'
              ctx.setLineDash([3, 3])
              ctx.beginPath(); ctx.moveTo(x1, bbox.top); ctx.lineTo(x1, bbox.top + bbox.height); ctx.stroke()
              ctx.beginPath(); ctx.moveTo(x2, bbox.top); ctx.lineTo(x2, bbox.top + bbox.height); ctx.stroke()
              ctx.setLineDash([])
            } else if (a.ts >= from && a.ts <= to) {
              const px = u.valToPos(a.ts, 'x', true)
              ctx.strokeStyle = a.kind === 'alert' ? RED : BLUE
              ctx.lineWidth = 1
              ctx.setLineDash(a.kind === 'alert' ? [] : [4, 3])
              ctx.beginPath()
              ctx.moveTo(px, bbox.top)
              ctx.lineTo(px, bbox.top + bbox.height)
              ctx.stroke()
              ctx.setLineDash([])
              // 顶部小圆点
              ctx.fillStyle = a.kind === 'alert' ? RED : BLUE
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
      plotSeries.push({ key: s.name, label: s.label, color: s.color, fmt: s.fmt, src: data })
      if (compare && prevData) {
        plotSeries.push({ key: `${s.name}__prev`, base: s.name, label: `${s.label} 上一周期`, color: s.color, fmt: s.fmt, dash: [5, 4], src: prevData })
      }
    }
    const xs: number[][] = [[]]
    const ys: number[][] = plotSeries.map(() => [])
    // 用所有序列的时间轴并集；各序列独立对齐到共享轴（uPlot 要求同长或 null 填充）
    const allTs = new Set<number>()
    for (const ps of plotSeries) {
      const key = ps.base ?? ps.key
      for (const [t] of ps.src[key] ?? []) allTs.add(t)
    }
    const tsArr = [...allTs].sort((a, b) => a - b)
    if (tsArr.length === 0) return
    xs[0] = tsArr
    for (let si = 0; si < plotSeries.length; si++) {
      const ps = plotSeries[si]
      const key = ps.base ?? ps.key
      const m = new Map((ps.src[key] ?? []).map(([t, v]) => [t, v]))
      ys[si] = tsArr.map((t) => (m.has(t) ? m.get(t)! : NaN))
    }
    const uplotData = [xs[0], ...ys]
    const u = new uPlot(
      {
        width,
        height: block.height,
        plugins: makePlugins(block.threshold ?? null, annotations, from, to, onZoom),
        cursor: {
          sync: { key: 'vitals-expand' },
          drag: { x: true, y: false, setScale: true },
          points: { size: 5, fill: (self, seriesIdx) => plotSeries[seriesIdx - 1]?.color ?? GREEN },
        },
        scales: {
          // x 轴固定到选中窗口 [from, to]：数据不足时缺失部分留空，而非把现有数据拉伸满宽
          x: { time: true, min: from, max: to },
          y: { auto: true, range: (_self, initMin, initMax) => { const pad = (initMax - initMin) * 0.08 || 1; return [initMin - pad, initMax + pad] } },
        },
        axes: [
          {
            stroke: '#9aa0a6', grid: { stroke: '#232529', width: 1 },
            values: (u2, values) => values.map((v) => {
              if (v == null || isNaN(v)) return ''
              const d = new Date(v * 1000)
              return to - from > 86400
                ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`
                : d.toLocaleTimeString()
            }),
          },
          {
            stroke: '#9aa0a6', grid: { stroke: '#232529', width: 1 },
            // uPlot 对退化/空数据会传 null tick，必须显式挡
            values: (u2, values) => values.map((v) => (v == null || isNaN(v) ? '' : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)))),
          },
        ],
        series: [
          {}, // x
          ...plotSeries.map((ps) => ({
            label: ps.label,
            stroke: ps.color,
            width: ps.dash ? 1.5 : 2,
            dash: ps.dash,
            fill: ps.dash ? undefined : ps.color + '1f',
            spanGaps: true,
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
        <span className="stat" style={{ color: 'var(--text2)' }}>拖拽 zoom · 双击缩小 · Shift+拖拽平移 · Cmd+点击加注释</span>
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
  const { expanded, setExpanded, timeMode, setTimeMode, annotations, setAnnotations, snapshot } = useStore()
  // 应用内注释输入（WKWebView/Tauri 里 window.prompt 不可用）
  const [prompt, setPrompt] = useState<{ a: number; b: number | null; text: string } | null>(null)
  // 时间位移对比（R2.2 追加 D）
  const [compare, setCompare] = useState(false)
  const range = currentRange(timeMode)
  const now = Math.floor(Date.now() / 1000)
  const from = range?.from ?? now - 3600
  const to = range?.to ?? now

  // annotations 拉取（hooks 必须在任何 early return 之前——React #310）
  useEffect(() => {
    if (!expanded) return
    api.annotations(from - 86400, to + 86400).then(setAnnotations).catch(() => {})
  }, [expanded, from, to, setAnnotations])

  // useMemo 稳定 identity：否则每次渲染新数组 → ChartBlockView 创建 effect（deps 含 annotations）重跑 → uPlot 重建
  const inRange = useMemo(() => annotations.filter((a) => a.ts >= from - 1 && a.ts <= to + 1), [annotations, from, to])
  if (!expanded) return null
  // 逐盘卡展开（id = disk-<bsd>）：该盘 IO 图（d0/d1 有历史列）+ 全盘 SMART 表 + 容量
  const diskMatch = expanded.startsWith('disk-') ? expanded.slice(5) : null
  const diskDevices = snapshot?.disk.devices ?? []
  const diskIdx = diskMatch ? diskDevices.findIndex((d) => d.name === diskMatch) : -1
  const blocks: ChartBlock[] = diskMatch
    ? [
        {
          title: `${diskMatch} IO`,
          series:
            diskIdx >= 0 && diskIdx < 2
              ? [
                  { name: `disk.d${diskIdx}_read_mbs`, label: '读', color: BLUE, unit: 'MB/s', fmt: fmtMbs },
                  { name: `disk.d${diskIdx}_write_mbs`, label: '写', color: GREEN, unit: 'MB/s', fmt: fmtMbs },
                ]
              : [],
          height: 200,
        },
      ]
    : CARD_CHARTS[expanded] ?? []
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
    if (timeMode.kind === 'custom' && timeMode.from === nf && timeMode.to === nt) return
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
    const text = prompt.text.trim() || (prompt.b != null ? '区域注释' : '手动注释')
    const tags = prompt.b != null ? ['manual', 'region'] : ['manual']
    await api.addAnnotation(prompt.a, text, tags, prompt.b != null ? prompt.a : null, prompt.b ?? null)
    setAnnotations(await api.annotations(from - 86400, to + 86400))
    setPrompt(null)
  }


  return (
    <div className="modal-backdrop" onClick={() => setExpanded(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="close-row">
          <button className="icon-btn" onClick={() => setExpanded(null)}>✕</button>
        </div>
        <h2>{diskMatch ? `${diskDevices[diskIdx]?.display_name || diskMatch}（${diskMatch}）` : CARD_TITLES[expanded] ?? expanded}</h2>
        <div className="modal-sub">
          {new Date(from * 1000).toLocaleString()} → {new Date(to * 1000).toLocaleString()}
          {timeMode.kind === 'live' && '（默认 1h，选顶栏预设可切换）'}
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
            <button className={`chip ${compare ? 'on' : ''}`} onClick={() => setCompare((v) => !v)}>对比上一周期</button>
            {exportNames.length > 0 && (<>
              <a className="chip" href={api.exportUrl(exportNames, from, to, 'csv', `vitals-${expanded}.csv`)}>导出 CSV</a>
              <a className="chip" href={api.exportUrl(exportNames, from, to, 'json', `vitals-${expanded}.json`)}>导出 JSON</a>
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
        {expanded === 'mem' && <Timeline kind="pressure" from={from} to={to} />}
        {expanded === 'battery' && <Timeline kind="battery" from={from} to={to} />}

        {expanded === 'proc' && <ProcessTable />}
        {expanded === 'net' && <NetIfaceTable />}
        {(diskMatch || expanded === 'ssd') && <SsdTable />}
        {diskMatch && diskIdx >= 0 && <DiskCapacityInfo dev={diskDevices[diskIdx]} />}
        {!diskMatch && expanded === 'capacity' && <CapacityInfo />}

        {prompt && (
          <div className="prompt-overlay" onClick={() => setPrompt(null)}>
            <div className="prompt-box" onClick={(e) => e.stopPropagation()}>
              <div className="section-title">{prompt.b != null ? '区域注释' : '点注释'}</div>
              <input
                autoFocus
                value={prompt.text}
                onChange={(e) => setPrompt({ ...prompt, text: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') submitPrompt(); if (e.key === 'Escape') setPrompt(null) }}
                placeholder={prompt.b != null ? '如：一次编译会话' : '注释内容'}
              />
              <div className="prompt-actions">
                <button className="icon-btn" onClick={() => setPrompt(null)}>取消</button>
                <button className="icon-btn primary" onClick={submitPrompt}>添加</button>
              </div>
            </div>
          </div>
        )}
        {inRange.length > 0 && (
          <div className="annot-list">
            <div className="section-title">注释（{inRange.length}）</div>
            {inRange.map((a) => (
              <div className="annot" key={a.id}>
                <span className="ts">{new Date(a.ts * 1000).toLocaleString()}</span>
                <span className={a.kind === 'alert' ? 'kind-alert' : ''}>{a.kind === 'alert' ? '⚠ ' : ''}{a.text}</span>
                {a.region_from != null && a.region_to != null && (
                  <span style={{ color: 'var(--text2)' }}>
                    [{new Date(a.region_from * 1000).toLocaleTimeString()}–{new Date(a.region_to * 1000).toLocaleTimeString()}]
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="hint">告警触发/恢复会自动写入注释（垂直线标记）。Cmd+点击图表加点，Cmd+拖拽加区域。</div>
      </div>
    </div>
  )
}
// ---- R2.2：进程 Top 表 / SSD 逐盘表 / 容量信息 ----

function ProcessTable() {
  const { snapshot } = useStore()
  const procs = snapshot?.processes ?? []
  if (!procs.length) return <div className="hint" style={{ marginTop: 12 }}>暂无进程数据（proc 采集器 2s 节流）</div>
  return (
    <div className="proc-table-wrap" style={{ marginTop: 12 }}>
      <div className="section-title">进程 Top {procs.length}（proc_pid_rusage，2s 刷新）</div>
      <table className="proc-table">
        <thead>
          <tr><th>PID</th><th>名称</th><th>CPU %</th><th>内存 MB</th><th>读 MB/s</th><th>写 MB/s</th></tr>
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
  if (!rows.length) return <div className="hint" style={{ marginTop: 12 }}>暂无接口数据</div>
  return (
    <div className="proc-table-wrap" style={{ marginTop: 12 }}>
      <div className="section-title">逐接口（if_data 计数差分，按流量排序）</div>
      <table className="proc-table">
        <thead>
          <tr><th>接口</th><th>↓ MB/s</th><th>↑ MB/s</th><th>错/秒</th><th>丢/秒</th></tr>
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

function SsdTable() {
  const { snapshot } = useStore()
  const ssds = snapshot?.ssds ?? []
  if (!ssds.length) return <div className="hint" style={{ marginTop: 12 }}>无 SSD SMART 数据（需 smartmontools：brew install smartmontools）</div>
  const healthColor = (s: (typeof ssds)[0]) => {
    const used = s.pct_used ?? 0
    if (used >= 90 || (s.critical_warning ?? 0) !== 0 || (s.media_errors ?? 0) > 0) return 'var(--red)'
    if (used >= 50) return 'var(--amber)'
    return 'var(--green)'
  }
  return (
    <div className="proc-table-wrap" style={{ marginTop: 12 }}>
      <div className="section-title">逐盘 SMART（smartctl -j，60s 刷新）</div>
      <table className="proc-table">
        <thead>
          <tr><th>盘</th><th>型号</th><th>温度</th><th>健康</th><th>已写 TB</th><th>已读 TB</th><th>通电 h</th><th>介质错误</th><th>自评</th></tr>
        </thead>
        <tbody>
          {ssds.map((s) => (
            <tr key={s.bsd}>
              <td>{s.bsd}</td>
              <td className="proc-name" title={`${s.serial} · fw ${s.fw}`}>{s.model}</td>
              <td>{s.temp_c != null ? `${s.temp_c.toFixed(0)} °C` : '—'}</td>
              <td style={{ color: healthColor(s) }}>{s.pct_used != null ? `${(100 - s.pct_used).toFixed(0)}%` : '—'}</td>
              <td>{s.tb_written != null ? s.tb_written.toFixed(1) : '—'}</td>
              <td>{s.tb_read != null ? s.tb_read.toFixed(1) : '—'}</td>
              <td>{s.poh != null ? s.poh.toFixed(0) : '—'}</td>
              <td>{s.media_errors != null ? s.media_errors.toFixed(0) : '—'}</td>
              <td>{s.overall}</td>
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
      <div className="section-title">根卷容量（statfs "/"）</div>
      <div className="kv"><span className="k">总容量</span><span className="v">{d.storage_total_gb.toFixed(0)} GB</span></div>
      <div className="kv"><span className="k">已用</span><span className="v">{used.toFixed(0)} GB（{((used / d.storage_total_gb) * 100).toFixed(1)}%）</span></div>
      <div className="kv"><span className="k">可用</span><span className="v">{(d.storage_free_gb ?? 0).toFixed(0)} GB</span></div>
      <div className="hint">容量历史不入 SQLite（每日快照未建）；IO 历史见磁盘卡展开。</div>
    </div>
  )
}

/// 逐盘容量（展开视图）：IOMedia Size + 根卷 used/free（仅内置盘有）
function DiskCapacityInfo({ dev }: { dev: { name: string; size_gb?: number; vol_used_gb?: number | null; vol_free_gb?: number | null } }) {
  const size = dev.size_gb ?? 0
  return (
    <div style={{ marginTop: 12 }}>
      <div className="section-title">容量（{dev.name}）</div>
      {size > 0 ? (
        <>
          <div className="kv"><span className="k">整盘容量</span><span className="v">{size >= 1000 ? `${(size / 1000).toFixed(2)} TB` : `${size.toFixed(0)} GB`}</span></div>
          {dev.vol_used_gb != null && dev.vol_free_gb != null && (
            <>
              <div className="kv"><span className="k">根卷已用</span><span className="v">{dev.vol_used_gb.toFixed(0)} GB（{((dev.vol_used_gb / size) * 100).toFixed(1)}%）</span></div>
              <div className="kv"><span className="k">根卷可用</span><span className="v">{dev.vol_free_gb.toFixed(0)} GB</span></div>
            </>
          )}
        </>
      ) : (
        <div className="hint">容量未知（IOMedia 无 Size 属性）</div>
      )}
    </div>
  )
}
