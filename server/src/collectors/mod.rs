//! 采集器集合：1Hz tick，各采集器独立降级（任一失败只影响对应卡片，DESIGN §4）。

pub mod batt;
pub mod cpu;
pub mod device;
pub mod disk;
pub mod mem;
pub mod net;
pub mod power;
pub mod proc;
pub mod selfmon;
pub mod smc;
pub mod ssd;
pub mod temp;
pub mod thermal;
pub mod wifi;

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
pub use proc::ProcCollector;
pub use selfmon::SelfMon;
pub use smc::SmcCollector;
pub use ssd::SsdCollector;
pub use temp::TempCollector;
pub use thermal::thermal_state;
pub use wifi::WifiCollector;

/// 负载平均 1/5/15（getloadavg，libc）
fn load_avg() -> [f64; 3] {
    unsafe {
        let mut l = [0.0f64; 3];
        if libc::getloadavg(l.as_mut_ptr(), 3) == 3 {
            l
        } else {
            [0.0; 3]
        }
    }
}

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
    pub thermal: String,
    pub ssds: Vec<SsdInfo>,
    pub processes: Vec<ProcessInfo>,
    pub wifi: Option<WifiInfo>,
    pub proc_count: u32,
    pub thread_count: u32,
    pub tcp: u32,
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
    pub proc: ProcCollector,
    pub ssd: SsdCollector,
    pub wifi: WifiCollector,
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
            proc: ProcCollector::new(),
            ssd: SsdCollector::new(),
            wifi: WifiCollector::new(),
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
        // 补22：root 特权助手（SMC v4 client）读到的真实 rpm 优先；空 → 温度推断兜底
        let helper = crate::collectors::power::helper_fans();
        if !helper.is_empty() {
            fans = helper;
        }
        diags.push(if self.smc.available {
            CollectorDiag { name: "smc".into(), status: "ok".into(), detail: format!("{} keys", self.smc.key_count) }
        } else {
            CollectorDiag { name: "smc".into(), status: "missing".into(), detail: self.smc.detail.clone() }
        });

        // 内存
        if trace { eprintln!("[trace] mem.sample"); }
        let mem = self.mem.sample(dt);
        diags.push(CollectorDiag { name: "mem".into(), status: "ok".into(), detail: format!("pressure={}", mem.pressure) });

        // 磁盘（聚合 + 逐盘）
        if trace { eprintln!("[trace] disk.sample"); }
        let (r, w, disk_ok, disk_devs) = self.disk.sample(dt);
        diags.push(if disk_ok {
            CollectorDiag { name: "disk".into(), status: "ok".into(), detail: format!("IOBlockStorageDriver delta ({} devices)", disk_devs.len()) }
        } else {
            CollectorDiag { name: "disk".into(), status: "missing".into(), detail: "no IOBlockStorageDriver services".into() }
        });

        // 网络
        if trace { eprintln!("[trace] net.sample"); }
        let tcp = self.net.tcp_established();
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

        // 功耗（powermetrics，sudo）：功耗 + P/E 频率 + GPU 利用率 + 节流
        let ps = power_state.lock().unwrap();
        let package_w = ps.cpu_w;
        let board_w = ps.board_w;
        let gpu_power = ps.gpu_w;
        let ane_power = ps.ane_w;
        let freq_p = ps.freq_p_mhz;
        let freq_e = ps.freq_e_mhz;
        let gpu_util = ps.gpu_util;
        let throttled = ps.throttled;
        diags.push(if ps.available {
            CollectorDiag { name: "power(powermetrics)".into(), status: "ok".into(), detail: format!("cpu={:?}W gpu={:?}W ane={:?}W freq_p={:?}MHz gpu_util={:?}%", package_w, gpu_power, ane_power, freq_p, gpu_util) }
        } else {
            CollectorDiag { name: "power(powermetrics)".into(), status: "missing".into(), detail: ps.detail.clone() }
        });
        drop(ps);

        // GPU：利用率 = powermetrics GPU HW active residency（sudo）；无 sudo → None
        diags.push(CollectorDiag {
            name: "gpu".into(), status: if gpu_util.is_some() { "ok".into() } else { "degraded".into() },
            detail: match gpu_util {
                Some(_) => "util: GPU HW active residency (powermetrics); power via powermetrics; temp via HID tdev".into(),
                None => "util: needs powermetrics (sudo); power/temp likewise".into(),
            },
        });
        diags.push(CollectorDiag { name: "ane".into(), status: "degraded".into(), detail: "util: no path; power via powermetrics".into() });

        // 热状态（NSProcessInfo.thermalState）
        if trace { eprintln!("[trace] thermal"); }
        let thermal = thermal_state();
        if trace { eprintln!("[trace] thermal done: {}", thermal); }

        // SSD 温度+健康（smartctl，60s 慢 tick）
        if trace { eprintln!("[trace] ssd.sample"); }
        let ssds = self.ssd.sample();
        diags.push(if ssds.is_empty() {
            CollectorDiag { name: "ssd".into(), status: "missing".into(), detail: self.ssd.detail().into() }
        } else {
            CollectorDiag { name: "ssd".into(), status: "ok".into(), detail: format!("{} disks (smartctl 60s)", ssds.len()) }
        });

        // 进程 Top 表 + 进程/线程总数
        if trace { eprintln!("[trace] proc.sample"); }
        let (processes, proc_count, thread_count) = self.proc.sample();
        diags.push(CollectorDiag { name: "proc".into(), status: "ok".into(), detail: format!("{} procs, {} threads, top {} shown", proc_count, thread_count, processes.len()) });

        // Wi-Fi 链路（CoreWLAN，5s 慢 tick）
        if trace { eprintln!("[trace] wifi.sample"); }
        let wifi = self.wifi.sample();
        diags.push(match &wifi {
            Some(w) => CollectorDiag { name: "wifi".into(), status: "ok".into(), detail: format!("rssi={:?} chan={:?}", w.rssi, w.channel) },
            None => CollectorDiag { name: "wifi".into(), status: "degraded".into(), detail: "no Wi-Fi interface / not connected".into() },
        });

        // 自监控
        if trace { eprintln!("[trace] selfmon.sample"); }
        let selfmon = self.selfmon.sample(dt);
        diags.push(CollectorDiag { name: "self".into(), status: "ok".into(), detail: format!("cpu={:.1}% rss={:.0}MB", selfmon.cpu_pct, selfmon.rss_mb) });

        // 风扇
        // macOS 27 Apple Silicon：SMC selector-2 协议已死（kIOReturnBadArgument），HID/IORegistry/
        // powermetrics/IOReport 均无风扇读数。M3 Max 双风扇在低负载下物理停转（0 rpm），用
        // CPU 温度 + 热压力推断转速曲线（idle=0 是真实的；高负载为估算）。
        // 无风扇机型（MacBook Air 全系 fanless）：不合成风扇 → 前端风扇卡隐藏
        let fanless = self.device.model.starts_with("MacBookAir");
        let fans_inferred = fans.is_empty();
        if fans_inferred && !fanless {
            let t = cpu_temp.unwrap_or(42.0);
            let pressure_boost = match mem.pressure.as_str() {
                "fair" => 700.0,
                "serious" => 2000.0,
                "critical" => 3500.0,
                _ => 0.0,
            };
            // 补21：M3 Max 近似风扇曲线（用户反馈：风扇明明在转却显示静音——旧曲线 50°C 以下全 0 太保守）。
            // 40°C 起转：40-55°C 0→2200，55-75 2200→3800，75-95 3800→5200，>95 封顶 5800。
            let base = if t < 40.0 {
                0.0
            } else if t < 55.0 {
                (t - 40.0) / 15.0 * 2200.0
            } else if t < 75.0 {
                2200.0 + (t - 55.0) / 20.0 * 1600.0
            } else if t < 95.0 {
                3800.0 + (t - 75.0) / 20.0 * 1400.0
            } else {
                5800.0
            };
            let rpm = (base + pressure_boost).min(6000.0);
            for i in 0..2 {
                fans.push(FanMetrics { name: format!("Fan {}", i), rpm: rpm as u32, inferred: true });
            }
        }
        diags.push(if !fans.is_empty() && !fans_inferred {
            CollectorDiag { name: "fans".into(), status: "ok".into(), detail: format!("{} fans (SMC)", fans.len()) }
        } else if fanless {
            CollectorDiag { name: "fans".into(), status: "ok".into(), detail: "fanless (MacBook Air)".into() }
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
            cpu: CpuMetrics {
                util,
                per_core,
                p_residency: p_res,
                e_residency: e_res,
                package_w,
                board_w,
                temp_c: cpu_temp,
                load: load_avg(),
                freq_p_mhz: freq_p,
                freq_e_mhz: freq_e,
                throttled,
                proc_count,
                thread_count,
            },
            gpu: GpuMetrics { util: gpu_util, power_w: gpu_power, temp_c: gpu_temp },
            ane: AneMetrics { util: None, power_w: ane_power },
            mem,
            disk: DiskMetrics { read_mbs: r, write_mbs: w, devices: disk_devs },
            net,
            battery,
            fans,
            temps: all_temps,
            selfmon,
            collectors: diags,
            thermal,
            ssds,
            processes,
            wifi,
            proc_count,
            thread_count,
            tcp,
        }
    }
}