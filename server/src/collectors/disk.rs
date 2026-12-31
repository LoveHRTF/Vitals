//! Disk: IOBlockStorageDriver statistics deltas, plus per-disk metadata (display name, size, free space,
//! internal / external).
//!
//! - Devices are re-enumerated every 5 s (external disks are hot-pluggable). Read / write counters are keyed
//!   by BSD name, not by enumeration index: the index changes when a disk is plugged in or removed.
//! - Metadata comes from `diskutil list` + `diskutil info`, scanned on a background thread (dozens of
//!   subprocesses; they must not block the 1 Hz tick) every 60 s, and at once when the device set changes.
//! - Size is the whole disk's "Disk Size" (IOMedia Size as a fallback). Free space is the free space of each
//!   APFS container on the physical disk (counted once per container) plus the Volume Free Space of each
//!   non-APFS volume.
//! - Container free space follows Finder / "About This Mac": Container Free Space plus purgeable space
//!   (local snapshots, caches, files already uploaded to iCloud…). diskutil, statfs and df all exclude
//!   purgeable space, and the gap can reach tens of GB on a small, well-used machine. See
//!   `important_available`; when that fails, Container Free Space is used.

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
    /// Whole-disk size from diskutil (decimal GB). None → use the IOMedia Size.
    pub size_gb: Option<f64>,
    pub free_gb: Option<f64>,
    pub external: bool,
}

struct Dev {
    svc: IoObject,
    name: String,
    /// IOMedia Size, in GB.
    io_size_gb: f64,
}

pub struct DiskCollector {
    devs: Vec<Dev>,
    prev: HashMap<String, (u64, u64)>,
    meta: Arc<Mutex<HashMap<String, DiskMeta>>>,
    /// Root volume (total GB, available GB), refreshed by every metadata scan. None until the first scan finishes.
    root: Arc<Mutex<Option<(f64, f64)>>>,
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
            root: Arc::new(Mutex::new(None)),
            scanning: Arc::new(AtomicBool::new(false)),
            last_enum: Instant::now(),
            last_meta: None,
        };
        me.enumerate();
        me.start_meta_scan();
        me
    }

    /// Re-enumerates the block devices. Returns whether the set of device names changed.
    fn enumerate(&mut self) -> bool {
        let old: Vec<String> = self.devs.iter().map(|d| d.name.clone()).collect();
        for d in self.devs.drain(..) {
            unsafe { IOObjectRelease(d.svc) };
        }
        for svc in io_matching_services("IOBlockStorageDriver") {
            let (name, io_size_gb) = driver_info(svc);
            // An empty name means no media (e.g. an empty SD slot).
            if name.is_empty() || self.devs.iter().any(|d| d.name == name) {
                unsafe { IOObjectRelease(svc) };
                continue;
            }
            self.devs.push(Dev { svc, name, io_size_gb });
        }
        // Sort by disk number so the card order is stable.
        self.devs.sort_by_key(|d| d.name.trim_start_matches("disk").parse::<u32>().unwrap_or(u32::MAX));
        let now: Vec<String> = self.devs.iter().map(|d| d.name.clone()).collect();
        // Drop the baseline of an unplugged disk: when it returns it starts at rate 0, not with one huge delta.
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
        let root = self.root.clone();
        let scanning = self.scanning.clone();
        std::thread::spawn(move || {
            let m = scan_meta(&wholes);
            *meta.lock().unwrap() = m;
            // Refresh the root volume figures too: a value read once at startup goes stale on a machine that stays on.
            if let Some(r) = super::device::root_storage() {
                *root.lock().unwrap() = Some(r);
            }
            scanning.store(false, Ordering::SeqCst);
        });
    }

    /// Root volume (total GB, available GB); refreshed every 60 s by the metadata scan.
    pub fn root_storage(&self) -> Option<(f64, f64)> {
        *self.root.lock().unwrap()
    }

    /// Returns (total read MB/s, total write MB/s, ok, per-disk details).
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
            // First sight of this disk (startup, or just plugged in): record the baseline only, rate 0.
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

/// driver → (BSD name, size in GB). Observed hierarchy: the whole-disk IOMedia ("APPLE SSD AP1024Z Media",
/// BSD Name = disk0, Size in bytes) is a child of the IOBlockStorageDriver. A BFS up to 3 levels down finds it.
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
        // Release every child node taken during the walk; a miss leaks mach ports on each 5 s re-enumeration.
        for n in owned {
            IOObjectRelease(n);
        }
        CFRelease(key);
        CFRelease(size_key);
        (result, size_gb)
    }
}
/// The fields of `diskutil info <id>` that we use.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DuInfo {
    pub vol: Option<String>,
    pub part_of_whole: Option<String>,
    pub apfs_store: Option<String>,
    /// "APFS Container:" (present in the info of volumes, snapshots and physical-store partitions).
    pub apfs_container: Option<String>,
    /// "Partition Type:". For a partition: Apple_APFS / Apple_APFS_ISC / Apple_APFS_Recovery / EFI…;
    /// for an APFS volume: a GUID.
    pub partition_type: Option<String>,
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
            // A Fusion Drive has two lines (two physical stores); keep the first.
            if inf.apfs_store.is_none() {
                inf.apfs_store = val(v);
            }
        } else if let Some(v) = l.strip_prefix("APFS Container:") {
            inf.apfs_container = val(v);
        } else if let Some(v) = l.strip_prefix("Partition Type:") {
            inf.partition_type = val(v);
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

/// "disk0s2" → "disk0"; "disk3s1s1" (a snapshot) → "disk3".
fn whole_of(id: &str) -> String {
    let rest = id.strip_prefix("disk").unwrap_or(id);
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    format!("disk{}", digits)
}

/// Every diskN / diskNsM identifier in the text of `diskutil list`.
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

/// Builds the metadata of every physical disk from the diskutil info of each identifier.
/// Free space uses the diskutil figures only.
pub fn build_meta(wholes: &[String], infos: &BTreeMap<String, DuInfo>) -> HashMap<String, DiskMeta> {
    build_meta_with(wholes, infos, &|_| None)
}

/// Like `build_meta`, but also raises the free space of each container / volume to the Finder figure
/// (purgeable space included) given by `important(mount point)`. A None or implausible value (0, or
/// larger than the container) changes nothing.
///
/// Volume → physical disk: the volume's own "APFS Physical Store" line first, then the info of its
/// synthesized disk. The second alone is not enough: when that one `diskutil info diskN` times out or
/// has a different format, the whole internal disk loses its free space.
pub fn build_meta_with(
    wholes: &[String],
    infos: &BTreeMap<String, DuInfo>,
    important: &dyn Fn(&str) -> Option<u64>,
) -> HashMap<String, DiskMeta> {
    let physical_of = |id: &str, inf: &DuInfo| -> String {
        let w = whole_of(id);
        match inf.apfs_store.as_deref().or_else(|| infos.get(&w).and_then(|i| i.apfs_store.as_deref())) {
            Some(store) => whole_of(store),
            None => w,
        }
    };
    let mut names: HashMap<String, Vec<(u8, String)>> = HashMap::new();
    // Physical disk → (container id → free bytes). All volumes of a container share one free space: count it once.
    let mut container_free: HashMap<String, BTreeMap<String, u64>> = HashMap::new();
    // Physical disk → (container id → Finder free bytes): the largest value reported by the container's
    // mounted volumes. The system and data volumes report the figure with purgeable space; role volumes
    // such as Preboot and VM report 0.
    let mut container_important: HashMap<String, BTreeMap<String, u64>> = HashMap::new();
    let mut volume_free: HashMap<String, u64> = HashMap::new();
    let mut has_free: HashMap<String, bool> = HashMap::new();
    // The iBoot system container and the recovery container on an Apple Silicon internal disk belong to the
    // system: the user cannot use their free space, and Finder does not show them. `diskutil list` does not
    // list their volumes today. If a version ever does, their free space (a few GB in total) must not be added
    // to the internal disk, and their volume names must not become name candidates.
    let system_only = |inf: &DuInfo| -> bool {
        let store = inf.apfs_store.as_deref().or(inf.apfs_container.as_deref().and_then(|c| infos.get(&whole_of(c))).and_then(|i| i.apfs_store.as_deref()));
        store
            .and_then(|s| infos.get(s))
            .and_then(|i| i.partition_type.as_deref())
            .is_some_and(|t| t == "Apple_APFS_ISC" || t == "Apple_APFS_Recovery")
    };
    for (id, inf) in infos {
        if id == &whole_of(id) {
            continue; // a whole disk is not a volume
        }
        if system_only(inf) {
            continue;
        }
        let phys = physical_of(id, inf);
        // Finder free space: trusted only when above the diskutil figure and not above the container / whole-disk size.
        let cap = inf.disk_size.or_else(|| infos.get(&phys).and_then(|i| i.disk_size));
        let important_of = |floor: u64| -> Option<u64> {
            if !inf.mounted {
                return None;
            }
            let v = important(inf.mount.as_deref()?)?;
            (v > floor && cap.map_or(true, |c| v <= c)).then_some(v)
        };
        if let Some(vol) = &inf.vol {
            // Boot partition names (EFI, NO NAME…) are not name candidates, unless the disk has nothing else (rank 9, last).
            let bootish = matches!(vol.as_str(), "EFI" | "NO NAME" | "BOOT" | "ESP" | "RESERVED");
            let rank = if inf.mount.as_deref() == Some("/") { 0 } else if inf.mounted { 1 } else if bootish { 9 } else { 2 };
            names.entry(phys.clone()).or_default().push((rank, vol.clone()));
        }
        if let Some(f) = inf.container_free {
            // Group by "APFS Container"; without that line, by the whole-disk part of the identifier (normally the same).
            let container = inf.apfs_container.as_deref().map(whole_of).unwrap_or_else(|| whole_of(id));
            if let Some(v) = important_of(f) {
                let slot = container_important.entry(phys.clone()).or_default().entry(container.clone()).or_default();
                *slot = (*slot).max(v);
            }
            container_free.entry(phys.clone()).or_default().insert(container, f);
            has_free.insert(phys.clone(), true);
        } else if let Some(f) = inf.volume_free {
            if inf.mounted {
                *volume_free.entry(phys.clone()).or_default() += important_of(f).unwrap_or(f);
                has_free.insert(phys.clone(), true);
            }
        }
    }
    let mut out = HashMap::new();
    for w in wholes {
        let whole = infos.get(w);
        // When the only candidates are boot partitions (rank 9), prefer the media name ("Blank Disk" and the like).
        let display_name = names
            .get(w)
            .and_then(|v| v.iter().min_by_key(|(r, _)| *r).filter(|(r, _)| *r < 9).map(|(_, n)| n.clone()))
            .or_else(|| whole.and_then(|i| i.media.clone()))
            .unwrap_or_else(|| w.clone());
        let free = if has_free.get(w).copied().unwrap_or(false) {
            let imp = container_important.get(w);
            let c: u64 = container_free
                .get(w)
                .map(|m| m.iter().map(|(k, f)| imp.and_then(|i| i.get(k)).copied().unwrap_or(*f).max(*f)).sum())
                .unwrap_or(0);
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

/// A whole-disk header line of `diskutil list`: "/dev/disk4 (external, physical):" → ("disk4", "external, physical").
/// Partition lines and the "Physical Store disk0s2" lines of a synthesized disk are not headers.
pub(super) fn list_header(line: &str) -> Option<(&str, &str)> {
    let rest = line.trim_start().strip_prefix("/dev/")?;
    let name_len = rest.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(rest.len());
    let name = &rest[..name_len];
    let digits = name.strip_prefix("disk")?;
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let open = rest.find('(')?;
    let close = open + rest[open..].find(')')?;
    Some((name, &rest[open + 1..close]))
}

/// Whether the parenthesised part of a header line names a real physical disk. Current diskutil writes
/// "(internal, physical)" / "(external, physical)". diskutil on early Apple Silicon (macOS 11 / 12) writes
/// only "(internal)" for the internal disk; that counts too, unless it is a synthesized disk, a disk
/// image or a virtual disk.
pub(super) fn header_is_physical(attrs: &str) -> bool {
    let a = attrs.to_ascii_lowercase();
    if a.contains("synthesized") || a.contains("disk image") || a.contains("virtual") {
        return false;
    }
    a.contains("physical") || a.contains("internal") || a.contains("external")
}

extern "C" {
    static kCFURLVolumeAvailableCapacityForImportantUsageKey: CFStringRef;
    fn CFURLCreateFromFileSystemRepresentation(alloc: CFAllocatorRef, buffer: *const u8, buf_len: isize, is_directory: u8) -> CFTypeRef;
    fn CFURLCopyResourcePropertyForKey(url: CFTypeRef, key: CFStringRef, value_out: *mut CFTypeRef, error: *mut CFTypeRef) -> u8;
}

/// The "available" figure of Finder / "About This Mac" / Disk Utility:
/// `NSURLVolumeAvailableCapacityForImportantUsageKey` (public API, 10.13+) = free space plus the purgeable
/// space the system would release for important use. Unsupported volumes (exFAT, Time Machine volumes,
/// APFS role volumes such as Preboot / VM) return 0 → None.
/// It can block (the system has to estimate the purgeable space): call it only from a background thread,
/// see `important_available_many`.
fn important_available_blocking(path: &str) -> Option<u64> {
    unsafe {
        let url = CFURLCreateFromFileSystemRepresentation(std::ptr::null_mut(), path.as_ptr(), path.len() as isize, 1);
        if url.is_null() {
            return None;
        }
        let mut value: CFTypeRef = std::ptr::null_mut();
        let ok = CFURLCopyResourcePropertyForKey(url, kCFURLVolumeAvailableCapacityForImportantUsageKey, &mut value, std::ptr::null_mut());
        CFRelease(url);
        if ok == 0 || value.is_null() {
            return None;
        }
        let n = if CFGetTypeID(value) == CFNumberGetTypeID() { cf_number_f64(value) } else { None };
        CFRelease(value);
        n.filter(|v| v.is_finite() && *v > 0.0).map(|v| v as u64)
    }
}

/// Query threads that have not returned. A stuck thread (the disk under a volume hangs) cannot be
/// reclaimed, so at the limit no new thread starts; otherwise one more would pile up every 60 s.
static IMPORTANT_IN_FLIGHT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
const IMPORTANT_MAX_IN_FLIGHT: usize = 4;

/// Finder free space for a batch of mount points, waiting at most `timeout` in total. The query runs on
/// its own thread: a faulty USB disk can hang `diskutil info` forever and can hang this query too, and
/// that must not stall the metadata scan thread. A volume that misses the timeout is absent from the
/// result; the caller falls back to the diskutil figure.
pub(super) fn important_available_many(mounts: &[String], timeout: Duration) -> HashMap<String, u64> {
    let mut out = HashMap::new();
    if mounts.is_empty() {
        return out;
    }
    if IMPORTANT_IN_FLIGHT.fetch_add(1, Ordering::SeqCst) >= IMPORTANT_MAX_IN_FLIGHT {
        IMPORTANT_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        return out;
    }
    let (tx, rx) = std::sync::mpsc::channel::<(String, Option<u64>)>();
    let list = mounts.to_vec();
    let spawned = std::thread::Builder::new().name("disk-avail".into()).spawn(move || {
        for m in list {
            let v = important_available_blocking(&m);
            if tx.send((m, v)).is_err() {
                break; // the receiver timed out and left
            }
        }
        IMPORTANT_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
    });
    if spawned.is_err() {
        IMPORTANT_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        return out;
    }
    let deadline = Instant::now() + timeout;
    for _ in 0..mounts.len() {
        match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok((m, Some(v))) => {
                out.insert(m, v);
            }
            Ok((_, None)) => {}
            Err(_) => break,
        }
    }
    out
}

pub(super) fn important_available(path: &str, timeout: Duration) -> Option<u64> {
    important_available_many(&[path.to_string()], timeout).remove(path)
}

/// One diskutil call with a timeout. On macOS 27.2 a USB disk in a bad state can make `diskutil info diskN`
/// hang forever (in a shell too). Without the timeout the scan thread stays on that disk, the `scanning`
/// guard never clears, and the metadata of every disk stops updating. On timeout the child is killed and
/// the disk is skipped.
fn run_du(args: &[&str], timeout: Duration) -> Option<std::process::Output> {
    super::command::run("/usr/sbin/diskutil", args, timeout)
        .ok()
        .filter(|out| out.status.success())
}

/// Diagnostic output: the size / free space computed for each physical disk, and the diskutil and Finder
/// figures of each volume. It runs diskutil once, which takes a few seconds.
pub fn probe_report() -> String {
    let mut out = String::new();
    let Some(list) = run_du(&["list"], Duration::from_secs(10)) else {
        return "diskutil list failed or timed out\n".into();
    };
    let text = String::from_utf8_lossy(&list.stdout).into_owned();
    let mut wholes: Vec<String> = Vec::new();
    for line in text.lines() {
        if let Some((name, attrs)) = list_header(line) {
            out.push_str(&format!("{} ({}){}\n", name, attrs, if header_is_physical(attrs) { "" } else { "  [not a physical disk]" }));
            if header_is_physical(attrs) {
                wholes.push(name.to_string());
            }
        }
    }
    let mut infos = BTreeMap::new();
    for id in ids_in_list(&text) {
        match run_du(&["info", &id], Duration::from_secs(15)) {
            Some(o) => {
                infos.insert(id, parse_diskutil_info(&String::from_utf8_lossy(&o.stdout)));
            }
            None => out.push_str(&format!("  !! diskutil info {} failed or timed out\n", id)),
        }
    }
    let mut mounts: Vec<String> = infos.values().filter(|i| i.mounted).filter_map(|i| i.mount.clone()).collect();
    mounts.sort();
    mounts.dedup();
    let important = important_available_many(&mounts, Duration::from_secs(10));
    let gb = |b: Option<u64>| b.map_or("-".to_string(), |b| format!("{:.2} GB", b as f64 / 1e9));
    for (id, i) in &infos {
        if id == &whole_of(id) {
            out.push_str(&format!("  {:<10} whole  size={} store={:?} location={}\n", id, gb(i.disk_size), i.apfs_store, if i.external { "external" } else { "internal" }));
        } else {
            out.push_str(&format!(
                "  {:<10} vol={:?} mount={:?} type={:?} container={:?} store={:?} container_free={} volume_free={} finder_available={}\n",
                id, i.vol, i.mount, i.partition_type, i.apfs_container, i.apfs_store, gb(i.container_free), gb(i.volume_free),
                gb(i.mount.as_deref().and_then(|m| important.get(m).copied())),
            ));
        }
    }
    let plain = build_meta(&wholes, &infos);
    let meta = build_meta_with(&wholes, &infos, &|m| important.get(m).copied());
    for w in &wholes {
        if let (Some(m), Some(p)) = (meta.get(w), plain.get(w)) {
            out.push_str(&format!(
                "=> {} \"{}\": size={:?} GB, free shown={:?} GB (diskutil only: {:?} GB)\n",
                w, m.display_name, m.size_gb, m.free_gb, p.free_gb
            ));
        }
    }
    out.push_str(&format!("root volume (total GB, free GB): {:?}\n", super::device::root_storage()));
    out
}

fn scan_meta(wholes: &[String]) -> HashMap<String, DiskMeta> {
    let trace = std::env::var("VITALS_TRACE").is_ok();
    let Some(out) = run_du(&["list"], Duration::from_secs(10)) else {
        if trace { eprintln!("[diskmeta] diskutil list failed/timed out"); }
        return HashMap::new();
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    // Read "external" from the "(external, physical)" lines of the list: `list` does not hang, so the flag
    // survives even when the info of a disk hangs.
    let mut external: std::collections::HashSet<String> = Default::default();
    for line in text.lines() {
        if let Some((name, attrs)) = list_header(line) {
            if header_is_physical(attrs) && attrs.contains("external") {
                external.insert(name.to_string());
            }
        }
    }
    let ids = ids_in_list(&text);
    if trace { eprintln!("[diskmeta] list ids={:?} external={:?}", ids, external); }
    let mut infos = BTreeMap::new();
    for id in ids {
        // 15 s: an APFS container query on a busy USB disk can take several seconds, and 5 s kills slow disks.
        match run_du(&["info", &id], Duration::from_secs(15)) {
            Some(o) => {
                if trace { eprintln!("[diskmeta] info {} stdout_len={}", id, o.stdout.len()); }
                infos.insert(id, parse_diskutil_info(&String::from_utf8_lossy(&o.stdout)));
            }
            None => { if trace { eprintln!("[diskmeta] info {} timed out/killed", id); } }
        }
    }
    let mut mounts: Vec<String> = infos.values().filter(|i| i.mounted).filter_map(|i| i.mount.clone()).collect();
    mounts.sort();
    mounts.dedup();
    let important = important_available_many(&mounts, Duration::from_secs(10));
    if trace { eprintln!("[diskmeta] important-usage available: {:?}", important); }
    let mut meta = build_meta_with(wholes, &infos, &|m| important.get(m).copied());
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
        // Internal 1 TB (APFS container disk3) + external 2 TB SATA (exFAT partition) + external 1 TB NVMe
        // (APFS container disk7).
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
        assert_eq!(d0.display_name, "Macintosh HD"); // the root volume's name wins
        assert!((d0.size_gb.unwrap() - 1000.555581440).abs() < 1e-6);
        assert!((d0.free_gb.unwrap() - 307.455836160).abs() < 1e-6); // two volumes of one container count once
        assert!(!d0.external);

        let d4 = &meta["disk4"];
        assert_eq!(d4.display_name, "Media"); // a mounted volume beats the unmounted EFI
        assert!((d4.size_gb.unwrap() - 2000.398934016).abs() < 1e-6); // 2 TB, unaffected by the internal disk
        assert!((d4.free_gb.unwrap() - 1200.0).abs() < 1e-6);
        assert!(d4.external);

        let d6 = &meta["disk6"];
        assert_eq!(d6.display_name, "Scratch");
        assert!((d6.free_gb.unwrap() - 500.0).abs() < 1e-6);
    }

    /// fixtures/diskutil_info_m1_mini.txt: "=== diskN" starts a section; each section is one `diskutil info diskN` output.
    fn fixture_infos(text: &str) -> BTreeMap<String, DuInfo> {
        let mut out = BTreeMap::new();
        for section in text.split("=== ").skip(1) {
            let (id, body) = section.split_once('\n').unwrap();
            out.insert(id.trim().to_string(), parse_diskutil_info(body));
        }
        out
    }

    // A 256 GB M1 Mac mini (internal APPLE SSD AP0256Q: iBoot system container + 245.1 GB main container +
    // recovery container) with an external 1 TB APFS disk and a mounted installer disk image. The line format
    // follows real `diskutil list` / `diskutil info` output on macOS 27.2, and the partition sizes are the real
    // figures of a 256 GB Apple Silicon model. The data was not captured from the machine that had the problem.
    const M1_LIST: &str = include_str!("fixtures/diskutil_list_m1_mini.txt");
    const M1_INFO: &str = include_str!("fixtures/diskutil_info_m1_mini.txt");
    const M1_CONTAINER_FREE: f64 = 19.083452416;

    fn m1_wholes() -> Vec<String> {
        ["disk0", "disk4"].iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn m1_mini_fixture_parses_like_the_real_command_output() {
        let ids = ids_in_list(M1_LIST);
        let infos = fixture_infos(M1_INFO);
        // Every identifier in the list has an info section (disk1 / disk2 appear only in "Container diskN";
        // they have no volumes).
        for id in &ids {
            assert!(infos.contains_key(id), "no info section for {id}");
        }
        assert!(ids.contains(&"disk1".to_string()) && !ids.iter().any(|i| i.starts_with("disk1s")));
        let data = &infos["disk3s5"];
        assert_eq!(data.vol.as_deref(), Some("Data"));
        assert_eq!(data.mount.as_deref(), Some("/System/Volumes/Data"));
        assert_eq!(data.apfs_container.as_deref(), Some("disk3"));
        assert_eq!(data.apfs_store.as_deref(), Some("disk0s2"));
        assert_eq!(data.disk_size, Some(245_107_195_904));
        assert_eq!(data.container_free, Some(19_083_464_704));
        assert_eq!(infos["disk0s1"].partition_type.as_deref(), Some("Apple_APFS_ISC"));
        assert_eq!(infos["disk0s2"].apfs_container.as_deref(), Some("disk3"));
        assert_eq!(infos["disk3"].apfs_store.as_deref(), Some("disk0s2"));
        assert!(!infos["disk3s1"].mounted && infos["disk3s1s1"].mount.as_deref() == Some("/"));
        assert_eq!(list_header("/dev/disk0 (internal, physical):"), Some(("disk0", "internal, physical")));
        assert_eq!(list_header("/dev/disk3 (synthesized):"), Some(("disk3", "synthesized")));
        assert_eq!(list_header("   2:                 Apple_APFS Container disk3         245.1 GB   disk0s2"), None);
        assert_eq!(list_header("                                 Physical Store disk0s2"), None);
        assert!(header_is_physical("internal, physical") && header_is_physical("external, physical") && header_is_physical("internal"));
        assert!(!header_is_physical("synthesized") && !header_is_physical("disk image") && !header_is_physical("internal, virtual"));
    }

    #[test]
    fn m1_mini_internal_disk_uses_only_the_main_container() {
        let meta = build_meta(&m1_wholes(), &fixture_infos(M1_INFO));
        let d0 = &meta["disk0"];
        assert_eq!(d0.display_name, "Macintosh HD");
        assert!((d0.size_gb.unwrap() - 251.000193024).abs() < 1e-9);
        // The 6 volumes / snapshots of the container report the same free space: count it once.
        assert!((d0.free_gb.unwrap() - M1_CONTAINER_FREE).abs() < 1e-9, "{:?}", d0.free_gb);
        assert!(!d0.external);
        let d4 = &meta["disk4"];
        assert_eq!(d4.display_name, "Backup");
        assert!((d4.free_gb.unwrap() - 387.512041472).abs() < 1e-9);
    }

    #[test]
    fn free_space_matches_finder_when_purgeable_space_exists() {
        let infos = fixture_infos(M1_INFO);
        // Finder figure (purgeable space included): the root and data volumes report the same number;
        // role volumes such as Preboot / VM report none.
        let finder = |m: &str| match m {
            "/" => Some(42_712_137_728u64),
            "/System/Volumes/Data" => Some(42_712_100_864),
            "/Volumes/Backup" => Some(388_100_000_000),
            _ => None,
        };
        let meta = build_meta_with(&m1_wholes(), &infos, &finder);
        // Internal disk: 19.1 GB (diskutil / df) → 42.7 GB (Finder / "About This Mac").
        assert!((meta["disk0"].free_gb.unwrap() - 42.712137728).abs() < 1e-9, "{:?}", meta["disk0"].free_gb);
        assert!((meta["disk4"].free_gb.unwrap() - 388.1).abs() < 1e-9);

        // Implausible values are ignored: 0, below the diskutil figure, above the container.
        for bad in [0u64, 1_000_000_000, 300_000_000_000] {
            let meta = build_meta_with(&m1_wholes(), &infos, &|m| (m == "/").then_some(bad));
            assert!((meta["disk0"].free_gb.unwrap() - M1_CONTAINER_FREE).abs() < 1e-9, "bad={bad}");
        }
        // Unmounted volumes are not queried (they have no mount point).
        let asked = std::cell::RefCell::new(Vec::new());
        build_meta_with(&m1_wholes(), &infos, &|m| {
            asked.borrow_mut().push(m.to_string());
            None
        });
        let asked = asked.borrow();
        assert!(asked.contains(&"/".to_string()) && asked.contains(&"/System/Volumes/Data".to_string()));
        assert!(asked.iter().all(|m| m.starts_with('/')));
    }

    #[test]
    fn internal_disk_free_space_survives_a_failed_container_query() {
        // `diskutil info` of the synthesized disk disk3 timed out, or has no "APFS Physical Store" line:
        // the volume's own info names the physical store too, so the volume still maps to disk0.
        let mut infos = fixture_infos(M1_INFO);
        infos.remove("disk3");
        let meta = build_meta(&m1_wholes(), &infos);
        assert_eq!(meta["disk0"].display_name, "Macintosh HD");
        assert!((meta["disk0"].free_gb.unwrap() - M1_CONTAINER_FREE).abs() < 1e-9);
    }

    #[test]
    fn hidden_system_containers_do_not_inflate_free_space() {
        // If some diskutil version also lists the volumes of the iBoot system container / recovery container
        // (free space observed on this machine: 558.7 MB and 3.5 GB), neither the free space nor the name of the
        // internal disk may change.
        let mut infos = fixture_infos(M1_INFO);
        infos.insert("disk1s1".into(), info(&[
            "Volume Name:               iSCPreboot", "Mounted:                   Yes", "Mount Point:               /System/Volumes/iSCPreboot",
            "Disk Size:                 524.3 MB (524288000 Bytes) (exactly 1024000 512-Byte-Units)",
            "Container Free Space:      506.2 MB (506249216 Bytes) (exactly 988768 512-Byte-Units)",
            "APFS Container:            disk1", "APFS Physical Store:       disk0s1",
        ]));
        infos.insert("disk2s1".into(), info(&[
            "Volume Name:               Recovery", "Mounted:                   No",
            "Disk Size:                 5.4 GB (5368664064 Bytes) (exactly 10485672 512-Byte-Units)",
            "Container Free Space:      3.5 GB (3467460608 Bytes) (exactly 6772384 512-Byte-Units)",
            "APFS Container:            disk2", "APFS Physical Store:       disk0s3",
        ]));
        let meta = build_meta(&m1_wholes(), &infos);
        assert!((meta["disk0"].free_gb.unwrap() - M1_CONTAINER_FREE).abs() < 1e-9, "{:?}", meta["disk0"].free_gb);
        assert_eq!(meta["disk0"].display_name, "Macintosh HD");

        // A physical-store partition that reports container free space itself is the same container as its
        // volumes: no double count.
        let mut infos = fixture_infos(M1_INFO);
        let store = infos.get_mut("disk0s2").unwrap();
        store.container_free = Some(19_083_452_416);
        let meta = build_meta(&m1_wholes(), &infos);
        assert!((meta["disk0"].free_gb.unwrap() - M1_CONTAINER_FREE).abs() < 1e-9, "{:?}", meta["disk0"].free_gb);
    }

    #[test]
    fn list_identifiers_survive_bidi_isolates_and_old_headers() {
        // diskutil on macOS 11 / 12 wraps names in U+2068 / U+2069, and the internal disk's header has no "physical".
        let old = "/dev/disk0 (internal):\n   1:             Apple_APFS_ISC \u{2068}\u{2069}                        524.3 MB   disk0s1\n   2:                 Apple_APFS \u{2068}Container disk3\u{2069}         245.1 GB   disk0s2\n";
        assert_eq!(ids_in_list(old), vec!["disk0", "disk0s1", "disk3", "disk0s2"]);
        assert_eq!(list_header(old.lines().next().unwrap()), Some(("disk0", "internal")));
    }

    #[test]
    fn finder_available_space_is_readable_for_the_boot_volume() {
        // Smoke test on real hardware: the Finder free space of the root volume must not exceed the volume size.
        // Skipped when the query returns nothing (0 in a sandbox / on CI).
        let Some(v) = important_available("/", Duration::from_secs(10)) else { return };
        let mut st: libc::statfs = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::statfs(c"/".as_ptr(), &mut st) }, 0);
        let total = st.f_blocks as u64 * st.f_bsize as u64;
        assert!(v <= total, "important-usage {v} > total {total}");
        assert_eq!(important_available("/definitely/not/a/path", Duration::from_secs(10)), None);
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
