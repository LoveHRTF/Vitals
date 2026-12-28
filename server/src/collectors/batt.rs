//! 电池：IOPSCopyPowerSourcesInfo（公开 API）。台式机无电池 → None → 前端隐藏卡。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::BattMetrics;

pub struct BattCollector;

impl BattCollector {
    pub fn new() -> Self {
        Self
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

            Some(BattMetrics { pct, charging, cycle_count: cycle, temperature_c: temp, present })
        }
    }
}