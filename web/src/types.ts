// 与 vitalsd API 对齐的类型（server/src/types.rs）

export interface DeviceInfo {
  model: string
  /** 产品名，如 "MacBook Air (13-inch, M2, 2022)"；旧服务端 / 读不到时为空 */
  product_name?: string
  chip: string
  cores: { p: number; e: number }
  /** 核心类型，按 CPU 序号顺序（per_core 的排列）；level 0 = 性能最高 */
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
  /** 内核版本（"Darwin 27.2.0"） */
  kernel?: string
  /** 开机时间（Unix 秒） */
  boot_ts?: number
  model_number?: string
  firmware?: string
  /** "On" / "Off" / "" */
  activation_lock?: string
  sip?: string
  gpu_cores?: number | null
  metal?: string
  memory_type?: string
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
  /// 板级/整机功率（SMC PSTR）；None/缺省 → 回落 cpu+gpu+ane
  board_w?: number | null
  temp_c: number | null
  load?: [number, number, number]
  freq_p_mhz?: number | null
  freq_e_mhz?: number | null
  /** 第三级核心（perflevel2，M6 的 E 核）；两级机型没有 */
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
  /** 整盘容量（GB，十进制） */
  size_gb?: number
  /** 该物理盘上的可用空间（APFS 容器可用 + 其它已挂载卷可用）；未知 = null */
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
  /** PASSED / FAILED / ""（盘没给出结论） */
  overall: string
  /** 剩余寿命 %（NVMe = 100 − percentage_used；SATA = 磨损属性归一化值） */
  life_pct?: number | null
}
export interface ProcessInfo {
  pid: number; name: string; cpu_pct: number; mem_mb: number
  disk_read_mbs: number; disk_write_mbs: number
}
export interface WifiInfo { ssid: string; rssi: number | null; tx_rate_mbps: number | null; channel: number | null }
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
  /** 配置版本号：和手里的配置对不上就重新取 */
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
  language: 'en' | 'zh'
  build?: string
  port: number
  /** 生效值：持久化配置或本次启动的 --lan */
  lan_enabled: boolean
  /** config.json 里的值；与 lan_enabled 不同说明本次是 --lan 临时打开的 */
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
  /** 卡片大小档位：0=小 1=大(2列) 2=特大(2列×2倍高)；缺省按内置默认 */
  card_sizes?: Record<string, number>
  custom_series?: string[]
  tray_readout?: boolean
  /** 点菜单栏图标时弹出状态面板 */
  tray_popover?: boolean
  /** 配置版本号，每次保存 +1 */
  rev?: number
  /** 日志最大保留天数（默认 7；更早采样删除） */
  log_retention_days?: number
  /** CPU 卡显示模式（补17）：total / type / core */
  cpu_display_mode?: string
  /** 界面风格：classic / metal / frosted / glass / skeuo / web / pink */
  theme?: string
  /** 明暗模式：auto 跟随系统 / light / dark */
  color_scheme?: 'auto' | 'light' | 'dark'
  /** Dock 里显不显示图标 */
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