// Types of the vitalsd API; they mirror server/src/types.rs
export type Language = 'en' | 'es' | 'fr' | 'ja' | 'ko' | 'zh' | 'zh-Hant'

export interface DeviceInfo {
  model: string
  /** e.g. "MacBook Air (13-inch, M2, 2022)"; empty when the server cannot tell */
  product_name?: string
  chip: string
  cores: { p: number; e: number }
  /** Core types in CPU index order (the order of per_core); level 0 = fastest */
  core_types?: { label: string; name: string; count: number; level: number }[]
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
  refresh_hz?: number | null
  filevault?: string
  /** e.g. "Darwin 27.2.0" */
  kernel?: string
  /** Unix seconds */
  boot_ts?: number
  model_number?: string
  firmware?: string
  /** "On" / "Off" / "" */
  activation_lock?: string
  sip?: string
  gpu_cores?: number | null
  metal?: string
  memory_type?: string
  memory_speed?: string
  memory_vendor?: string
  local_hostname?: string
  displays?: { name: string; pixels: string; hz: number | null; main: boolean; builtin: boolean }[]
}

export interface CpuMetrics {
  util: number
  per_core: number[]
  p_residency: number
  e_residency: number
  package_w: number | null
  /** Whole-system power (SMC PSTR). When it is missing, use cpu + gpu + ane. */
  board_w?: number | null
  temp_c: number | null
  load?: [number, number, number]
  freq_p_mhz?: number | null
  freq_e_mhz?: number | null
  /** Third core level (perflevel2, the E cores of an M6); absent on chips with two levels */
  l2_residency?: number | null
  freq_l2_mhz?: number | null
  throttled?: boolean
  proc_count?: number
  thread_count?: number
}

export interface GpuMetrics { util: number | null; power_w: number | null; temp_c: number | null }
export interface AneMetrics { util: number | null; power_w: number | null }
export interface MemMetrics {
  used_gb: number; total_gb: number; pressure: string; swap_gb: number
  compressed_gb: number; wired_gb: number
  app_gb?: number; cache_gb?: number; purgeable_gb?: number
  pagein_ps?: number; pageout_ps?: number
  bw_read_gbs?: number | null; bw_write_gbs?: number | null
}
export interface DiskDevIo {
  name: string; display_name?: string; read_mbs: number; write_mbs: number
  /** Whole disk, decimal GB */
  size_gb?: number
  /** Free space on this physical disk: the APFS container plus other mounted volumes. null = unknown */
  free_gb?: number | null
  external?: boolean
}
export interface DiskMetrics { read_mbs: number; write_mbs: number; devices?: DiskDevIo[] }
export interface IfaceMetrics {
  rx_mbs: number; tx_mbs: number
  rx_err_ps?: number; tx_err_ps?: number; rx_drop_ps?: number; tx_drop_ps?: number
}
export interface BattMetrics {
  pct: number | null; charging: boolean; cycle_count: number | null
  temperature_c: number | null; present: boolean
  health_pct?: number | null; rate_w?: number | null; time_min?: number | null
}
export interface SsdInfo {
  bsd: string; model: string; serial: string; fw: string
  temp_c: number | null; pct_used: number | null; available_spare: number | null
  poh: number | null; tb_read: number | null; tb_written: number | null
  media_errors: number | null; critical_warning: number | null
  /** PASSED / FAILED / "" (the drive gave no verdict) */
  overall: string
  /** Remaining life in %. NVMe: 100 − percentage_used. SATA: the normalized wear attribute. */
  life_pct?: number | null
}
export interface ProcessInfo {
  pid: number; name: string; cpu_pct: number; mem_mb: number
  disk_read_mbs: number; disk_write_mbs: number
}
export interface WifiInfo { ssid: string; rssi: number | null; tx_rate_mbps: number | null; channel: number | null }
export interface FanMetrics { name: string; rpm: number }
export interface TempSensor { name: string; temp_c: number; group: string }
export interface SelfMetrics { cpu_pct: number; rss_mb: number; footprint_mb?: number | null; webkit_mb?: number | null }
export interface CollectorDiag { name: string; status: string; detail: string }

export interface HistoryBlock {
  window_s: number
  step_s: number
  series: Record<string, number[]>
}

export interface Snapshot {
  /** Config revision: refetch the config when it differs from the one we hold */
  config_rev?: number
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
  thermal?: string
  ssds?: SsdInfo[]
  processes?: ProcessInfo[]
  wifi?: WifiInfo | null
  tcp_established?: number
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

export interface ConfigResponse {
  language: Language
  build?: string
  port: number
  /** Effective value: the saved config, or --lan on this launch */
  lan_enabled: boolean
  /** Value in config.json. It differs from lan_enabled when --lan turned LAN access on for this launch only. */
  lan_persisted?: boolean
  powermetrics_enabled: boolean
  autostart: boolean
  lan_url: string
  mdns_name: string
  running: boolean
  started_ms: number
  hidden_cards?: string[]
  card_order?: string[]
  /** Menu bar panel: its own card order and hidden cards */
  panel_order?: string[] | null
  panel_hidden?: string[] | null
  /** Floating window: its own card order and hidden cards */
  gauge_order?: string[]
  gauge_hidden?: string[]
  /** Size step per card: 0 = small, 1 = large (2 columns), 2 = extra large (2 columns, double height). Missing = built-in default. */
  card_sizes?: Record<string, number>
  custom_series?: string[]
  tray_readout?: boolean
  /** A click on the menu bar icon opens the status panel */
  tray_popover?: boolean
  /** Incremented on every save */
  rev?: number
  /** Seconds between two samples: 1, 2, 5 or 10 (default 1) */
  sample_interval_s?: number
  /** Days of history to keep (default 7); older samples are deleted */
  log_retention_days?: number
  /** total / type / core */
  cpu_display_mode?: string
  /** One of THEMES in theme.ts */
  theme?: string
  /** auto = follow the system */
  color_scheme?: 'auto' | 'light' | 'dark'
  dock_icon?: boolean
}

export interface HistoryResponse {
  step_s: number
  series: Record<string, [number, number][]>
}

export type TimeMode =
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
