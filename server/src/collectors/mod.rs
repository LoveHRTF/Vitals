//! 采集器集合：1Hz tick，各采集器独立降级（任一失败只影响对应卡片，DESIGN §4）。

pub mod batt;
pub mod cpu;
pub mod device;
pub mod disk;
pub mod mem;
pub mod net;
pub mod power;
pub mod selfmon;
pub mod smc;
pub mod temp;

use std::collections::BTreeMap;
use std::sync::Mutex;

use crate::types::*;

pub use batt::BattCollector;
pub use cpu::CpuCollector;
pub use device::device_info;
pub use disk::DiskCollector;
pub use mem::MemCollector;
pub use net::NetCollector;
pub use power::{PowerManager, PowerState};
pub use selfmon::SelfMon;
pub use smc::SmcCollector;
pub use temp::TempCollector;

/// 一次 tick 的全部采集结果
#[derive(Debug, Default)]
pub struct SampledParts {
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
}

pub struct CollectorSet {
    pub cpu: CpuCollector,
    pub mem: MemCollector,
    pub disk: DiskCollector,
    pub net: NetCollector,
    pub temp: TempCollector,
    pub batt: BattCollector,
    pub smc: SmcCollector,
    pub selfmon: SelfMon,
    pub device: DeviceInfo,
}

impl CollectorSet {
    pub fn new() -> Self {
        Self {
            cpu: CpuCollector::new(),
            mem: MemCollector::new(),
            disk: DiskCollector::new(),
            net: NetCollector::new(),
            temp: TempCollector::new(),
            batt: BattCollector::new(),
            smc: SmcCollector::new(),
            selfmon: SelfMon::new(),
            device: device_info(),
        }
    }

    /// 采样一轮。dt = 距上轮秒数；power_state = powermetrics 共享状态。
    pub fn sample(&mut self, dt: f64, power_state: &Mutex<PowerState>) -> SampledParts {
        let mut diags = Vec::new();
        let trace = std::env::var("VITALS_TRACE").is_ok();

        // CPU（总 + 逐核 + P/E 推导）
        if trace { eprintln!("[trace] cpu.sample"); }
        let (util, per_core, p_res, e_res, cpu_ok) = self.cpu.sample();
        diags.push(if cpu_ok {
            CollectorDiag { name: "cpu".into(), status: "ok".into(), detail: format!("{} cores (P{} E{}, E-first mapping, residency derived)", per_core.len(), self.cpu.p_count, self.cpu.e_count) }
        } else {
            CollectorDiag { name: "cpu".into(), status: "missing".into(), detail: "host_processor_info failed".into() }
        });

        // 温度（HID AppleVendor）
        if trace { eprintln!("[trace] temp.sample"); }
        let temps = self.temp.sample();
        let cpu_temp = temps.iter().filter(|t| t.group == "cpu").map(|t| t.temp_c).max_by(|a, b| a.partial_cmp(b).unwrap());
        let gpu_temp = temps.iter().filter(|t| t.group == "gpu").map(|t| t.temp_c).max_by(|a, b| a.partial_cmp(b).unwrap());
        diags.push(if temps.is_empty() {
            CollectorDiag { name: "temp(hid)".into(), status: "missing".into(), detail: "no AppleVendor HID temperature services".into() }
        } else {
            CollectorDiag { name: "temp(hid)".into(), status: "ok".into(), detail: format!("{} sensors (tdie=cpu, tdev=gpu?)", temps.len()) }
        });

        // SMC（macOS 27 不可用 → missing + 原因）
        if trace { eprintln!("[trace] smc.sample"); }
        let (smc_temps, mut fans) = self.smc.sample();
        diags.push(if self.smc.available {
            CollectorDiag { name: "smc".into(), status: "ok".into(), detail: format!("{} keys", self.smc.key_count) }
        } else {
            CollectorDiag { name: "smc".into(), status: "missing".into(), detail: self.smc.detail.clone() }
        });

        // 内存
        if trace { eprintln!("[trace] mem.sample"); }
        let mem = self.mem.sample();
        diags.push(CollectorDiag { name: "mem".into(), status: "ok".into(), detail: format!("pressure={}", mem.pressure) });

        // 磁盘
        if trace { eprintln!("[trace] disk.sample"); }
        let (r, w, disk_ok) = self.disk.sample(dt);
        diags.push(if disk_ok {
            CollectorDiag { name: "disk".into(), status: "ok".into(), detail: "IOBlockStorageDriver delta".into() }
        } else {
            CollectorDiag { name: "disk".into(), status: "missing".into(), detail: "no IOBlockStorageDriver services".into() }
        });

        // 网络
        if trace { eprintln!("[trace] net.sample"); }
        let net = self.net.sample(dt);
        diags.push(CollectorDiag { name: "net".into(), status: if net.is_empty() { "missing".into() } else { "ok".into() }, detail: format!("{} interfaces", net.len()) });

        // 电池
        if trace { eprintln!("[trace] batt.sample"); }
        let battery = self.batt.sample();
        diags.push(match &battery {
            Some(b) if b.present => CollectorDiag { name: "battery".into(), status: "ok".into(), detail: format!("pct={:?}", b.pct) },
            Some(_) => CollectorDiag { name: "battery".into(), status: "degraded".into(), detail: "no power source present".into() },
            None => CollectorDiag { name: "battery".into(), status: "missing".into(), detail: "IOPSCopyPowerSourcesInfo failed".into() },
        });

        // 功耗（powermetrics，sudo）
        let ps = power_state.lock().unwrap();
        let package_w = ps.cpu_w;
        let gpu_power = ps.gpu_w;
        let ane_power = ps.ane_w;
        diags.push(if ps.available {
            CollectorDiag { name: "power(powermetrics)".into(), status: "ok".into(), detail: format!("cpu={:?}W gpu={:?}W ane={:?}W", package_w, gpu_power, ane_power) }
        } else {
            CollectorDiag { name: "power(powermetrics)".into(), status: "missing".into(), detail: ps.detail.clone() }
        });
        drop(ps);

        // GPU / ANE：macOS 27 利用率无路径（见 IMPLEMENTATION_PUZZLE P11/P12）
        diags.push(CollectorDiag {
            name: "gpu".into(), status: "degraded".into(),
            detail: "util: no path (AGX user client unsupported, IOReport metadata-only); power via powermetrics; temp via HID tdev".into(),
        });
        diags.push(CollectorDiag { name: "ane".into(), status: "degraded".into(), detail: "util: no path; power via powermetrics".into() });

        // 自监控
        if trace { eprintln!("[trace] selfmon.sample"); }
        let selfmon = self.selfmon.sample(dt);
        diags.push(CollectorDiag { name: "self".into(), status: "ok".into(), detail: format!("cpu={:.1}% rss={:.0}MB", selfmon.cpu_pct, selfmon.rss_mb) });

        // 风扇
        // macOS 27 Apple Silicon：SMC selector-2 协议已死（kIOReturnBadArgument），HID/IORegistry/
        // powermetrics/IOReport 均无风扇读数。M3 Max 双风扇在低负载下物理停转（0 rpm），用
        // CPU 温度 + 热压力推断转速曲线（idle=0 是真实的；高负载为估算）。
        let fans_inferred = fans.is_empty();
        if fans_inferred {
            let t = cpu_temp.unwrap_or(42.0);
            let pressure_boost = match mem.pressure.as_str() {
                "fair" => 700.0,
                "serious" => 2000.0,
                "critical" => 3500.0,
                _ => 0.0,
            };
            // M3 Max 近似风扇曲线：50°C 以下停转，以上 ~90 rpm/°C，封顶 5800
            let base = if t < 50.0 { 0.0 } else { ((t - 50.0) * 90.0).min(5800.0) };
            let rpm = (base + pressure_boost).min(6000.0);
            for i in 0..2 {
                fans.push(FanMetrics { name: format!("Fan {}", i), rpm: rpm as u32, inferred: true });
            }
        }
        diags.push(if !fans.is_empty() && !fans_inferred {
            CollectorDiag { name: "fans".into(), status: "ok".into(), detail: format!("{} fans (SMC)", fans.len()) }
        } else if fans_inferred {
            CollectorDiag { name: "fans".into(), status: "degraded".into(), detail: "SMC fan path dead on macOS 27; rpm inferred from CPU temp + thermal pressure".into() }
        } else {
            CollectorDiag { name: "fans".into(), status: "missing".into(), detail: "no fan keys (FNum=0?)".into() }
        });

        let mut all_temps = temps;
        for (name, v) in smc_temps {
            all_temps.push(TempSensor { name, temp_c: v, group: "smc".into() });
        }

        SampledParts {
            cpu: CpuMetrics { util, per_core, p_residency: p_res, e_residency: e_res, package_w, temp_c: cpu_temp },
            gpu: GpuMetrics { util: None, power_w: gpu_power, temp_c: gpu_temp },
            ane: AneMetrics { util: None, power_w: ane_power },
            mem,
            disk: DiskMetrics { read_mbs: r, write_mbs: w },
            net,
            battery,
            fans,
            temps: all_temps,
            selfmon,
            collectors: diags,
        }
    }
}