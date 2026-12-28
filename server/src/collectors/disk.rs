//! 磁盘：IOBlockStorageDriver statistics 差分（物理盘聚合，DESIGN §4）。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;

pub struct DiskCollector {
    services: Vec<io_object_t>,
    prev: Vec<(u64, u64)>, // (bytes read, bytes written) per service
}

impl DiskCollector {
    pub fn new() -> Self {
        let services = io_matching_services("IOBlockStorageDriver");
        let n = services.len();
        Self { services, prev: vec![(0, 0); n] }
    }

    /// 返回 (read MB/s, write MB/s, ok)
    pub fn sample(&mut self, dt: f64) -> (f64, f64, bool) {
        if self.services.is_empty() {
            return (0.0, 0.0, false);
        }
        let mut total_r = 0u64;
        let mut total_w = 0u64;
        let mut ok = false;
        for (i, &svc) in self.services.iter().enumerate() {
            unsafe {
                let key = cfstr("Statistics");
                let stats = IORegistryEntryCreateCFProperty(svc, key, std::ptr::null_mut(), 0);
                CFRelease(key);
                if stats.is_null() {
                    continue;
                }
                let r = cf_dict_number(stats, "Bytes (Read)").unwrap_or(0.0) as u64;
                let w = cf_dict_number(stats, "Bytes (Write)").unwrap_or(0.0) as u64;
                CFRelease(stats);
                ok = true;
                if i < self.prev.len() {
                    let (pr, pw) = self.prev[i];
                    total_r += r.wrapping_sub(pr);
                    total_w += w.wrapping_sub(pw);
                    self.prev[i] = (r, w);
                } else {
                    self.prev.push((r, w));
                }
            }
        }
        if !ok || dt <= 0.0 {
            return (0.0, 0.0, ok);
        }
        (total_r as f64 / dt / 1e6, total_w as f64 / dt / 1e6, true)
    }
}