//! 磁盘：IOBlockStorageDriver statistics 差分（逐盘明细：BSD 名 + 容量 + 根卷 used/free）。
//! 用户视角（R2 反馈）：内置+外置所有盘都要显示，每盘信息集中一张卡 → 这里给全逐盘字段。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::DiskDevIo;

pub struct DiskCollector {
    services: Vec<io_object_t>,
    names: Vec<String>,
    /// 显示名（卷名优先：Macintosh HD / Backups of …；否则介质名；否则 bsd）
    display_names: Vec<String>,
    sizes_gb: Vec<f64>,
    prev: Vec<(u64, u64)>, // (bytes read, bytes written) per service
    /// 根卷（"/" 所在 APFS 卷）statfs：used/free GB。挂到第一块盘（惯例：内置盘承载根卷）。
    vol: Option<(f64, f64)>,
    last_name_scan: Option<std::time::Instant>,
}

impl DiskCollector {
    pub fn new() -> Self {
        let services = io_matching_services("IOBlockStorageDriver");
        let infos: Vec<(String, f64)> = services.iter().map(|&s| driver_info(s)).collect();
        let names: Vec<String> = infos.iter().map(|(n, _)| n.clone()).collect();
        let sizes_gb: Vec<f64> = infos.iter().map(|(_, s)| *s).collect();
        let display_names = resolve_display_names(&names);
        let n = services.len();
        Self {
            services,
            names,
            display_names,
            sizes_gb,
            prev: vec![(0, 0); n],
            vol: statfs_root(),
            last_name_scan: Some(std::time::Instant::now()),
        }
    }

    /// 返回 (聚合 read MB/s, 聚合 write MB/s, ok, 逐盘明细)
    pub fn sample(&mut self, dt: f64) -> (f64, f64, bool, Vec<DiskDevIo>) {
        if self.services.is_empty() {
            return (0.0, 0.0, false, Vec::new());
        }
        // 显示名 60s 重扫（外置盘插拔/挂载变化）
        if let Some(t) = self.last_name_scan {
            if t.elapsed() >= std::time::Duration::from_secs(60) {
                self.last_name_scan = Some(std::time::Instant::now());
                self.display_names = resolve_display_names(&self.names);
            }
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
                        display_name: self.display_names.get(i).cloned().unwrap_or_default(),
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
/// 整盘 bsd → 显示名（用户反馈 2026-12-29：标题用名字，编号放副行）。
/// 名字来源优先级：该盘上挂载卷的 Volume Name（Macintosh HD / Backups of …）
/// > 整盘 Device / Media Name（APPLE SSD AP1024Z / Disk Image）> bsd 本身。
/// 卷→整盘链：卷的 Part of Whole 是容器时，用容器的 "APFS Physical Store: diskNsK" 剥掉 sK 得整盘。
fn resolve_display_names(wholes: &[String]) -> Vec<String> {
    struct Info {
        vol: Option<String>,
        pw: Option<String>,
        store: Option<String>,
        media: Option<String>,
        mounted: bool,
        /// 挂载点（"/" = 根卷；优先用它当整盘显示名，Macintosh HD 而非 VM/Preboot 等杂卷）
        mount: Option<String>,
    }
    let Ok(out) = std::process::Command::new("/usr/sbin/diskutil").arg("list").output() else {
        return wholes.to_vec();
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    // 标识符散布在全行：头行 "/dev/disk0 (…)"，缩进卷行末列 "disk0s1" / "disk3s1"。
    // 收集所有 disk\d+(s\d+)? 形态的 token。
    let mut ids: Vec<String> = Vec::new();
    for line in text.lines() {
        let mut cur = String::new();
        for ch in line.chars() {
            if ch.is_ascii_alphanumeric() {
                cur.push(ch);
            } else {
                if cur.starts_with("disk") && cur[4..].chars().next().map_or(false, |c| c.is_ascii_digit()) {
                    ids.push(cur.clone());
                }
                cur.clear();
            }
        }
        if cur.starts_with("disk") && cur[4..].chars().next().map_or(false, |c| c.is_ascii_digit()) {
            ids.push(cur);
        }
    }
    ids.dedup();
    let mut infos: std::collections::HashMap<String, Info> = std::collections::HashMap::new();
    for id in &ids {
        let Ok(o) = std::process::Command::new("/usr/sbin/diskutil").args(["info", id]).output() else {
            continue;
        };
        let t = String::from_utf8_lossy(&o.stdout).into_owned();
        let mut inf = Info { vol: None, pw: None, store: None, media: None, mounted: false, mount: None };
        for line in t.lines() {
            let l = line.trim();
            if let Some(v) = l.strip_prefix("Volume Name:") {
                let s = v.trim();
                if !s.is_empty() && s != "Not applicable (no file system)" {
                    inf.vol = Some(s.to_string());
                }
            } else if let Some(v) = l.strip_prefix("Part of Whole:") {
                inf.pw = Some(v.trim().to_string());
            } else if let Some(v) = l.strip_prefix("APFS Physical Store:") {
                inf.store = Some(v.trim().to_string());
            } else if let Some(v) = l.strip_prefix("Device / Media Name:") {
                inf.media = Some(v.trim().to_string());
            } else if let Some(v) = l.strip_prefix("Mounted:") {
                inf.mounted = v.trim() == "Yes";
            } else if let Some(v) = l.strip_prefix("Mount Point:") {
                let s = v.trim();
                if !s.is_empty() && s != "Not applicable (no file system)" {
                    inf.mount = Some(s.to_string());
                }
            }
        }
        infos.insert(id.clone(), inf);
    }
    // "disk0s2" → "disk0"（剥分区后缀）
    let strip_s = |s: &str| -> String {
        match s.rfind('s') {
            Some(i) if i + 1 < s.len() && s[i + 1..].chars().all(|c| c.is_ascii_digit()) => s[..i].to_string(),
            _ => s.to_string(),
        }
    };
    // 整盘 → 其上的卷（根卷 "/" > 已挂载 > 第一个）
    let mut vols_by_whole: std::collections::HashMap<String, Vec<(u8, String)>> = std::collections::HashMap::new();
    for inf in infos.values() {
        let Some(vol) = &inf.vol else { continue };
        let whole = match &inf.pw {
            Some(pw) => match infos.get(pw) {
                Some(pwinf) if pwinf.store.is_some() => Some(strip_s(pwinf.store.as_deref().unwrap_or(pw))),
                _ => Some(pw.clone()),
            },
            None => None,
        };
        if let Some(w) = whole {
            let rank = if inf.mount.as_deref() == Some("/") {
                0
            } else if inf.mounted {
                1
            } else {
                2
            };
            vols_by_whole.entry(w).or_default().push((rank, vol.clone()));
        }
    }
    wholes
        .iter()
        .map(|w| {
            if let Some(vs) = vols_by_whole.get(w) {
                let best = vs.iter().min_by_key(|(r, _)| *r).map(|(_, n)| n.clone());
                if let Some(n) = best {
                    return n;
                }
            }
            infos.get(w).and_then(|i| i.media.clone()).unwrap_or_else(|| w.clone())
        })
        .collect()
}
