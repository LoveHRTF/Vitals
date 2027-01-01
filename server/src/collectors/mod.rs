//! The collector set, sampled on a 1 Hz tick. Each collector degrades on its own: a failure affects only its card.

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

/// The full diagnostic text: model / OS version, HID temperature sensors and their groups, SMC keys,
/// per-disk size and free space, and the samplers powermetrics supports (plus one sample when run as root).
/// Run it on an unverified model or OS version to see which path failed. Read-only: it needs no root and
/// starts no server.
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

/// Model identifiers known to be fanless (from the model table in exelban/stats SystemKit): MacBook Air
/// M1–M5 and MacBook Neo. Only the M1 Air has the "MacBookAir" prefix; from M2 on the identifier is
/// "MacNN,M" and does not name the product line.
const FANLESS_MODELS: &[&str] = &[
    "MacBookAir10,1", // Air M1
    "Mac14,2", "Mac14,15", // Air M2 13" / 15"
    "Mac15,12", "Mac15,13", // Air M3
    "Mac16,12", "Mac16,13", // Air M4
    "Mac17,3", "Mac17,4", // Air M5
    "Mac17,5", // MacBook Neo (A18 Pro)
];

/// Whether the machine is fanless. The primary source is SMC: no FNum key, or FNum = 0 (`smc_fanless`).
/// Only when SMC is unreadable do the product name (device tree product-name, e.g.
/// "MacBook Air (13-inch, M2, 2022)") and the model list decide. The list cannot cover future models;
/// the product name covers new Airs.
fn fans_fanless(smc_fanless: bool, model: &str, product_name: &str) -> bool {
    smc_fanless
        || model.starts_with("MacBookAir")
        || FANLESS_MODELS.contains(&model)
        || product_name.contains("MacBook Air")
        || product_name.contains("MacBook Neo")
}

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
    /// The current device information. Static fields are as at startup; root volume size / free space
    /// refresh with the disk scan every 60 s, and uptime every tick. Same data as `CollectorSet::device`.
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
    /// The half of the device information that needs subprocesses arrives here from a background thread.
    /// None once it is merged into `device`.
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

    /// Samples one tick. `dt` is the time since the previous tick in seconds; `power_state` is the shared powermetrics state.
    pub fn sample(&mut self, dt: f64, power_state: &Mutex<PowerState>) -> SampledParts {
        let mut diags = Vec::new();
        let trace = std::env::var("VITALS_TRACE").is_ok();

        if trace { eprintln!("[trace] cpu.sample"); }
        let (util, per_core, p_res, e_res, cpu_ok) = self.cpu.sample();
        diags.push(if cpu_ok {
            CollectorDiag { name: "cpu".into(), status: "ok".into(), detail: format!("{} cores ({}; index order from {})", per_core.len(), self.cpu.types.iter().map(|t| format!("{}×{}", t.label, t.count)).collect::<Vec<_>>().join(" + "), self.cpu.topology_source) }
        } else {
            CollectorDiag { name: "cpu".into(), status: "missing".into(), detail: "host_processor_info failed".into() }
        });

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

        // SMC is read in-process (user space is enough): fans, board power, GPU temperature keys.
        // Anything unreadable falls back to the same data broadcast by the privileged helper, then to inference.
        if trace { eprintln!("[trace] smc.sample"); }
        let smc = self.smc.sample();
        // CPU temperature fallback: when HID has no CPU sensor at all, read the SMC Tp* / Te* core temperature
        // keys (present on every generation). They are not read when HID has CPU sensors.
        let smc_cpu_temps = if cpu_temp.is_none() { self.smc.cpu_temps() } else { Vec::new() };
        let cpu_temp = cpu_temp.or_else(|| smc_cpu_temps.iter().map(|(_, v)| *v).fold(None, |a: Option<f64>, v| Some(a.map_or(v, |x| x.max(v)))));
        let fans_known: Option<Vec<FanMetrics>> = smc.fans.clone().or_else(crate::collectors::power::helper_fans);
        // Some(empty): SMC reports FNum = 0 → a fanless machine, whatever the model.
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
        // GPU temperature: HID sensors with "GPU" in the name > SMC Tg* keys > HID tdev (temp.rs puts tdev in
        // the gpu group when there is no GPU sensor).
        let smc_gpu_temp = smc.gpu_temps.iter().map(|(_, v)| *v).fold(None, |a: Option<f64>, v| Some(a.map_or(v, |x| x.max(v))));
        let hid_gpu_explicit = temps.iter().any(|t| t.group == "gpu" && t.name.to_ascii_lowercase().contains("gpu"));
        let gpu_temp = if hid_gpu_explicit { hid_gpu_temp } else { smc_gpu_temp.or(hid_gpu_temp) };
        // The diagnostic names the source actually used; it differs by generation (the base M1 has "GPU MTR"
        // HID sensors, the others rely on SMC Tg*).
        let gpu_temp_src = if gpu_temp.is_none() {
            "temp: no sensor".to_string()
        } else if hid_gpu_explicit {
            "temp via HID GPU sensors".to_string()
        } else if smc_gpu_temp.is_some() {
            format!("temp via SMC Tg* ({} keys)", smc.gpu_temps.len())
        } else {
            "temp via HID tdev".to_string()
        };

        if trace { eprintln!("[trace] mem.sample"); }
        let mem = self.mem.sample(dt);
        diags.push(CollectorDiag { name: "mem".into(), status: "ok".into(), detail: format!("pressure={}", mem.pressure) });

        if trace { eprintln!("[trace] disk.sample"); }
        let (r, w, disk_ok, disk_devs) = self.disk.sample(dt);
        diags.push(if disk_ok {
            CollectorDiag { name: "disk".into(), status: "ok".into(), detail: format!("IOBlockStorageDriver delta ({} devices)", disk_devs.len()) }
        } else {
            CollectorDiag { name: "disk".into(), status: "missing".into(), detail: "no IOBlockStorageDriver services".into() }
        });

        if trace { eprintln!("[trace] net.sample"); }
        let tcp = self.net.tcp_established();
        let net = self.net.sample(dt);
        diags.push(CollectorDiag { name: "net".into(), status: if net.is_empty() { "missing".into() } else { "ok".into() }, detail: format!("{} interfaces", net.len()) });

        if trace { eprintln!("[trace] batt.sample"); }
        let battery = self.batt.sample();
        diags.push(match &battery {
            Some(b) if b.present => CollectorDiag { name: "battery".into(), status: "ok".into(), detail: format!("pct={:?}", b.pct) },
            Some(_) => CollectorDiag { name: "battery".into(), status: "degraded".into(), detail: "no power source present".into() },
            // A desktop with no power source entry is normal, not a collection failure.
            None if self.batt.absent() => CollectorDiag { name: "battery".into(), status: "ok".into(), detail: "no battery (desktop)".into() },
            None => CollectorDiag { name: "battery".into(), status: "missing".into(), detail: "IOPSCopyPowerSourcesInfo failed".into() },
        });

        let ps = power_state.lock().unwrap();
        let package_w = ps.cpu_w;
        // Board power: in-process SMC first, then the value broadcast by the privileged helper.
        let board_w = smc.board_w.or(ps.board_w);
        let gpu_power = ps.gpu_w;
        let ane_power = ps.ane_w;
        // Cluster frequencies map to core types by CPU index: freq_p is the perflevel0 level, freq_e the perflevel1 level.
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

        diags.push(CollectorDiag {
            name: "gpu".into(), status: if gpu_util.is_some() { "ok".into() } else { "degraded".into() },
            detail: match gpu_util {
                Some(_) => format!("util: GPU HW active residency (powermetrics); power via powermetrics; {}", gpu_temp_src),
                None => format!("util/power: needs powermetrics (privileged helper or sudo); {}", gpu_temp_src),
            },
        });
        // macOS reports power for the Neural Engine and no utilization, so power alone decides the status.
        diags.push(if ane_power.is_some() {
            CollectorDiag { name: "ane".into(), status: "ok".into(), detail: "power via powermetrics".into() }
        } else {
            CollectorDiag { name: "ane".into(), status: "degraded".into(), detail: "power: needs powermetrics (privileged helper or sudo)".into() }
        });

        if trace { eprintln!("[trace] thermal"); }
        let thermal = thermal_state();
        if trace { eprintln!("[trace] thermal done: {}", thermal); }

        if trace { eprintln!("[trace] ssd.sample"); }
        let mut ssds = self.ssd.sample();
        // Without smartctl (the system_profiler fallback) there is no disk temperature. For the internal disk,
        // use the HID NAND sensor, which measures the flash of the internal SSD. Only when there is exactly one
        // internal disk and it has no SMART temperature.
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

        if trace { eprintln!("[trace] proc.sample"); }
        let (processes, proc_count, thread_count) = self.proc.sample();
        diags.push(CollectorDiag { name: "proc".into(), status: "ok".into(), detail: format!("{} procs, {} threads, top {} shown", proc_count, thread_count, processes.len()) });

        if trace { eprintln!("[trace] wifi.sample"); }
        let wifi = self.wifi.sample();
        diags.push(match &wifi {
            Some(w) => CollectorDiag { name: "wifi".into(), status: "ok".into(), detail: format!("rssi={:?} chan={:?}", w.rssi, w.channel) },
            None => CollectorDiag { name: "wifi".into(), status: "degraded".into(), detail: "no Wi-Fi interface / not connected".into() },
        });

        if trace { eprintln!("[trace] selfmon.sample"); }
        let selfmon = self.selfmon.sample(dt);
        diags.push(CollectorDiag { name: "self".into(), status: "ok".into(), detail: format!("cpu={:.1}% rss={:.0}MB", selfmon.cpu_pct, selfmon.rss_mb) });

        // When SMC cannot read the fans (rare), infer the rpm from the CPU temperature and mark it inferred.
        // A fanless machine gets no synthetic fans, so the front end hides the fan card.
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
            // Approximate M3 Max fan curve (rpm), starting at 40 °C: 40–55 °C 0→2200, 55–75 °C 2200→3800,
            // 75–95 °C 3800→5200, above 95 °C 5800.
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

        if let Some((total, free)) = self.disk.root_storage() {
            self.device.storage_total_gb = total;
            self.device.storage_free_gb = free;
        }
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
        // SMC reports FNum = 0: fanless, whatever the model.
        assert!(fans_fanless(true, "Mac16,12", ""));
        // SMC unreadable: the M1 Air matches by model prefix. From M2 on the Air identifier is MacNN,M, so the
        // product name decides.
        assert!(fans_fanless(false, "MacBookAir10,1", ""));
        assert!(fans_fanless(false, "Mac14,2", "MacBook Air (13-inch, M2, 2022)"));
        assert!(fans_fanless(false, "Mac16,13", "MacBook Air (15-inch, M4, 2025)"));
        // Every other model is treated as having fans (the rpm is inferred).
        assert!(!fans_fanless(false, "Mac15,9", "MacBook Pro (16-inch, Nov 2023)"));
        assert!(!fans_fanless(false, "Mac17,14", "Mac Studio (M5 Max)"));
        assert!(!fans_fanless(false, "Mac15,9", ""));
        // Without a product name the model list still applies. The Neo is not an Air, and has no fan either.
        assert!(fans_fanless(false, "Mac17,3", ""));
        assert!(fans_fanless(false, "Mac17,5", "MacBook Neo"));
        assert!(fans_fanless(false, "Mac99,1", "MacBook Air (13-inch, M9)"));
        // The base 14-inch MacBook Pro has a single fan; it is not fanless.
        assert!(!fans_fanless(false, "Mac18,1", "MacBook Pro (14-inch, M6)"));
    }
}
