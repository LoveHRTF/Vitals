//! 电池：IOPSCopyPowerSourcesInfo（公开 API）。台式机无电池 → None → 前端隐藏卡。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::BattMetrics;

pub struct BattCollector {
    /// 健康 %（system_profiler 慢数据，300s 异步刷新缓存）
    health: std::sync::Arc<std::sync::Mutex<(std::time::Instant, Option<f64>)>>,
    /// 上次采样时系统里一个电源条目都没有（台式机）——与 API 调用失败区分开
    absent: std::sync::atomic::AtomicBool,
}

impl BattCollector {
    pub fn new() -> Self {
        Self {
            health: std::sync::Arc::new(std::sync::Mutex::new((std::time::Instant::now() - std::time::Duration::from_secs(3600), None))),
            absent: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// 没有任何电源条目（没电池的机型）
    pub fn absent(&self) -> bool {
        self.absent.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// 缓存读；过期 → 异步刷新（不阻塞 tick），本轮先返回旧值/None
    fn health_pct(&self) -> Option<f64> {
        const PERIOD: std::time::Duration = std::time::Duration::from_secs(300);
        {
            let g = self.health.lock().unwrap();
            if g.0.elapsed() < PERIOD {
                return g.1;
            }
        }
        let cache = self.health.clone();
        std::thread::spawn(move || {
            let v = battery_health_sync();
            *cache.lock().unwrap() = (std::time::Instant::now(), v);
        });
        self.health.lock().unwrap().1
    }

    pub fn sample(&self) -> Option<BattMetrics> {
        let trace = std::env::var("VITALS_TRACE").is_ok();
        unsafe {
            if trace { eprintln!("[batt] IOPSCopyPowerSourcesInfo"); }
            let blob = IOPSCopyPowerSourcesInfo();
            if trace { eprintln!("[batt] blob={:p}", blob); }
            if blob.is_null() {
                return None;
            }
            let list = IOPSCopyPowerSourcesList(blob);
            if trace { eprintln!("[batt] list={:p}", list); }
            if list.is_null() {
                CFRelease(blob);
                return None;
            }
            let n = CFArrayGetCount(list);
            if trace { eprintln!("[batt] n={}", n); }
            self.absent.store(n == 0, std::sync::atomic::Ordering::Relaxed);
            if n == 0 {
                CFRelease(list);
                CFRelease(blob);
                return None;
            }
            let ps = CFArrayGetValueAtIndex(list, 0);
            if trace { eprintln!("[batt] ps={:p}", ps); }
            let desc = IOPSGetPowerSourceDescription(blob, ps);
            if trace { eprintln!("[batt] desc={:p}", desc); }
            // 实测：IOPSCopyPowerSourcesList 可能直接返回 blob 本身（同指针），
            // 双 release 会 over-release trap → 只 release 一次
            CFRelease(list);
            if blob != list {
                CFRelease(blob);
            }
            if desc.is_null() {
                return None;
            }

            let present = cf_dict_number(desc, "Is Present").map(|v| v != 0.0).unwrap_or(true);
            let charging = cf_dict_number(desc, "Is Charging").map(|v| v != 0.0).unwrap_or(false);
            let current = cf_dict_number(desc, "Current Capacity");
            let max = cf_dict_number(desc, "Max Capacity");
            let pct = match (current, max) {
                (Some(c), Some(m)) if m > 0.0 => Some((c / m).clamp(0.0, 1.0)),
                _ => None,
            };
            let cycle = cf_dict_number(desc, "Cycle Count").map(|v| v as u32);
            // IOPS Temperature 单位 0.01°C（实测校准：>100 则除以 100）
            let temp = cf_dict_number(desc, "Temperature").map(|v| if v > 100.0 { v / 100.0 } else { v });

            // 充放电速率 W（R2.2）：Amperage(mA) × Voltage(mV) / 1e6；放电为负→取绝对值语义由前端处理
            if trace { eprintln!("[batt] rate_w parsing…"); }
            let rate_w = match (cf_dict_number(desc, "Amperage"), cf_dict_number(desc, "Voltage")) {
                (Some(a), Some(v)) if v > 0.0 => Some(a * v / 1e6),
                _ => None,
            };
            // 剩余时间（分钟）：Time to Empty / Time to Full（秒）
            let time_min = cf_dict_number(desc, "Time to Empty")
                .or_else(|| cf_dict_number(desc, "Time to Full"))
                .or_else(|| cf_dict_number(desc, "Time Remaining"))
                .map(|s| (s / 60.0).round() as i64);

            Some(BattMetrics { pct, charging, cycle_count: cycle, temperature_c: temp, present, health_pct: self.health_pct(), rate_w, time_min })
        }
    }
}

/// 电池健康 %（R2.2）。实测 macOS 27：IORegistry AppleSmartBattery 节点没有
/// DesignCapacity/AppleRawMaxCapacity（全在 BatteryData 二进制 blob 里），改用
/// `system_profiler SPPowerDataType` 的 "Maximum Capacity: 91%"（300s 慢 tick，异步刷新）。
fn battery_health_sync() -> Option<f64> {
    let output = std::process::Command::new("/usr/sbin/system_profiler")
        .args(["SPPowerDataType"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Maximum Capacity:") {
            let num: String = rest.chars().skip_while(|c| !c.is_ascii_digit()).take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(p) = num.parse::<f64>() {
                return Some(p.clamp(0.0, 100.0));
            }
        }
    }
    None
}