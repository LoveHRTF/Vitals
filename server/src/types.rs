use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DeviceInfo {
    pub model: String,
    /// From the device tree (`/product` `product-name`), e.g. "MacBook Air (13-inch, M2, 2022)"; empty when unreadable.
    #[serde(default)]
    pub product_name: String,
    pub chip: String,
    pub cores: Cores,
    /// In CPU index order. Empty in old snapshots; the front end then falls back to `cores`.
    #[serde(default)]
    pub core_types: Vec<CoreType>,
    pub ram_gb: f64,
    pub os: String,
    pub uptime_s: u64,
    #[serde(default)]
    pub serial: String,
    #[serde(default)]
    pub computer_name: String,
    #[serde(default)]
    pub os_build: String,
    #[serde(default)]
    pub storage_total_gb: f64,
    #[serde(default)]
    pub storage_free_gb: f64,
    #[serde(default)]
    pub display_w: u32,
    #[serde(default)]
    pub display_h: u32,
    /// Main display refresh rate, Hz.
    #[serde(default)]
    pub refresh_hz: Option<f64>,
    /// "On", "Off" or "" (unknown).
    #[serde(default)]
    pub filevault: String,
    /// e.g. "Darwin 27.2.0"
    #[serde(default)]
    pub kernel: String,
    /// Unix seconds; 0 = unknown.
    #[serde(default)]
    pub boot_ts: u64,
    /// Sales model / part number, e.g. "Z1U4000E9LL/A"; may be empty on older Macs.
    #[serde(default)]
    pub model_number: String,
    /// iBoot version.
    #[serde(default)]
    pub firmware: String,
    /// "On", "Off" or "" (unknown).
    #[serde(default)]
    pub activation_lock: String,
    /// System Integrity Protection: "On", "Off" or "".
    #[serde(default)]
    pub sip: String,
    #[serde(default)]
    pub gpu_cores: Option<u32>,
    /// e.g. "Metal 4"
    #[serde(default)]
    pub metal: String,
    /// e.g. "LPDDR5"
    #[serde(default)]
    pub memory_type: String,
    /// Speed with the unit supplied by System Information, when available.
    #[serde(default)]
    pub memory_speed: String,
    #[serde(default)]
    pub memory_vendor: String,
    /// Bonjour host name, e.g. "studio.local".
    #[serde(default)]
    pub local_hostname: String,
    #[serde(default)]
    pub displays: Vec<DisplayInfo>,
}

/// From `system_profiler SPDisplaysDataType`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct DisplayInfo {
    pub name: String,
    /// Physical resolution, e.g. "3024 × 1964".
    pub pixels: String,
    pub hz: Option<f64>,
    pub main: bool,
    pub builtin: bool,
}

/// Legacy: `p` = perflevel0 core count, `e` = perflevel1 core count; on S+P machines `p` is the S count.
/// New code uses `DeviceInfo.core_types`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
pub struct Cores {
    pub p: u32,
    pub e: u32,
}

/// One core type (sysctl `hw.perflevelN`). `DeviceInfo.core_types` is in CPU index order:
/// `per_core[0..count0]` belongs to the first entry, and so on.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct CoreType {
    /// One letter (P / E / S), the first letter of `hw.perflevelN.name`.
    pub label: String,
    /// Full name from the OS: Performance / Efficiency / Super.
    pub name: String,
    pub count: u32,
    /// perflevel index; 0 is the fastest tier.
    pub level: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct CpuMetrics {
    pub util: f64,
    pub per_core: Vec<f64>,
    /// Derived from per-core utilisation and the perflevel topology; IOReport on macOS 27 has no API for it.
    pub p_residency: f64,
    pub e_residency: f64,
    pub package_w: Option<f64>,
    /// Whole-machine power in watts (SMC `PSTR`, from the helper). None = helper not installed; the front end
    /// then falls back to cpu + gpu + ane.
    #[serde(default)]
    pub board_w: Option<f64>,
    pub temp_c: Option<f64>,
    /// 1, 5 and 15 minute load averages.
    #[serde(default)]
    pub load: [f64; 3],
    /// Cluster frequency in MHz (powermetrics). `freq_p` is perflevel0 and `freq_e` is perflevel1;
    /// on S+P machines these are S and P.
    #[serde(default)]
    pub freq_p_mhz: Option<f64>,
    #[serde(default)]
    pub freq_e_mhz: Option<f64>,
    /// Third tier (perflevel2) utilisation and cluster frequency. Only three-tier machines have it
    /// (M6: Super + Performance + Efficiency, where this is Efficiency); None otherwise.
    #[serde(default)]
    pub l2_residency: Option<f64>,
    #[serde(default)]
    pub freq_l2_mhz: Option<f64>,
    /// From the powermetrics "CPU Speed Limit" flag.
    #[serde(default)]
    pub throttled: bool,
    #[serde(default)]
    pub proc_count: u32,
    #[serde(default)]
    pub thread_count: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct GpuMetrics {
    pub util: Option<f64>,
    pub power_w: Option<f64>,
    pub temp_c: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct AneMetrics {
    pub util: Option<f64>,
    pub power_w: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct MemMetrics {
    pub used_gb: f64,
    pub total_gb: f64,
    /// "normal" | "warn" | "critical"
    pub pressure: String,
    pub swap_gb: f64,
    pub compressed_gb: f64,
    pub wired_gb: f64,
    /// Approximately anonymous − compressed.
    #[serde(default)]
    pub app_gb: f64,
    #[serde(default)]
    pub cache_gb: f64,
    #[serde(default)]
    pub purgeable_gb: f64,
    /// Pages per second.
    #[serde(default)]
    pub pagein_ps: f64,
    #[serde(default)]
    pub pageout_ps: f64,
    /// DRAM bandwidth in GB/s (powermetrics bandwidth sampler, needs root); None when unavailable.
    #[serde(default)]
    pub bw_read_gbs: Option<f64>,
    #[serde(default)]
    pub bw_write_gbs: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DiskMetrics {
    pub read_mbs: f64,
    pub write_mbs: f64,
    /// Per physical disk; `name` is the BSD name.
    #[serde(default)]
    pub devices: Vec<DiskDevIo>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DiskDevIo {
    pub name: String,
    /// The volume name if there is one (e.g. Macintosh HD), else the media name, else `name`.
    #[serde(default)]
    pub display_name: String,
    pub read_mbs: f64,
    pub write_mbs: f64,
    /// Whole-disk capacity in decimal GB (IOMedia Size); 0 = unknown.
    #[serde(default)]
    pub size_gb: f64,
    /// Free space summed over this disk's mounted volumes (an APFS container counts once); None when nothing is mounted.
    #[serde(default)]
    pub free_gb: Option<f64>,
    #[serde(default)]
    pub external: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct IfaceMetrics {
    pub rx_mbs: f64,
    pub tx_mbs: f64,
    /// Errors and drops are per second.
    #[serde(default)]
    pub rx_err_ps: f64,
    #[serde(default)]
    pub tx_err_ps: f64,
    #[serde(default)]
    pub rx_drop_ps: f64,
    #[serde(default)]
    pub tx_drop_ps: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct BattMetrics {
    pub pct: Option<f64>,
    pub charging: bool,
    pub cycle_count: Option<u32>,
    pub temperature_c: Option<f64>,
    pub present: bool,
    /// AppleRawMaxCapacity / DesignCapacity, in percent.
    #[serde(default)]
    pub health_pct: Option<f64>,
    /// Watts; positive when discharging, negative when charging.
    #[serde(default)]
    pub rate_w: Option<f64>,
    /// Minutes to empty or to full.
    #[serde(default)]
    pub time_min: Option<i64>,
}

/// From macOS IOKit SMART, refreshed every 60 s.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SsdInfo {
    /// Kept out of the per-second snapshot and WebSocket payloads.
    #[serde(skip)]
    pub report: Option<std::sync::Arc<serde_json::Value>>,
    pub bsd: String,
    pub model: String,
    pub serial: String,
    pub fw: String,
    pub temp_c: Option<f64>,
    pub pct_used: Option<f64>,
    pub available_spare: Option<f64>,
    pub poh: Option<f64>,
    pub tb_read: Option<f64>,
    pub tb_written: Option<f64>,
    pub media_errors: Option<f64>,
    pub critical_warning: Option<f64>,
    /// "PASSED", "FAILED" or "" (the drive gave no SMART verdict).
    pub overall: String,
    /// Remaining life in percent: NVMe = 100 − percentage_used; SATA = the vendor wear attribute, normalised.
    #[serde(default)]
    pub life_pct: Option<f64>,
}

/// A row of the top-processes table, refreshed every 2 s.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ProcessInfo {
    pub pid: i32,
    pub name: String,
    pub cpu_pct: f64,
    pub mem_mb: f64,
    pub disk_read_mbs: f64,
    pub disk_write_mbs: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct WifiInfo {
    pub ssid: String,
    pub rssi: Option<f64>,
    pub tx_rate_mbps: Option<f64>,
    pub channel: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FanMetrics {
    pub name: String,
    pub rpm: u32,
}

impl FanMetrics {
    // SMC can miss an `F{i}Ac` read. Key history by the hardware index, so that the fans after a
    // missing one do not shift into its series.
    pub fn index(&self) -> Option<usize> {
        self.name.strip_prefix("Fan ")?.parse::<usize>().ok().filter(|i| *i < 8)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TempSensor {
    pub name: String,
    pub temp_c: f64,
    /// cpu | gpu | battery | nand | other
    pub group: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SelfMetrics {
    pub cpu_pct: f64,
    pub rss_mb: f64,
    #[serde(default)]
    pub footprint_mb: Option<f64>,
    #[serde(default)]
    pub webkit_mb: Option<f64>,
}

impl SelfMetrics {
    /// The memory the app is responsible for: its own process plus the WebKit helpers it owns,
    /// on the basis Activity Monitor uses. `rss_mb` counts clean shared mappings as well and is
    /// kept for /metrics only.
    pub fn mem_mb(&self) -> f64 {
        self.footprint_mb.unwrap_or(self.rss_mb) + self.webkit_mb.unwrap_or(0.0)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CollectorDiag {
    pub name: String,
    /// ok | degraded | missing
    pub status: String,
    pub detail: String,
}

/// Served by `GET /api/v1/snapshot`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Snapshot {
    pub ts: String,
    pub ts_ms: i64,
    pub device: DeviceInfo,
    pub cpu: CpuMetrics,
    pub gpu: GpuMetrics,
    pub ane: AneMetrics,
    pub mem: MemMetrics,
    pub disk: DiskMetrics,
    pub net: BTreeMap<String, IfaceMetrics>,
    pub battery: Option<BattMetrics>,
    pub fans: Vec<FanMetrics>,
    pub temps: Vec<TempSensor>,
    pub selfmon: SelfMetrics,
    pub collectors: Vec<CollectorDiag>,
    /// `nominal`, `fair`, `serious` or `critical` (NSProcessInfo.thermalState).
    #[serde(default)]
    pub thermal: String,
    #[serde(default)]
    pub ssds: Vec<SsdInfo>,
    #[serde(default)]
    pub processes: Vec<ProcessInfo>,
    /// None when there is no Wi-Fi link.
    #[serde(default)]
    pub wifi: Option<WifiInfo>,
    /// From netstat, refreshed every 10 s.
    #[serde(default)]
    pub tcp_established: u32,
    /// The last 5 min of ring-buffer series, one value per sample (`step_s` apart).
    pub history: Option<HistoryBlock>,
    /// Config version, +1 on every save. Pages poll the snapshot and refetch the config when
    /// this changes, so a theme or language change made in the native menu reaches open pages without a reload.
    #[serde(default)]
    pub config_rev: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct HistoryBlock {
    pub window_s: u32,
    pub step_s: u32,
    /// Series name → values, oldest first.
    pub series: BTreeMap<String, Vec<f64>>,
}

/// Borrow the legacy WS fields only when a subscriber requests them.
#[derive(Serialize)]
pub struct Frame<'a> {
    pub ts: &'a String,
    pub ts_ms: &'a i64,
    pub cpu: &'a CpuMetrics,
    pub gpu: &'a GpuMetrics,
    pub ane: &'a AneMetrics,
    pub mem: &'a MemMetrics,
    pub disk: &'a DiskMetrics,
    pub net: &'a BTreeMap<String, IfaceMetrics>,
    pub battery: &'a Option<BattMetrics>,
    pub fans: &'a Vec<FanMetrics>,
    pub temps: &'a Vec<TempSensor>,
    pub selfmon: &'a SelfMetrics,
    pub thermal: &'a String,
    pub ssds: &'a Vec<SsdInfo>,
    pub processes: &'a Vec<ProcessInfo>,
    pub wifi: &'a Option<WifiInfo>,
}

impl<'a> From<&'a Snapshot> for Frame<'a> {
    fn from(s: &'a Snapshot) -> Self {
        Self {
            ts: &s.ts,
            ts_ms: &s.ts_ms,
            cpu: &s.cpu,
            gpu: &s.gpu,
            ane: &s.ane,
            mem: &s.mem,
            disk: &s.disk,
            net: &s.net,
            battery: &s.battery,
            fans: &s.fans,
            temps: &s.temps,
            selfmon: &s.selfmon,
            thermal: &s.thermal,
            ssds: &s.ssds,
            processes: &s.processes,
            wifi: &s.wifi,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Annotation {
    pub id: i64,
    pub ts: i64,
    pub text: String,
    pub tags: Vec<String>,
    #[serde(default)]
    pub region_from: Option<i64>,
    #[serde(default)]
    pub region_to: Option<i64>,
    /// `manual` or `service`; old databases may still hold `alert` rows.
    #[serde(default)]
    pub kind: String,
}
