//! 磁盘：IOBlockStorageDriver statistics 差分 + 逐盘元数据（显示名 / 容量 / 可用空间 / 内外置）。
//!
//! - 设备列表每 5s 重新枚举一次（外置盘热插拔）；读写计数按 **BSD 名** 记，不按枚举序号——
//!   序号会随插拔变化，以前按序号对应导致数据串盘。
//! - 元数据来自 `diskutil list` + `diskutil info`，后台线程扫描（几十个子进程，不能卡 1Hz tick），
//!   60s 一次，设备集合变化时立刻再扫。
//! - 容量取整盘的 "Disk Size"（IOMedia Size 兜底）；可用空间 = 该物理盘上各 APFS 容器的
//!   Container Free Space（每容器只计一次）+ 各非 APFS 卷的 Volume Free Space。

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::DiskDevIo;

const ENUM_EVERY: Duration = Duration::from_secs(5);
const META_EVERY: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Default, PartialEq)]
pub struct DiskMeta {
    pub display_name: String,
    /// diskutil 的整盘容量（GB，十进制）；None → 用 IOMedia Size
    pub size_gb: Option<f64>,
    pub free_gb: Option<f64>,
    pub external: bool,
}

struct Dev {
    svc: IoObject,
    name: String,
    /// IOMedia Size（GB）
    io_size_gb: f64,
}

pub struct DiskCollector {
    devs: Vec<Dev>,
    prev: HashMap<String, (u64, u64)>,
    meta: Arc<Mutex<HashMap<String, DiskMeta>>>,
    scanning: Arc<AtomicBool>,
    last_enum: Instant,
    last_meta: Option<Instant>,
}

impl DiskCollector {
    pub fn new() -> Self {
        let mut me = Self {
            devs: Vec::new(),
            prev: HashMap::new(),
            meta: Arc::new(Mutex::new(HashMap::new())),
            scanning: Arc::new(AtomicBool::new(false)),
            last_enum: Instant::now(),
            last_meta: None,
        };
        me.enumerate();
        me.start_meta_scan();
        me
    }

    /// 重新枚举块设备。返回设备名集合是否变化。
    fn enumerate(&mut self) -> bool {
        let old: Vec<String> = self.devs.iter().map(|d| d.name.clone()).collect();
        for d in self.devs.drain(..) {
            unsafe { IOObjectRelease(d.svc) };
        }
        for svc in io_matching_services("IOBlockStorageDriver") {
            let (name, io_size_gb) = driver_info(svc);
            // 空名 = 无介质（如空 SD 槽）
            if name.is_empty() || self.devs.iter().any(|d| d.name == name) {
                unsafe { IOObjectRelease(svc) };
                continue;
            }
            self.devs.push(Dev { svc, name, io_size_gb });
        }
        // 按 disk 编号排序，卡片顺序稳定
        self.devs.sort_by_key(|d| d.name.trim_start_matches("disk").parse::<u32>().unwrap_or(u32::MAX));
        let now: Vec<String> = self.devs.iter().map(|d| d.name.clone()).collect();
        // 拔掉的盘清掉基线；重新插上时从 0 速率开始，不会冒出一个巨大的差值
        self.prev.retain(|k, _| now.contains(k));
        self.last_enum = Instant::now();
        old != now
    }

    fn start_meta_scan(&mut self) {
        if self.scanning.swap(true, Ordering::SeqCst) {
            return;
        }
        self.last_meta = Some(Instant::now());
        let wholes: Vec<String> = self.devs.iter().map(|d| d.name.clone()).collect();
        let meta = self.meta.clone();
        let scanning = self.scanning.clone();
        std::thread::spawn(move || {
            let m = scan_meta(&wholes);
            *meta.lock().unwrap() = m;
            scanning.store(false, Ordering::SeqCst);
        });
    }

    /// 返回 (聚合 read MB/s, 聚合 write MB/s, ok, 逐盘明细)
    pub fn sample(&mut self, dt: f64) -> (f64, f64, bool, Vec<DiskDevIo>) {
        let changed = if self.last_enum.elapsed() >= ENUM_EVERY { self.enumerate() } else { false };
        if changed || self.last_meta.map_or(true, |t| t.elapsed() >= META_EVERY) {
            self.start_meta_scan();
        }
        if self.devs.is_empty() {
            return (0.0, 0.0, false, Vec::new());
        }
        let meta = self.meta.lock().unwrap().clone();
        let mut total_r = 0u64;
        let mut total_w = 0u64;
        let mut devs = Vec::new();
        let mut ok = false;
        for d in &self.devs {
            let (r, w) = unsafe {
                let key = cfstr("Statistics");
                let stats = IORegistryEntryCreateCFProperty(d.svc, key, std::ptr::null_mut(), 0);
                CFRelease(key);
                if stats.is_null() {
                    continue;
                }
                let r = cf_dict_number(stats, "Bytes (Read)").unwrap_or(0.0) as u64;
                let w = cf_dict_number(stats, "Bytes (Write)").unwrap_or(0.0) as u64;
                CFRelease(stats);
                (r, w)
            };
            ok = true;
            // 第一次见到这块盘（启动 / 刚插上）：只记基线，速率 0
            let (dr, dw) = match self.prev.insert(d.name.clone(), (r, w)) {
                Some((pr, pw)) => (r.saturating_sub(pr), w.saturating_sub(pw)),
                None => (0, 0),
            };
            total_r += dr;
            total_w += dw;
            let m = meta.get(&d.name);
            let (read_mbs, write_mbs) = if dt > 0.0 { (dr as f64 / dt / 1e6, dw as f64 / dt / 1e6) } else { (0.0, 0.0) };
            devs.push(DiskDevIo {
                name: d.name.clone(),
                display_name: m.map(|m| m.display_name.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| d.name.clone()),
                read_mbs,
                write_mbs,
                size_gb: m.and_then(|m| m.size_gb).filter(|s| *s > 0.0).unwrap_or(d.io_size_gb),
                free_gb: m.and_then(|m| m.free_gb),
                external: m.map_or(false, |m| m.external),
            });
        }
        if !ok || dt <= 0.0 {
            return (0.0, 0.0, ok, devs);
        }
        (total_r as f64 / dt / 1e6, total_w as f64 / dt / 1e6, true, devs)
    }
}

/// driver → (BSD 名, 容量 GB)。实测层级（swift 校准）：整盘 IOMedia（"APPLE SSD AP1024Z Media"，
/// BSD Name=disk0，Size=字节）是 IOBlockStorageDriver 的**孩子**。BFS 下行 ≤3 级找整盘。
fn driver_info(svc: IoObject) -> (String, f64) {
    unsafe {
        let plane = std::ffi::CString::new("IOService").unwrap();
        let key = cfstr("BSD Name");
        let size_key = cfstr("Size");
        let mut result = String::new();
        let mut size_gb = 0.0;
        let mut frontier = vec![svc];
        let mut owned: Vec<IoObject> = Vec::new();
        for _ in 0..3 {
            let mut next = Vec::new();
            for &node in &frontier {
                let mut it: IoIterator = 0;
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
                    owned.push(child);
                    child = IOIteratorNext(it);
                }
                IOObjectRelease(it);
            }
            if !result.is_empty() {
                break;
            }
            frontier = next;
        }
        // 遍历中拿到的所有子节点都要释放（现在每 5s 重新枚举一次，漏放会持续泄漏 mach port）
        for n in owned {
            IOObjectRelease(n);
        }
        CFRelease(key);
        CFRelease(size_key);
        (result, size_gb)
    }
}
/// `diskutil info <id>` 里我们关心的字段
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DuInfo {
    pub vol: Option<String>,
    pub part_of_whole: Option<String>,
    pub apfs_store: Option<String>,
    pub media: Option<String>,
    pub mounted: bool,
    pub mount: Option<String>,
    pub disk_size: Option<u64>,
    pub container_free: Option<u64>,
    pub volume_free: Option<u64>,
    pub external: bool,
}

/// "994.7 GB (994662584320 Bytes) (exactly …)" → 994662584320
fn bytes_in_parens(v: &str) -> Option<u64> {
    let end = v.find(" Bytes)")?;
    let start = v[..end].rfind('(')?;
    v[start + 1..end].trim().parse().ok()
}

pub fn parse_diskutil_info(text: &str) -> DuInfo {
    let mut inf = DuInfo::default();
    let val = |v: &str| {
        let s = v.trim();
        if s.is_empty() || s.starts_with("Not applicable") { None } else { Some(s.to_string()) }
    };
    for line in text.lines() {
        let l = line.trim();
        if let Some(v) = l.strip_prefix("Volume Name:") {
            inf.vol = val(v);
        } else if let Some(v) = l.strip_prefix("Part of Whole:") {
            inf.part_of_whole = val(v);
        } else if let Some(v) = l.strip_prefix("APFS Physical Store:") {
            inf.apfs_store = val(v);
        } else if let Some(v) = l.strip_prefix("Device / Media Name:") {
            inf.media = val(v);
        } else if let Some(v) = l.strip_prefix("Mounted:") {
            inf.mounted = v.trim() == "Yes";
        } else if let Some(v) = l.strip_prefix("Mount Point:") {
            inf.mount = val(v);
        } else if let Some(v) = l.strip_prefix("Disk Size:") {
            inf.disk_size = bytes_in_parens(v);
        } else if let Some(v) = l.strip_prefix("Container Free Space:") {
            inf.container_free = bytes_in_parens(v);
        } else if let Some(v) = l.strip_prefix("Volume Free Space:").or_else(|| l.strip_prefix("Volume Available Space:")) {
            inf.volume_free = bytes_in_parens(v);
        } else if let Some(v) = l.strip_prefix("Device Location:") {
            inf.external = v.trim() == "External";
        }
    }
    inf
}

/// "disk0s2" → "disk0"；"disk3s1s1"（快照）→ "disk3"
fn whole_of(id: &str) -> String {
    let rest = id.strip_prefix("disk").unwrap_or(id);
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    format!("disk{}", digits)
}

/// `diskutil list` 文本里出现的所有 diskN / diskNsM 标识符
fn ids_in_list(text: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for tok in text.split(|c: char| !c.is_ascii_alphanumeric()) {
        if let Some(rest) = tok.strip_prefix("disk") {
            let ok = rest.chars().next().map_or(false, |c| c.is_ascii_digit())
                && rest.chars().all(|c| c.is_ascii_digit() || c == 's');
            if ok && !ids.iter().any(|x| x == tok) {
                ids.push(tok.to_string());
            }
        }
    }
    ids
}

/// 由各标识符的 diskutil info 汇总出每块物理盘的元数据。
/// 卷 → 物理盘：卷的整盘若是 APFS 合成盘（带 APFS Physical Store），取物理存储所在整盘。
pub fn build_meta(wholes: &[String], infos: &BTreeMap<String, DuInfo>) -> HashMap<String, DiskMeta> {
    // 合成容器盘 → 物理整盘
    let physical_of = |id: &str| -> String {
        let w = whole_of(id);
        match infos.get(&w).and_then(|i| i.apfs_store.as_deref()) {
            Some(store) => whole_of(store),
            None => w,
        }
    };
    let mut names: HashMap<String, Vec<(u8, String)>> = HashMap::new();
    // 物理盘 → (容器 id → 可用字节)；容器内所有卷共享同一份可用空间，只计一次
    let mut container_free: HashMap<String, BTreeMap<String, u64>> = HashMap::new();
    let mut volume_free: HashMap<String, u64> = HashMap::new();
    let mut has_free: HashMap<String, bool> = HashMap::new();
    for (id, inf) in infos {
        if id == &whole_of(id) {
            continue; // 整盘自身不是卷
        }
        let phys = physical_of(id);
        if let Some(vol) = &inf.vol {
            // 引导分区名（EFI/NO NAME…）不当盘名候选——除非这盘只有它（rank 9 垫底）
            let bootish = matches!(vol.as_str(), "EFI" | "NO NAME" | "BOOT" | "ESP" | "RESERVED");
            let rank = if inf.mount.as_deref() == Some("/") { 0 } else if inf.mounted { 1 } else if bootish { 9 } else { 2 };
            names.entry(phys.clone()).or_default().push((rank, vol.clone()));
        }
        if let Some(f) = inf.container_free {
            container_free.entry(phys.clone()).or_default().insert(whole_of(id), f);
            has_free.insert(phys.clone(), true);
        } else if let Some(f) = inf.volume_free {
            if inf.mounted {
                *volume_free.entry(phys.clone()).or_default() += f;
                has_free.insert(phys.clone(), true);
            }
        }
    }
    let mut out = HashMap::new();
    for w in wholes {
        let whole = infos.get(w);
        // 候选名只有引导分区（rank 9）时让位给介质名（"Blank Disk" 之类）
        let display_name = names
            .get(w)
            .and_then(|v| v.iter().min_by_key(|(r, _)| *r).filter(|(r, _)| *r < 9).map(|(_, n)| n.clone()))
            .or_else(|| whole.and_then(|i| i.media.clone()))
            .unwrap_or_else(|| w.clone());
        let free = if has_free.get(w).copied().unwrap_or(false) {
            let c: u64 = container_free.get(w).map(|m| m.values().sum()).unwrap_or(0);
            Some((c + volume_free.get(w).copied().unwrap_or(0)) as f64 / 1e9)
        } else {
            None
        };
        out.insert(
            w.clone(),
            DiskMeta {
                display_name,
                size_gb: whole.and_then(|i| i.disk_size).map(|b| b as f64 / 1e9),
                free_gb: free,
                external: whole.map_or(false, |i| i.external),
            },
        );
    }
    out
}

/// diskutil 单调用带超时：macOS 27.2 实测个别 USB 盘进入坏状态后 `diskutil info diskN`
/// **永久挂死**（shell 里也挂）。扫描线程卡在这一个盘上 → scanning  guard 永远锁住 →
/// 全部盘的 meta（显示名/容量/可用/内外置）停止更新。超时即杀子进程跳过该盘。
fn run_du(args: &[&str], timeout: Duration) -> Option<std::process::Output> {
    super::command::run("/usr/sbin/diskutil", args, timeout)
        .ok()
        .filter(|out| out.status.success())
}

fn scan_meta(wholes: &[String]) -> HashMap<String, DiskMeta> {
    let trace = std::env::var("VITALS_TRACE").is_ok();
    let Some(out) = run_du(&["list"], Duration::from_secs(10)) else {
        if trace { eprintln!("[diskmeta] diskutil list failed/timed out"); }
        return HashMap::new();
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    // external 直接从 list 的 "(external, physical)" 行解析——list 不挂，
    // 即使某块盘的 info 挂死，内外置标记也不丢
    let mut external: std::collections::HashSet<String> = Default::default();
    for line in text.lines() {
        if line.contains("external") && line.contains("physical)") {
            if let Some(start) = line.find("/dev/disk") {
                let name: String = line[start + "/dev/".len()..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
                external.insert(name);
            }
        }
    }
    let ids = ids_in_list(&text);
    if trace { eprintln!("[diskmeta] list ids={:?} external={:?}", ids, external); }
    let mut infos = BTreeMap::new();
    for id in ids {
        // 15s：USB 盘 APFS 容器查询忙时可到数秒，5s 会误杀慢盘；挂死保护仍在
        match run_du(&["info", &id], Duration::from_secs(15)) {
            Some(o) => {
                if trace { eprintln!("[diskmeta] info {} stdout_len={}", id, o.stdout.len()); }
                infos.insert(id, parse_diskutil_info(&String::from_utf8_lossy(&o.stdout)));
            }
            None => { if trace { eprintln!("[diskmeta] info {} timed out/killed", id); } }
        }
    }
    let mut meta = build_meta(wholes, &infos);
    for w in wholes {
        if external.contains(w) {
            if let Some(m) = meta.get_mut(w) { m.external = true; }
        }
    }
    meta
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(lines: &[&str]) -> DuInfo {
        parse_diskutil_info(&lines.join("\n"))
    }

    #[test]
    fn parses_sizes_from_parenthesised_bytes() {
        let i = info(&[
            "   Device / Media Name:       Samsung SSD 860 EVO 2TB",
            "   Volume Name:               Not applicable (no file system)",
            "   Disk Size:                 2.0 TB (2000398934016 Bytes) (exactly 3907029168 512-Byte-Units)",
            "   Device Location:           External",
        ]);
        assert_eq!(i.disk_size, Some(2000398934016));
        assert!(i.external);
        assert_eq!(i.vol, None);
        assert_eq!(i.media.as_deref(), Some("Samsung SSD 860 EVO 2TB"));
    }

    #[test]
    fn whole_disk_of_partitions_and_snapshots() {
        assert_eq!(whole_of("disk0s2"), "disk0");
        assert_eq!(whole_of("disk3s1s1"), "disk3");
        assert_eq!(whole_of("disk12"), "disk12");
        assert_eq!(ids_in_list("/dev/disk0 (internal):\n 1: Apple_APFS Container disk3 994.7 GB disk0s2\n disk3s1s1"),
                   vec!["disk0", "disk3", "disk0s2", "disk3s1s1"]);
    }

    #[test]
    fn external_2tb_disk_reports_its_own_size_and_free_space() {
        // 内置 1TB（APFS 容器 disk3）+ 外置 2TB SATA（exFAT 分区）+ 外置 TB NVMe（APFS 容器 disk7）
        let mut m = BTreeMap::new();
        m.insert("disk0".to_string(), info(&["Device / Media Name: APPLE SSD AP1024Z", "Disk Size: 1.0 TB (1000555581440 Bytes)", "Device Location: Internal"]));
        m.insert("disk3".to_string(), info(&["APFS Physical Store: disk0s2", "Disk Size: 994.7 GB (994662584320 Bytes)"]));
        m.insert("disk3s1".to_string(), info(&["Volume Name: Macintosh HD", "Mounted: Yes", "Mount Point: /", "Container Free Space: 307.5 GB (307455836160 Bytes)"]));
        m.insert("disk3s5".to_string(), info(&["Volume Name: Data", "Mounted: Yes", "Mount Point: /System/Volumes/Data", "Container Free Space: 307.5 GB (307455836160 Bytes)"]));
        m.insert("disk4".to_string(), info(&["Device / Media Name: Samsung SSD 860 EVO 2TB", "Disk Size: 2.0 TB (2000398934016 Bytes)", "Device Location: External"]));
        m.insert("disk4s1".to_string(), info(&["Volume Name: EFI", "Mounted: No"]));
        m.insert("disk4s2".to_string(), info(&["Volume Name: Media", "Mounted: Yes", "Mount Point: /Volumes/Media", "Volume Free Space: 1.2 TB (1200000000000 Bytes)"]));
        m.insert("disk6".to_string(), info(&["Device / Media Name: Samsung SSD 970 PRO 1TB", "Disk Size: 1.0 TB (1024209543168 Bytes)", "Device Location: External"]));
        m.insert("disk7".to_string(), info(&["APFS Physical Store: disk6s2"]));
        m.insert("disk7s1".to_string(), info(&["Volume Name: Scratch", "Mounted: Yes", "Mount Point: /Volumes/Scratch", "Container Free Space: 500.0 GB (500000000000 Bytes)"]));
        let wholes: Vec<String> = ["disk0", "disk4", "disk6"].iter().map(|s| s.to_string()).collect();
        let meta = build_meta(&wholes, &m);

        let d0 = &meta["disk0"];
        assert_eq!(d0.display_name, "Macintosh HD"); // 根卷名优先
        assert!((d0.size_gb.unwrap() - 1000.555581440).abs() < 1e-6);
        assert!((d0.free_gb.unwrap() - 307.455836160).abs() < 1e-6); // 同容器两个卷只计一次
        assert!(!d0.external);

        let d4 = &meta["disk4"];
        assert_eq!(d4.display_name, "Media"); // 已挂载卷优先于未挂载的 EFI
        assert!((d4.size_gb.unwrap() - 2000.398934016).abs() < 1e-6); // 2TB，不受内置盘影响
        assert!((d4.free_gb.unwrap() - 1200.0).abs() < 1e-6);
        assert!(d4.external);

        let d6 = &meta["disk6"];
        assert_eq!(d6.display_name, "Scratch");
        assert!((d6.free_gb.unwrap() - 500.0).abs() < 1e-6);
    }

    #[test]
    fn disk_without_mounted_volume_has_unknown_free_space() {
        let mut m = BTreeMap::new();
        m.insert("disk4".to_string(), info(&["Device / Media Name: Blank Disk", "Disk Size: 2.0 TB (2000398934016 Bytes)"]));
        let meta = build_meta(&["disk4".to_string()], &m);
        assert_eq!(meta["disk4"].free_gb, None);
        assert_eq!(meta["disk4"].display_name, "Blank Disk");
    }
}
