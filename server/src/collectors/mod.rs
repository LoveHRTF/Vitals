//! 采集器集合：1Hz tick，各采集器独立降级（任一失败只影响对应卡片，DESIGN §4）。

pub mod batt;
mod command;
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

/// 完整诊断文本：机型 / 系统版本、HID 温度传感器及分组、SMC 键、逐盘容量与可用空间、powermetrics
/// 支持的 sampler（以 root 运行时再带一个样本）。在没验证过的机型或系统版本上跑一遍、把输出贴回来，
/// 就能看出哪条路径没走通。只读，不需要 root，不起服务。
pub fn probe_report() -> String {
    use crate::ffi::mach::sysctl_str;
    let mut out = String::new();
    out.push_str(&format!("vitals {} (build {})\n", env!("CARGO_PKG_VERSION"), crate::BUILD_ID));
    out.push_str(&format!("model: {}\n", sysctl_str("hw.model").unwrap_or_default()));
    out.push_str(&format!("product: {}\n", device::product_name()));
    out.push_str(&format!("chip: {}\n", sysctl_str("machdep.cpu.brand_string").unwrap_or_default()));
    out.push_str(&format!("macOS: {} ({})\n", sysctl_str("kern.osproductversion").unwrap_or_default(), sysctl_str("kern.osversion").unwrap_or_default()));
    out.push_str("\n=== HID temperature sensors ([group] name = °C) ===\n");
    let temps = TempCollector::new().sample();
    if temps.is_empty() {
        out.push_str("  (none — IOHIDEventSystemClient returned no AppleVendor temperature services)\n");
    }
    for t in &temps {
        out.push_str(&format!("  [{}] {} = {:.1}\n", t.group, t.name, t.temp_c));
    }
    out.push_str("\n=== SMC ===\n");
    out.push_str(&smc::probe_report());
    out.push_str("\n=== disks ===\n");
    out.push_str(&disk::probe_report());
    out.push_str("\n=== powermetrics ===\n");
    out.push_str(&power::probe_report());
    out
}

/// 已知的无风扇机型标识（exelban/stats SystemKit 的机型表）：MacBook Air M1–M5、MacBook Neo。
/// 只有 M1 的 Air 带 "MacBookAir" 前缀，M2 起统一成 "MacNN,M"，看不出产品线。
const FANLESS_MODELS: &[&str] = &[
    "MacBookAir10,1", // Air M1
    "Mac14,2", "Mac14,15", // Air M2 13" / 15"
    "Mac15,12", "Mac15,13", // Air M3
    "Mac16,12", "Mac16,13", // Air M4
    "Mac17,3", "Mac17,4", // Air M5
    "Mac17,5", // MacBook Neo (A18 Pro)
];

/// 无风扇判定。正路是 SMC：没有 FNum 键或 FNum=0（`smc_fanless`）。SMC 整个读不到时才退到
/// 产品名（设备树 product-name，如 "MacBook Air (13-inch, M2, 2022)"）和机型名单——名单管不到
/// 以后的新机型，产品名能管到新的 Air。
fn fans_fanless(smc_fanless: bool, model: &str, product_name: &str) -> bool {
    smc_fanless
        || model.starts_with("MacBookAir")
        || FANLESS_MODELS.contains(&model)
        || product_name.contains("MacBook Air")
        || product_name.contains("MacBook Neo")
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
    /// 设备信息的当前副本：静态字段同启动时，根卷容量 / 可用空间随磁盘扫描每 60s 刷新，
    /// uptime 每轮刷新。（`CollectorSet::device` 也是这一份。）
    pub device: DeviceInfo,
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
    /// 要起子进程的那一半设备信息，后台线程取完从这里送回来；并进 `device` 后置 None
    device_details: Option<std::sync::mpsc::Receiver<device::DeviceDetails>>,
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
            device_details: {
                let (tx, rx) = std::sync::mpsc::channel();
                std::thread::spawn(move || {
                    let _ = tx.send(device::device_details());
                });
                Some(rx)
            },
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
            CollectorDiag { name: "cpu".into(), status: "ok".into(), detail: format!("{} cores ({}; index order from {})", per_core.len(), self.cpu.types.iter().map(|t| format!("{}×{}", t.label, t.count)).collect::<Vec<_>>().join(" + "), self.cpu.topology_source) }
        } else {
            CollectorDiag { name: "cpu".into(), status: "missing".into(), detail: "host_processor_info failed".into() }
        });

        // 温度（HID AppleVendor）
        if trace { eprintln!("[trace] temp.sample"); }
        let temps = self.temp.sample();
        let group_max = |g: &str| temps.iter().filter(|t| t.group == g).map(|t| t.temp_c).fold(None, |a: Option<f64>, v| Some(a.map_or(v, |x| x.max(v))));
        let cpu_temp = group_max("cpu");
        let hid_gpu_temp = group_max("gpu");
        diags.push(if temps.is_empty() {
            CollectorDiag { name: "temp(hid)".into(), status: "missing".into(), detail: "no AppleVendor HID temperature services".into() }
        } else {
            let n = |g: &str| temps.iter().filter(|t| t.group == g).count();
            CollectorDiag { name: "temp(hid)".into(), status: "ok".into(), detail: format!("{} sensors (cpu {}, gpu {})", temps.len(), n("cpu"), n("gpu")) }
        });

        // SMC（进程内直接读，普通用户态即可）：风扇、整机板级功率、GPU 温度键。
        // 读不到的项回落到特权助手广播的同名数据（root 上下文），再回落到推断。
        if trace { eprintln!("[trace] smc.sample"); }
        let smc = self.smc.sample();
        // CPU 温度后备：HID 那边一个 CPU 传感器都没有时，改读 SMC 的 Tp* / Te* 核心温度键
        // （各代机型都有，macmon 在 macOS 14+ 上就是走这条路）。HID 有 CPU 传感器时不读。
        let smc_cpu_temps = if cpu_temp.is_none() { self.smc.cpu_temps() } else { Vec::new() };
        let cpu_temp = cpu_temp.or_else(|| smc_cpu_temps.iter().map(|(_, v)| *v).fold(None, |a: Option<f64>, v| Some(a.map_or(v, |x| x.max(v)))));
        let fans_known: Option<Vec<FanMetrics>> = smc.fans.clone().or_else(crate::collectors::power::helper_fans);
        // Some(空) = SMC 明确报告 FNum=0 → 无风扇机型（任何机型）
        let smc_fanless = matches!(&fans_known, Some(v) if v.is_empty());
        let mut fans = fans_known.unwrap_or_default();
        diags.push(if self.smc.available {
            let detail = if smc_cpu_temps.is_empty() {
                self.smc.detail.clone()
            } else {
                format!("{}; CPU temp via SMC Tp*/Te* ({} keys, HID has no CPU sensor)", self.smc.detail, smc_cpu_temps.len())
            };
            CollectorDiag { name: "smc".into(), status: "ok".into(), detail }
        } else {
            CollectorDiag { name: "smc".into(), status: "missing".into(), detail: self.smc.detail.clone() }
        });
        // GPU 温度：HID 里名字明确带 GPU 的传感器 > SMC Tg* 键 > HID tdev（temp.rs 已在无 GPU 传感器时把 tdev 归到 gpu）
        let smc_gpu_temp = smc.gpu_temps.iter().map(|(_, v)| *v).fold(None, |a: Option<f64>, v| Some(a.map_or(v, |x| x.max(v))));
        let hid_gpu_explicit = temps.iter().any(|t| t.group == "gpu" && t.name.to_ascii_lowercase().contains("gpu"));
        let gpu_temp = if hid_gpu_explicit { hid_gpu_temp } else { smc_gpu_temp.or(hid_gpu_temp) };
        // 诊断里写实际用的来源：各代机型能用的来源不一样（基础款 M1 有 "GPU MTR" HID 传感器，其余靠 SMC Tg*）
        let gpu_temp_src = if gpu_temp.is_none() {
            "temp: no sensor".to_string()
        } else if hid_gpu_explicit {
            "temp via HID GPU sensors".to_string()
        } else if smc_gpu_temp.is_some() {
            format!("temp via SMC Tg* ({} keys)", smc.gpu_temps.len())
        } else {
            "temp via HID tdev".to_string()
        };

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
            // 台式机没有电源条目是正常情况，不是采集失败
            None if self.batt.absent() => CollectorDiag { name: "battery".into(), status: "ok".into(), detail: "no battery (desktop)".into() },
            None => CollectorDiag { name: "battery".into(), status: "missing".into(), detail: "IOPSCopyPowerSourcesInfo failed".into() },
        });

        // 功耗（powermetrics，sudo）：功耗 + P/E 频率 + GPU 利用率 + 节流
        let ps = power_state.lock().unwrap();
        let package_w = ps.cpu_w;
        // 整机功率：进程内 SMC 优先，读不到再用特权助手广播的值
        let board_w = smc.board_w.or(ps.board_w);
        let gpu_power = ps.gpu_w;
        let ane_power = ps.ane_w;
        // 簇频率按 CPU 序号对到核心类型：freq_p = perflevel0 那一级，freq_e = perflevel1 那一级
        let freq_p = power::level_freq(&self.cpu.types, &ps, 0);
        let freq_e = power::level_freq(&self.cpu.types, &ps, 1);
        let has_l2 = self.cpu.types.iter().any(|t| t.level == 2);
        let freq_l2 = power::level_freq(&self.cpu.types, &ps, 2);
        let l2_res = has_l2.then(|| cpu::level_util(&self.cpu.types, &per_core, 2));
        let gpu_util = ps.gpu_util;
        let throttled = ps.throttled;
        diags.push(if ps.available {
            CollectorDiag { name: "power(powermetrics)".into(), status: "ok".into(), detail: format!("cpu={:?}W gpu={:?}W ane={:?}W freq={:?}MHz gpu_util={:?}%", package_w, gpu_power, ane_power, ps.clusters, gpu_util) }
        } else {
            CollectorDiag { name: "power(powermetrics)".into(), status: "missing".into(), detail: ps.detail.clone() }
        });
        drop(ps);

        // GPU：利用率 = powermetrics GPU HW active residency（sudo）；无 sudo → None
        diags.push(CollectorDiag {
            name: "gpu".into(), status: if gpu_util.is_some() { "ok".into() } else { "degraded".into() },
            detail: match gpu_util {
                Some(_) => format!("util: GPU HW active residency (powermetrics); power via powermetrics; {}", gpu_temp_src),
                None => format!("util/power: needs powermetrics (privileged helper or sudo); {}", gpu_temp_src),
            },
        });
        diags.push(CollectorDiag { name: "ane".into(), status: "degraded".into(), detail: "util: no path; power via powermetrics".into() });

        // 热状态（NSProcessInfo.thermalState）
        if trace { eprintln!("[trace] thermal"); }
        let thermal = thermal_state();
        if trace { eprintln!("[trace] thermal done: {}", thermal); }

        // SSD 温度+健康（smartctl，60s 慢 tick）
        if trace { eprintln!("[trace] ssd.sample"); }
        let mut ssds = self.ssd.sample();
        // 没装 smartctl（system_profiler 降级档）时没有盘温：内置盘用 HID 的 NAND 传感器补上——
        // 它量的就是内置 SSD 的闪存温度。只在恰好一块内置盘、且该盘没有 SMART 温度时才补。
        if let Some(nand) = group_max("nand") {
            let internal: Vec<&str> = disk_devs.iter().filter(|d| !d.external).map(|d| d.name.as_str()).collect();
            if let [only] = internal[..] {
                for s in ssds.iter_mut().filter(|s| s.bsd == only && s.temp_c.is_none()) {
                    s.temp_c = Some(nand);
                }
            }
        }
        diags.push(CollectorDiag {
            name: "ssd".into(),
            status: if ssds.is_empty() { "missing" } else { "ok" }.into(),
            detail: self.ssd.detail().into(),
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

        // 风扇：SMC 读不到时（极少见）用 CPU 温度推断转速曲线，标 inferred。
        // 无风扇机型：不合成风扇 → 前端风扇卡隐藏
        // 无风扇判定：helper 读到 FNum=0（硬件事实，任何机型）优先；没有 helper 时按机型前缀猜
        let fanless = fans_fanless(smc_fanless, &self.device.model, &self.device.product_name);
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
            CollectorDiag { name: "fans".into(), status: "ok".into(), detail: if smc_fanless { "fanless (SMC has no fans)".into() } else { format!("fanless (by model: {})", if self.device.product_name.is_empty() { &self.device.model } else { &self.device.product_name }) } }
        } else if fans_inferred {
            CollectorDiag { name: "fans".into(), status: "degraded".into(), detail: "SMC fan keys unreadable; rpm inferred from CPU temp".into() }
        } else {
            CollectorDiag { name: "fans".into(), status: "missing".into(), detail: "no fan keys (FNum=0?)".into() }
        });

        let mut all_temps = temps;
        for (name, v) in smc.airflow_temps {
            all_temps.push(TempSensor { name, temp_c: v, group: "airflow".into() });
        }
        for (name, v) in smc.gpu_temps {
            all_temps.push(TempSensor { name, temp_c: v, group: "gpu".into() });
        }
        for (name, v) in smc_cpu_temps {
            all_temps.push(TempSensor { name, temp_c: v, group: "cpu".into() });
        }

        // 设备信息里会变的两项：根卷容量（磁盘扫描线程每 60s 取一次）和 uptime
        if let Some((total, free)) = self.disk.root_storage() {
            self.device.storage_total_gb = total;
            self.device.storage_free_gb = free;
        }
        // 后台取的那一半设备信息到了就并进来（只会到一次）
        if let Some(rx) = &self.device_details {
            match rx.try_recv() {
                Ok(details) => {
                    details.merge_into(&mut self.device);
                    self.device_details = None;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => self.device_details = None,
                Err(std::sync::mpsc::TryRecvError::Empty) => {}
            }
        }
        if let Some(up) = device::uptime_s() {
            self.device.uptime_s = up;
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
                l2_residency: l2_res,
                freq_l2_mhz: freq_l2,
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
            device: self.device.clone(),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::fans_fanless;

    #[test]
    fn fanless_from_helper_or_model() {
        // SMC 报 FNum=0：任何机型都算无风扇
        assert!(fans_fanless(true, "Mac16,12", ""));
        // SMC 读不到：M1 Air 靠机型前缀，M2 起的 Air 机型标识是 MacNN,M，要靠产品名
        assert!(fans_fanless(false, "MacBookAir10,1", ""));
        assert!(fans_fanless(false, "Mac14,2", "MacBook Air (13-inch, M2, 2022)"));
        assert!(fans_fanless(false, "Mac16,13", "MacBook Air (15-inch, M4, 2025)"));
        // 其余机型按有风扇处理（走推断）
        assert!(!fans_fanless(false, "Mac15,9", "MacBook Pro (16-inch, Nov 2023)"));
        assert!(!fans_fanless(false, "Mac17,14", "Mac Studio (M5 Max)"));
        assert!(!fans_fanless(false, "Mac15,9", ""));
        // 产品名读不到时还有机型名单；Neo 不是 Air 也没有风扇
        assert!(fans_fanless(false, "Mac17,3", ""));
        assert!(fans_fanless(false, "Mac17,5", "MacBook Neo"));
        assert!(fans_fanless(false, "Mac99,1", "MacBook Air (13-inch, M9)"));
        // 14 英寸 MacBook Pro 基础款只有一个风扇，但不是无风扇
        assert!(!fans_fanless(false, "Mac18,1", "MacBook Pro (14-inch, M6)"));
    }
}
