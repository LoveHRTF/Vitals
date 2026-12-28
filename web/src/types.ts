// 与 vitalsd API 对齐的类型（server/src/types.rs）

export interface DeviceInfo {
  model: string
  chip: string
  cores: { p: number; e: number }
  ram_gb: number
  os: string
  uptime_s: number
  serial?: string
  computer_name?: string
  os_build?: string
  storage_total_gb?: number
  storage_free_gb?: number
  display_w?: number
  display_h?: number
}

export interface CpuMetrics {
  util: number
  per_core: number[]
  p_residency: number
  e_residency: number
  package_w: number | null
  temp_c: number | null
}

export interface GpuMetrics { util: number | null; power_w: number | null; temp_c: number | null }
export interface AneMetrics { util: number | null; power_w: number | null }
export interface MemMetrics {
  used_gb: number; total_gb: number; pressure: string; swap_gb: number
  compressed_gb: number; wired_gb: number
}
export interface DiskMetrics { read_mbs: number; write_mbs: number }
export interface IfaceMetrics { rx_mbs: number; tx_mbs: number }
export interface BattMetrics {
  pct: number | null; charging: boolean; cycle_count: number | null
  temperature_c: number | null; present: boolean
}
export interface FanMetrics { name: string; rpm: number; inferred?: boolean }
export interface TempSensor { name: string; temp_c: number; group: string }
export interface SelfMetrics { cpu_pct: number; rss_mb: number }
export interface CollectorDiag { name: string; status: string; detail: string }

export interface HistoryBlock {
  window_s: number
  step_s: number
  series: Record<string, number[]>
}

export interface Snapshot {
  ts: string
  ts_ms: number
  device: DeviceInfo
  cpu: CpuMetrics
  gpu: GpuMetrics
  ane: AneMetrics
  mem: MemMetrics
  disk: DiskMetrics
  net: Record<string, IfaceMetrics>
  battery: BattMetrics | null
  fans: FanMetrics[]
  temps: TempSensor[]
  selfmon: SelfMetrics
  collectors: CollectorDiag[]
  history: HistoryBlock | null
}

export type Frame = Omit<Snapshot, 'device' | 'collectors' | 'history'>

export interface Annotation {
  id: number
  ts: number
  text: string
  tags: string[]
  region_from: number | null
  region_to: number | null
  kind: string
}

export interface AlertEvent {
  ts: number
  metric: string
  level: number
  value: number
  message: string
}

export interface ConfigResponse {
  build?: string
  port: number
  lan_enabled: boolean
  token: string
  powermetrics_enabled: boolean
  thresholds: { temp_c: number; package_w: number }
  autostart: boolean
  lan_url: string
  mdns_name: string
  running: boolean
  started_ms: number
}

export interface HubHost {
  host_id: string
  name: string
  last_seen: number
  device: DeviceInfo
}

export interface HistoryResponse {
  step_s: number
  series: Record<string, [number, number][]>
}

// 时间模式：live = WS 推流 + ring sparkline；preset/custom = /api/v1/history 范围图
export type TimeMode =
  | { kind: 'live' }
  | { kind: 'preset'; seconds: number; label: string }
  | { kind: 'custom'; from: number; to: number }

export const PRESETS: { label: string; seconds: number }[] = [
  { label: '5m', seconds: 300 },
  { label: '15m', seconds: 900 },
  { label: '1h', seconds: 3600 },
  { label: '6h', seconds: 21600 },
  { label: '24h', seconds: 86400 },
  { label: '7d', seconds: 604800 },
  { label: '30d', seconds: 2592000 },
]