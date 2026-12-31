//! Battery, from IOPSCopyPowerSourcesInfo. A desktop has no battery, so `sample` returns None.

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::BattMetrics;

pub struct BattCollector {
    /// Health %, from system_profiler (slow); refreshed in the background every 300 s.
    health: std::sync::Arc<std::sync::Mutex<(std::time::Instant, Option<f64>)>>,
    /// The last sample found no power source at all (a desktop), as opposed to a failed API call.
    absent: std::sync::atomic::AtomicBool,
}

impl BattCollector {
    pub fn new() -> Self {
        Self {
            health: std::sync::Arc::new(std::sync::Mutex::new((std::time::Instant::now() - std::time::Duration::from_secs(3600), None))),
            absent: std::sync::atomic::AtomicBool::new(false),
        }
    }

    pub fn absent(&self) -> bool {
        self.absent.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Returns the cached value. A stale cache starts a background refresh and still returns the old value.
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
            // IOPSCopyPowerSourcesList can return the blob itself (same pointer). Releasing both would
            // over-release and trap.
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
            // IOPS Temperature can be in 0.01 °C: divide values above 100 by 100.
            let temp = cf_dict_number(desc, "Temperature").map(|v| if v > 100.0 { v / 100.0 } else { v });

            // W = Amperage (mA) × Voltage (mV) / 1e6. Negative while discharging.
            if trace { eprintln!("[batt] rate_w parsing…"); }
            let rate_w = match (cf_dict_number(desc, "Amperage"), cf_dict_number(desc, "Voltage")) {
                (Some(a), Some(v)) if v > 0.0 => Some(a * v / 1e6),
                _ => None,
            };
            // These keys are in seconds.
            let time_min = cf_dict_number(desc, "Time to Empty")
                .or_else(|| cf_dict_number(desc, "Time to Full"))
                .or_else(|| cf_dict_number(desc, "Time Remaining"))
                .map(|s| (s / 60.0).round() as i64);

            Some(BattMetrics { pct, charging, cycle_count: cycle, temperature_c: temp, present, health_pct: self.health_pct(), rate_w, time_min })
        }
    }
}

/// Battery health %. On macOS 27 the AppleSmartBattery registry node has no DesignCapacity /
/// AppleRawMaxCapacity (they are inside the binary BatteryData blob), so this parses
/// "Maximum Capacity: 91%" from `system_profiler SPPowerDataType`.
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