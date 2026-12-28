//! 快照数据类型 —— 对齐 DESIGN.md §5 API 草图。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DeviceInfo {
    pub model: String,
    pub chip: String,
    pub cores: Cores,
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
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
pub struct Cores {
    pub p: u32,
    pub e: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct CpuMetrics {
    pub util: f64,
    pub per_core: Vec<f64>,
    /// 由 per-core 利用率 × perflevel 拓扑推导（macOS 27 IOReport 无值 API，见 IMPLEMENTATION_PUZZLE P11）
    pub p_residency: f64,
    pub e_residency: f64,
    pub package_w: Option<f64>,
    pub temp_c: Option<f64>,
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
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct DiskMetrics {
    pub read_mbs: f64,
    pub write_mbs: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct IfaceMetrics {
    pub rx_mbs: f64,
    pub tx_mbs: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct BattMetrics {
    pub pct: Option<f64>,
    pub charging: bool,
    pub cycle_count: Option<u32>,
    pub temperature_c: Option<f64>,
    pub present: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FanMetrics {
    pub name: String,
    pub rpm: u32,
    /// true = macOS 27 SMC 风扇路径已死，rpm 由 CPU 温度 + 热压力推断（非实测）
    #[serde(default)]
    pub inferred: bool,
}

/// HID AppleVendor 温度传感器原始读数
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
    /// 5min @1Hz ring buffer 序列，驱动 sparkline
    pub history: Option<HistoryBlock>,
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
    /// alert | manual | service | lan
    #[serde(default)]
    pub kind: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AlertEvent {
    pub ts: i64,
    pub metric: String,
    pub level: u8, // 0 ok, 1 warn, 2 critical
    pub value: f64,
    pub message: String,
}