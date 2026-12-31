// 附加指标卡能选的全部指标：名字、单位、分组、怎么显示。设置页的选择器和主界面的卡片共用这一张表。
// id 就是服务端的序列名（/api/v1/history?series=…）。
import type { Snapshot } from './types'

export type SeriesGroup = 'cpu' | 'gpu' | 'mem' | 'disk' | 'net' | 'power' | 'temp' | 'fan' | 'batt' | 'sys'

export interface SeriesInfo {
  id: string
  en: string
  zh: string
  group: SeriesGroup
  unit?: string
  /** 显示前乘的系数（利用率在服务端是 0–1） */
  scale?: number
  /** 小数位数；缺省按数值大小定 */
  digits?: number
  /** 纵轴固定范围（百分比类） */
  domain?: [number, number]
  /** 状态类指标：数值 → 文字 */
  states?: [string, string][]
  /** 服务端序列按核心层级命名（p = 第 0 级，e = 第 1 级，l2 = 第 2 级），名字按本机的核心类型现取 */
  level?: number
}

export const SERIES_GROUPS: [SeriesGroup, string, string][] = [
  ['cpu', 'CPU', 'CPU'],
  ['gpu', 'GPU and Neural Engine', 'GPU 与神经引擎'],
  ['mem', 'Memory', '内存'],
  ['disk', 'Disk', '硬盘'],
  ['net', 'Network', '网络'],
  ['power', 'Power', '功耗'],
  ['temp', 'Temperature', '温度'],
  ['fan', 'Fans', '风扇'],
  ['batt', 'Battery', '电池'],
  ['sys', 'System', '系统'],
]

const PCT = { unit: '%', digits: 0, domain: [0, 100] as [number, number] }

export const SERIES: SeriesInfo[] = [
  { id: 'cpu.util', en: 'CPU utilization', zh: 'CPU 利用率', group: 'cpu', scale: 100, ...PCT },
  { id: 'cpu.p_residency', en: 'cores utilization', zh: '核利用率', group: 'cpu', scale: 100, level: 0, ...PCT },
  { id: 'cpu.e_residency', en: 'cores utilization', zh: '核利用率', group: 'cpu', scale: 100, level: 1, ...PCT },
  { id: 'cpu.l2_residency', en: 'cores utilization', zh: '核利用率', group: 'cpu', scale: 100, level: 2, ...PCT },
  { id: 'cpu.freq_p_mhz', en: 'cores frequency', zh: '核频率', group: 'cpu', unit: 'MHz', digits: 0, level: 0 },
  { id: 'cpu.freq_e_mhz', en: 'cores frequency', zh: '核频率', group: 'cpu', unit: 'MHz', digits: 0, level: 1 },
  { id: 'cpu.freq_l2_mhz', en: 'cores frequency', zh: '核频率', group: 'cpu', unit: 'MHz', digits: 0, level: 2 },
  { id: 'cpu.load1', en: 'Load average (1 min)', zh: '平均负载（1 分钟）', group: 'cpu', digits: 2 },
  { id: 'cpu.load5', en: 'Load average (5 min)', zh: '平均负载（5 分钟）', group: 'cpu', digits: 2 },
  { id: 'cpu.load15', en: 'Load average (15 min)', zh: '平均负载（15 分钟）', group: 'cpu', digits: 2 },
  { id: 'cpu.proc_count', en: 'Processes', zh: '进程数', group: 'cpu', digits: 0 },
  { id: 'cpu.thread_count', en: 'Threads', zh: '线程数', group: 'cpu', digits: 0 },
  { id: 'cpu.throttled', en: 'CPU throttling', zh: 'CPU 降频', group: 'cpu', states: [['No', '否'], ['Yes', '是']] },

  { id: 'gpu.util', en: 'GPU utilization', zh: 'GPU 利用率', group: 'gpu', ...PCT },
  { id: 'ane.util', en: 'Neural Engine utilization', zh: '神经引擎利用率', group: 'gpu', ...PCT },

  { id: 'mem.used_gb', en: 'Memory used', zh: '已用内存', group: 'mem', unit: 'GB', digits: 1 },
  { id: 'mem.app_gb', en: 'App memory', zh: 'App 内存', group: 'mem', unit: 'GB', digits: 1 },
  { id: 'mem.wired_gb', en: 'Wired memory', zh: '联动内存', group: 'mem', unit: 'GB', digits: 1 },
  { id: 'mem.compressed_gb', en: 'Compressed memory', zh: '已压缩内存', group: 'mem', unit: 'GB', digits: 1 },
  { id: 'mem.cache_gb', en: 'Cached files', zh: '缓存文件', group: 'mem', unit: 'GB', digits: 1 },
  { id: 'mem.purgeable_gb', en: 'Purgeable memory', zh: '可清除内存', group: 'mem', unit: 'GB', digits: 2 },
  { id: 'mem.swap_gb', en: 'Swap used', zh: '已用交换空间', group: 'mem', unit: 'GB', digits: 2 },
  { id: 'mem.pressure', en: 'Memory pressure', zh: '内存压力', group: 'mem', states: [['Normal', '正常'], ['Warning', '警告'], ['Critical', '严重']] },
  { id: 'mem.pagein_ps', en: 'Page-ins', zh: '页面换入', group: 'mem', unit: '/s', digits: 0 },
  { id: 'mem.pageout_ps', en: 'Page-outs', zh: '页面换出', group: 'mem', unit: '/s', digits: 0 },

  { id: 'disk.read_mbs', en: 'Disk read', zh: '硬盘读取', group: 'disk', unit: 'MB/s', digits: 1 },
  { id: 'disk.write_mbs', en: 'Disk write', zh: '硬盘写入', group: 'disk', unit: 'MB/s', digits: 1 },
  { id: 'ssd.pct_used', en: 'SSD wear', zh: '固态硬盘磨损', group: 'disk', ...PCT },

  { id: 'net.rx_mbs', en: 'Download', zh: '下载', group: 'net', unit: 'MB/s', digits: 2 },
  { id: 'net.tx_mbs', en: 'Upload', zh: '上传', group: 'net', unit: 'MB/s', digits: 2 },

  { id: 'power.board_w', en: 'System power', zh: '整机功耗', group: 'power', unit: 'W', digits: 1 },
  { id: 'power.total_w', en: 'Chip power', zh: '芯片功耗', group: 'power', unit: 'W', digits: 1 },
  { id: 'cpu.package_w', en: 'CPU power', zh: 'CPU 功耗', group: 'power', unit: 'W', digits: 1 },
  { id: 'gpu.power_w', en: 'GPU power', zh: 'GPU 功耗', group: 'power', unit: 'W', digits: 1 },
  { id: 'ane.power_w', en: 'Neural Engine power', zh: '神经引擎功耗', group: 'power', unit: 'W', digits: 2 },

  { id: 'cpu.temp_c', en: 'CPU temperature', zh: 'CPU 温度', group: 'temp', unit: '°C', digits: 0 },
  { id: 'gpu.temp_c', en: 'GPU temperature', zh: 'GPU 温度', group: 'temp', unit: '°C', digits: 0 },
  { id: 'ssd.temp_c', en: 'SSD temperature', zh: '固态硬盘温度', group: 'temp', unit: '°C', digits: 0 },
  { id: 'thermal', en: 'Thermal pressure', zh: '热压力', group: 'temp', states: [['Nominal', '正常'], ['Fair', '轻微'], ['Serious', '严重'], ['Critical', '危急']] },

  { id: 'batt.pct', en: 'Battery charge', zh: '电池电量', group: 'batt', ...PCT },
  { id: 'batt.health_pct', en: 'Battery health', zh: '电池健康度', group: 'batt', ...PCT },
  { id: 'batt.rate_w', en: 'Battery power', zh: '电池功率', group: 'batt', unit: 'W', digits: 1 },
  { id: 'batt.charging', en: 'Charging', zh: '充电中', group: 'batt', states: [['No', '否'], ['Yes', '是']] },

  { id: 'self.cpu_pct', en: 'Vitals CPU', zh: 'Vitals 占用 CPU', group: 'sys', unit: '%', digits: 2 },
  { id: 'self.rss_mb', en: 'Vitals memory', zh: 'Vitals 占用内存', group: 'sys', unit: 'MB', digits: 0 },
]

const BY_ID = new Map(SERIES.map((s) => [s.id, s]))

/** "fan.2.rpm" → 2；"fan.rpm"（老名字，第一把风扇）→ 0 */
export function fanIndexOf(id: string): number | null {
  if (id === 'fan.rpm') return 0
  const m = /^fan\.(\d)\.rpm$/.exec(id)
  return m ? Number(m[1]) : null
}

export function seriesInfo(id: string): SeriesInfo | null {
  const known = BY_ID.get(id)
  if (known) return known
  const fan = fanIndexOf(id)
  if (fan != null) return { id, en: `Fan ${fan + 1} speed`, zh: `风扇 ${fan + 1} 转速`, group: 'fan', unit: 'RPM', digits: 0 }
  return null
}

type Device = Snapshot['device'] | undefined

/** 显示用的名字。按核心层级命名的指标换成本机的叫法（Super / Performance / Efficiency） */
export function seriesLabel(info: SeriesInfo, device: Device, zh: boolean): string {
  if (info.level == null) return zh ? info.zh : info.en
  const types = device?.core_types ?? []
  const type = types.find((t) => t.level === info.level)
  const name = type ? (zh ? `${type.label} ` : `${type.name} `) : info.level === 0 ? 'P ' : info.level === 1 ? 'E ' : 'L2 '
  return name + (zh ? info.zh : info.en)
}

/** 本机有没有这项指标对应的硬件（没有的不列出来，选过的也不出卡） */
export function seriesAvailable(id: string, snapshot: Snapshot | null | undefined): boolean {
  if (!snapshot) return true
  const fan = fanIndexOf(id)
  if (fan != null) return snapshot.fans.some((f) => f.name === `Fan ${fan}`)
  if (id.startsWith('batt.')) return snapshot.battery != null
  const info = BY_ID.get(id)
  if (info?.level != null) {
    const types = snapshot.device.core_types ?? []
    return types.length ? types.some((t) => t.level === info.level) : info.level < 2
  }
  return true
}

/** 设置页列出来的全部选项：固定的那些，加上每把风扇一项 */
export function seriesOptions(snapshot: Snapshot | null | undefined): SeriesInfo[] {
  const fans = (snapshot?.fans ?? [])
    .map((f) => /^Fan (\d)$/.exec(f.name)?.[1])
    .filter((n): n is string => n != null)
    // 第一把风扇沿用老名字 fan.rpm（以前选过的配置继续有效）
    .map((n) => seriesInfo(n === '0' ? 'fan.rpm' : `fan.${n}.rpm`)!)
  return [...SERIES, ...fans].filter((s) => seriesAvailable(s.id, snapshot))
}

/** 卡片上的大数字和单位 */
export function seriesValue(info: SeriesInfo, raw: number | null | undefined, zh: boolean): { value: string | null; unit?: string } {
  if (raw == null || !isFinite(raw)) return { value: null }
  if (info.states) {
    const s = info.states[Math.max(0, Math.min(info.states.length - 1, Math.round(raw)))]
    return { value: zh ? s[1] : s[0] }
  }
  const v = raw * (info.scale ?? 1)
  const digits = info.digits ?? (Math.abs(v) >= 100 ? 0 : 2)
  return { value: v.toFixed(digits), unit: info.unit }
}
