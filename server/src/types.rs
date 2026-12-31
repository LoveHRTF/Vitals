//! 快照数据类型 —— 对齐 docs/DESIGN.md §5 API 草图。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DeviceInfo {
    pub model: String,
    /// 产品名（设备树 /product 的 product-name，如 "MacBook Air (13-inch, M2, 2022)"）；读不到为空
    #[serde(default)]
    pub product_name: String,
    pub chip: String,
    pub cores: Cores,
    /// 核心类型（按 CPU 索引顺序）；旧快照缺省为空 → 前端回落 cores.p/e
    #[serde(default)]
    pub core_types: Vec<CoreType>,
    pub ram_gb: f64,
    pub os: String,
    pub uptime_s: u64,
    /// 硬件配置面板（About「本机配置」卡）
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
    /// 主显刷新率 Hz（CGDisplayModeGetRefreshRate；R2.3 标杆）
    #[serde(default)]
    pub refresh_hz: Option<f64>,
    /// FileVault："On"/"Off"/""（fdesetup status；R2.3 标杆）
    #[serde(default)]
    pub filevault: String,
    /// 内核版本，如 "Darwin 27.2.0"
    #[serde(default)]
    pub kernel: String,
    /// 开机时间（Unix 秒；0 = 不知道）
    #[serde(default)]
    pub boot_ts: u64,
    /// 销售型号 / 部件号，如 "Z1U4000E9LL/A"（system_profiler；老机型可能没有）
    #[serde(default)]
    pub model_number: String,
    /// 系统固件（iBoot）版本
    #[serde(default)]
    pub firmware: String,
    /// 激活锁："On" / "Off" / ""（不知道）
    #[serde(default)]
    pub activation_lock: String,
    /// 系统完整性保护（SIP）："On" / "Off" / ""
    #[serde(default)]
    pub sip: String,
    /// GPU 核心数
    #[serde(default)]
    pub gpu_cores: Option<u32>,
    /// Metal 支持，如 "Metal 4"
    #[serde(default)]
    pub metal: String,
    /// 内存类型（"LPDDR5"）和厂商
    #[serde(default)]
    pub memory_type: String,
    #[serde(default)]
    pub memory_vendor: String,
    /// Bonjour 主机名，如 "studio.local"
    #[serde(default)]
    pub local_hostname: String,
    /// 接着的每一块显示器
    #[serde(default)]
    pub displays: Vec<DisplayInfo>,
}

/// 一块显示器（system_profiler SPDisplaysDataType）
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct DisplayInfo {
    pub name: String,
    /// 物理分辨率，如 "3024 × 1964"
    pub pixels: String,
    /// 刷新率 Hz
    pub hz: Option<f64>,
    pub main: bool,
    pub builtin: bool,
}

/// 旧字段：p = perflevel0 核数，e = perflevel1 核数（名字是历史遗留；S+P 机型上 p 实为 S 核数）。
/// 新代码一律用 DeviceInfo.core_types。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
pub struct Cores {
    pub p: u32,
    pub e: u32,
}

/// 一种核心类型（sysctl hw.perflevelN）。DeviceInfo.core_types 按 **CPU 索引顺序** 排列：
/// per_core[0..count0] 属于第一项，依此类推。
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct CoreType {
    /// 单字母标签：P / E / S …（取 hw.perflevelN.name 首字母）
    pub label: String,
    /// 系统给的全名：Performance / Efficiency / Super …
    pub name: String,
    pub count: u32,
    /// perflevel 序号（0 = 性能最高一级）
    pub level: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct CpuMetrics {
    pub util: f64,
    pub per_core: Vec<f64>,
    /// 由 per-core 利用率 × perflevel 拓扑推导（macOS 27 IOReport 无值 API，见 IMPLEMENTATION_PUZZLE P11）
    pub p_residency: f64,
    pub e_residency: f64,
    pub package_w: Option<f64>,
    /// 板级/整机功率（SMC PSTR，flt 瓦；helper 1s 广播）。None = helper 未装 → 前端回落 cpu+gpu+ane
    #[serde(default)]
    pub board_w: Option<f64>,
    pub temp_c: Option<f64>,
    /// 负载平均 1/5/15（getloadavg）
    #[serde(default)]
    pub load: [f64; 3],
    /// 集群当前频率 MHz（powermetrics cpu_power）。freq_p = perflevel0 那一级，freq_e = perflevel1
    /// 那一级（名字是历史遗留；S+P 机型上分别是 S 和 P）。
    #[serde(default)]
    pub freq_p_mhz: Option<f64>,
    #[serde(default)]
    pub freq_e_mhz: Option<f64>,
    /// 第三级核心（perflevel2）的利用率 / 簇频率。只有三级机型有值：M6 是 Super + Performance +
    /// Efficiency，这里是 Efficiency。两级机型为 None。
    #[serde(default)]
    pub l2_residency: Option<f64>,
    #[serde(default)]
    pub freq_l2_mhz: Option<f64>,
    /// powermetrics "CPU Speed Limit" 标志 → 降频中
    #[serde(default)]
    pub throttled: bool,
    /// 进程 / 线程总数（proc_listpids）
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
    /// app（anonymous - compressed 近似）/ file cache / purgeable 分解（vm_stat）
    #[serde(default)]
    pub app_gb: f64,
    #[serde(default)]
    pub cache_gb: f64,
    #[serde(default)]
    pub purgeable_gb: f64,
    /// page-in / page-out 速率（页/秒，vm_statistics64 差分）
    #[serde(default)]
    pub pagein_ps: f64,
    #[serde(default)]
    pub pageout_ps: f64,
    /// DRAM 读/写带宽 GB/s（powermetrics bandwidth sampler，sudo；无 → None）
    #[serde(default)]
    pub bw_read_gbs: Option<f64>,
    #[serde(default)]
    pub bw_write_gbs: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DiskMetrics {
    pub read_mbs: f64,
    pub write_mbs: f64,
    /// 逐盘分解（IOBlockStorageDriver per-service，按 BSD name）
    #[serde(default)]
    pub devices: Vec<DiskDevIo>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DiskDevIo {
    pub name: String,
    /// 显示名（卷名优先：Macintosh HD / Backups of …；否则介质名；否则同 name）
    #[serde(default)]
    pub display_name: String,
    pub read_mbs: f64,
    pub write_mbs: f64,
    /// 整盘容量 GB（IOMedia Size，十进制；0 = 未知）
    #[serde(default)]
    pub size_gb: f64,
    /// 该物理盘上已挂载卷的可用空间合计 GB（APFS 容器只计一次）；没有已挂载卷 → None
    #[serde(default)]
    pub free_gb: Option<f64>,
    /// 外置盘
    #[serde(default)]
    pub external: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct IfaceMetrics {
    pub rx_mbs: f64,
    pub tx_mbs: f64,
    /// errors / drops 每秒（if_data ierrors/oerrors/drops 差分）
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
    /// 健康度 %（AppleRawMaxCapacity / DesignCapacity）
    #[serde(default)]
    pub health_pct: Option<f64>,
    /// 充放电速率 W（IOPS Amperage × Voltage；放电为正、充电为负按 charging 定号）
    #[serde(default)]
    pub rate_w: Option<f64>,
    /// 预计剩余时间（分钟，TimeToEmpty/TimeToFull）
    #[serde(default)]
    pub time_min: Option<i64>,
}

/// 每块 SSD 温度与健康（smartctl -j nvme_smart_health_information_log，60s 慢 tick）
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
    /// "PASSED" / "FAILED" / ""（未知：盘没给出 SMART 自检结论）
    pub overall: String,
    /// 剩余寿命 %（NVMe = 100 − percentage_used；SATA = 厂商磨损属性的归一化值）
    #[serde(default)]
    pub life_pct: Option<f64>,
}

/// 进程 Top 表行（proc_listpids + proc_pid_rusage，2s 节流）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ProcessInfo {
    pub pid: i32,
    pub name: String,
    pub cpu_pct: f64,
    pub mem_mb: f64,
    pub disk_read_mbs: f64,
    pub disk_write_mbs: f64,
}

/// Wi-Fi 链路（CoreWLAN / CNCopyCurrentNetworkInfo）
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
    /// true = macOS 27 SMC 风扇路径已死，rpm 由 CPU 温度 + 热压力推断（非实测）
    #[serde(default)]
    pub inferred: bool,
}

impl FanMetrics {
    // SMC 可能漏读某个 F{i}Ac。用硬件编号关联历史，避免后续风扇前移串线。
    pub fn index(&self) -> Option<usize> {
        self.name.strip_prefix("Fan ")?.parse::<usize>().ok().filter(|i| *i < 8)
    }
}

/// HID / SMC 温度传感器原始读数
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
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CollectorDiag {
    pub name: String,
    /// ok | degraded | missing
    pub status: String,
    pub detail: String,
}

/// 完整快照（REST /api/v1/snapshot）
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
    /// 热状态 nominal/fair/serious/critical（NSProcessInfo.thermalState）
    #[serde(default)]
    pub thermal: String,
    /// 每块 SSD 温度+健康（smartctl，60s 慢 tick）
    #[serde(default)]
    pub ssds: Vec<SsdInfo>,
    /// 进程 Top（CPU/内存/磁盘 IO）
    #[serde(default)]
    pub processes: Vec<ProcessInfo>,
    /// Wi-Fi 链路（无 Wi-Fi / 有线 → None）
    #[serde(default)]
    pub wifi: Option<WifiInfo>,
    /// TCP ESTABLISHED 连接数（netstat，10s 慢 tick；R2.3 标杆）
    #[serde(default)]
    pub tcp_established: u32,
    /// 5min @1Hz ring buffer 序列，驱动 sparkline
    pub history: Option<HistoryBlock>,
    /// 配置的版本号（每次保存 +1）。页面每秒拿快照，看到它变了就重新取配置——
    /// 原生菜单里换的界面风格、语言，局域网里打开的网页不用刷新就能跟上。
    #[serde(default)]
    pub config_rev: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct HistoryBlock {
    pub window_s: u32,
    pub step_s: u32,
    /// series 名 → 值数组（与 ts 对齐，最旧在前）
    pub series: BTreeMap<String, Vec<f64>>,
}

/// WS 推送帧（轻量快照，无 device/history）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Frame {
    pub ts: String,
    pub ts_ms: i64,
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
    #[serde(default)]
    pub thermal: String,
    #[serde(default)]
    pub ssds: Vec<SsdInfo>,
    #[serde(default)]
    pub processes: Vec<ProcessInfo>,
    #[serde(default)]
    pub wifi: Option<WifiInfo>,
}

impl Frame {
    pub fn from_snapshot(s: &Snapshot) -> Self {
        Self {
            ts: s.ts.clone(),
            ts_ms: s.ts_ms,
            cpu: s.cpu.clone(),
            gpu: s.gpu.clone(),
            ane: s.ane.clone(),
            mem: s.mem.clone(),
            disk: s.disk.clone(),
            net: s.net.clone(),
            battery: s.battery.clone(),
            fans: s.fans.clone(),
            temps: s.temps.clone(),
            selfmon: s.selfmon.clone(),
            thermal: s.thermal.clone(),
            ssds: s.ssds.clone(),
            processes: s.processes.clone(),
            wifi: s.wifi.clone(),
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
    /// manual | service（旧库里可能还有历史遗留的 alert 行）
    #[serde(default)]
    pub kind: String,
}
