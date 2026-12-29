//! 磁盘：IOBlockStorageDriver statistics 差分（逐盘明细：BSD 名 + 容量 + 根卷 used/free）。
//! 用户视角（R2 反馈）：内置+外置所有盘都要显示，每盘信息集中一张卡 → 这里给全逐盘字段。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::DiskDevIo;

pub struct DiskCollector {
    services: Vec<io_object_t>,
    names: Vec<String>,
    sizes_gb: Vec<f64>,
    prev: Vec<(u64, u64)>, // (bytes read, bytes written) per service
    /// 根卷（"/" 所在 APFS 卷）statfs：used/free GB。挂到第一块盘（惯例：内置盘承载根卷）。
    vol: Option<(f64, f64)>,
}

impl DiskCollector {
    pub fn new() -> Self {
        let services = io_matching_services("IOBlockStorageDriver");
        let infos: Vec<(String, f64)> = services.iter().map(|&s| driver_info(s)).collect();
        let names = infos.iter().map(|(n, _)| n.clone()).collect();
        let sizes_gb = infos.iter().map(|(_, s)| *s).collect();
        let n = services.len();
        Self { services, names, sizes_gb, prev: vec![(0, 0); n], vol: statfs_root() }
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
                    let name = self.names.get(i).cloned().unwrap_or_default();
                    // 空名 = 无卡插槽/未挂载介质（如空 SD 槽），不进逐盘卡
                    if name.is_empty() {
                        continue;
                    }
                    devs.push(DiskDevIo {
                        name,
                        read_mbs: dr as f64 / dt / 1e6,
                        write_mbs: dw as f64 / dt / 1e6,
                        size_gb: self.sizes_gb.get(i).copied().unwrap_or(0.0),
                        vol_used_gb: if i == 0 { self.vol.map(|(u, _)| u) } else { None },
                        vol_free_gb: if i == 0 { self.vol.map(|(_, f)| f) } else { None },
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

/// 根卷 statfs("/") → (total GB, free GB)，十进制（对齐 diskutil 1.0 TB 口径）
fn statfs_root() -> Option<(f64, f64)> {
    unsafe {
        let mut buf: libc::statfs = std::mem::zeroed();
        let path = std::ffi::CString::new("/").ok()?;
        if libc::statfs(path.as_ptr(), &mut buf) != 0 {
            return None;
        }
        let bs = buf.f_bsize as f64;
        Some((buf.f_blocks as f64 * bs / 1e9, buf.f_bavail as f64 * bs / 1e9))
    }
}

/// driver → (BSD 名, 容量 GB)。实测层级（swift 校准）：整盘 IOMedia（"APPLE SSD AP1024Z Media"，
/// BSD Name=disk0，Size=字节）是 IOBlockStorageDriver 的**孩子**。BFS 下行 ≤3 级找整盘。
fn driver_info(svc: io_object_t) -> (String, f64) {
    unsafe {
        let plane = std::ffi::CString::new("IOService").unwrap();
        let key = cfstr("BSD Name");
        let size_key = cfstr("Size");
        let mut result = String::new();
        let mut size_gb = 0.0;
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
                            let sp = IORegistryEntryCreateCFProperty(child, size_key, std::ptr::null_mut(), 0);
                            if !sp.is_null() {
                                size_gb = cf_number_f64(sp).unwrap_or(0.0) / 1e9;
                                CFRelease(sp);
                            }
                        }
                    }
                    next.push(child);
                    child = IOIteratorNext(it);
                }
                IOObjectRelease(it);
            }
            if !result.is_empty() {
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
        CFRelease(size_key);
        (result, size_gb)
    }
}