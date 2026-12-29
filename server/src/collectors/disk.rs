//! 磁盘：IOBlockStorageDriver statistics 差分（物理盘聚合 + 逐盘明细，FEATURE-ROADMAP R2.1 #6）。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::DiskDevIo;

pub struct DiskCollector {
    services: Vec<io_object_t>,
    names: Vec<String>,
    prev: Vec<(u64, u64)>, // (bytes read, bytes written) per service
}

impl DiskCollector {
    pub fn new() -> Self {
        let services = io_matching_services("IOBlockStorageDriver");
        let names = services.iter().map(|&s| driver_bsd(s)).collect();
        let n = services.len();
        Self { services, names, prev: vec![(0, 0); n] }
    }

    /// 返回 (聚合 read MB/s, 聚合 write MB/s, ok, 逐盘明细)
    pub fn sample(&mut self, dt: f64) -> (f64, f64, bool, Vec<DiskDevIo>) {
        if self.services.is_empty() {
            return (0.0, 0.0, false, Vec::new());
        }
        let mut total_r = 0u64;
        let mut total_w = 0u64;
        let mut devs = Vec::new();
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
                let (dr, dw) = if i < self.prev.len() {
                    let (pr, pw) = self.prev[i];
                    self.prev[i] = (r, w);
                    (r.wrapping_sub(pr), w.wrapping_sub(pw))
                } else {
                    self.prev.push((r, w));
                    (0, 0)
                };
                total_r += dr;
                total_w += dw;
                if dt > 0.0 {
                    devs.push(DiskDevIo {
                        name: self.names.get(i).cloned().unwrap_or_else(|| format!("disk{}", i)),
                        read_mbs: dr as f64 / dt / 1e6,
                        write_mbs: dw as f64 / dt / 1e6,
                    });
                }
            }
        }
        if !ok || dt <= 0.0 {
            return (0.0, 0.0, ok, devs);
        }
        (total_r as f64 / dt / 1e6, total_w as f64 / dt / 1e6, true, devs)
    }
}

/// driver → BSD 名。实测层级（swift 校准）：整盘 IOMedia（"APPLE SSD AP1024Z Media"，
/// BSD Name=disk0）是 IOBlockStorageDriver 的**孩子**（不是祖先）。BFS 下行 ≤3 级找整盘。
fn driver_bsd(svc: io_object_t) -> String {
    unsafe {
        let plane = std::ffi::CString::new("IOService").unwrap();
        let key = cfstr("BSD Name");
        let mut result = String::new();
        let mut frontier = vec![svc];
        for _ in 0..3 {
            let mut next = Vec::new();
            for &node in &frontier {
                let mut it: io_iterator_t = 0;
                if IORegistryEntryGetChildIterator(node, plane.as_ptr(), &mut it) != 0 {
                    continue;
                }
                let mut child = IOIteratorNext(it);
                while child != 0 {
                    let prop = IORegistryEntryCreateCFProperty(child, key, std::ptr::null_mut(), 0);
                    if !prop.is_null() {
                        let name = cf_to_string(prop);
                        CFRelease(prop);
                        let whole = name
                            .strip_prefix("disk")
                            .map(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()))
                            .unwrap_or(false);
                        if whole && result.is_empty() {
                            result = name;
                        }
                    }
                    next.push(child);
                    child = IOIteratorNext(it);
                }
                IOObjectRelease(it);
            }
            if !result.is_empty() {
                // 找到了就不再下行，释放已收集的层
                for &n in &frontier {
                    if n != svc {
                        IOObjectRelease(n);
                    }
                }
                break;
            }
            frontier = next;
        }
        for &n in &frontier {
            if n != svc {
                IOObjectRelease(n);
            }
        }
        CFRelease(key);
        result
    }
}